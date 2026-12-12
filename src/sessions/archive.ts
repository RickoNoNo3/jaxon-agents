import { snapshotConfigNames, snapshotConfigRef } from "./snapshot-config.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { promisify } from "node:util";
import { zstdCompress, zstdDecompressSync } from "node:zlib";
import { platform, restoreSessionMode } from "../platform/index.ts";
import { DATA_ROOT, STATE } from "../root.ts";
import { fail } from "../ops/errors.ts";
import { embeddedPromptRef, readSnapshotObject, sha256, snapshotObjectKind, storeSnapshotObject, syncDirectory, type ObjectRef } from "./objects.ts";

const blockSize = 1024 * 1024;
const compress = promisify(zstdCompress);
const skipMagic = 0x184d2a50;
const headerSize = 56;
const authName = "preset-snapshot/auth.json";
const mcpAuthName = "preset-snapshot/mcp-auth.json";
const credentialRefsName = ".archive-credential-refs.json";
const scratchRoot = path.join(STATE, "session-archive-reads");

type CredentialRef = { type: "credential"; name: string; owner: string };
type Entry =
  | { type: "directory"; name: string; mode: number }
  | { type: "file"; name: string; mode: number; bytes: number; digest: string; frames: number[] }
  | { type: "object"; name: string; mode: number; ref: ObjectRef }
  | CredentialRef;
type Manifest = { schema: 1; session_id: string; entries: Entry[]; summary?: unknown };

const compare = (left: string, right: string) => Buffer.compare(Buffer.from(left), Buffer.from(right));
const validName = (name: unknown): name is string => typeof name === "string" &&
  !name.includes("\\") && !name.includes("\0") && !name.includes(":") &&
  name.split("/").every(part => part !== "" && part !== "." && part !== ".." &&
    (platform.tag !== "win32" || (!/[. ]$/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:[.]|$)/i.test(part))));
const validOwner = (owner: unknown): owner is string => typeof owner === "string" && /^[a-zA-Z0-9_-]+$/.test(owner);
const modeOf = (stat: fs.Stats) => stat.mode & 0o777;
const samePath = (a: string, b: string) => platform.samePath?.(a, b) ?? a === b;

function readAt(fd: number, bytes: number, at: number) {
  const buffer = Buffer.allocUnsafe(bytes);
  for (let read = 0; read < bytes;) {
    const n = fs.readSync(fd, buffer, read, bytes - read, at + read);
    if (!n) throw new Error("Truncated session archive");
    read += n;
  }
  return buffer;
}

function writeAll(fd: number, buffer: Buffer, at?: number) {
  for (let written = 0; written < buffer.length;) {
    const n = fs.writeSync(fd, buffer, written, buffer.length - written, at === undefined ? null : at + written);
    if (!n) throw new Error("Incomplete session archive write");
    written += n;
  }
}

function credentialPaths(ref: CredentialRef, meta: any): string[] {
  if (!validOwner(ref.owner)) throw new Error("Invalid credential owner");
  if (ref.name === authName && ref.owner === meta.source?.connection)
    return [path.join(STATE, "connections", ref.owner, "auth.json")];
  if (ref.name !== mcpAuthName || ref.owner !== meta.preset_id || !validOwner(meta.agent))
    throw new Error("Invalid session credential reference");
  const orphan = path.join(STATE, "orphaned-credentials", ref.owner, "mcp-auth.json");
  const preset = path.join(DATA_ROOT, "agents", meta.agent);
  const idFile = path.join(preset, "PRESET_ID");
  return fs.existsSync(idFile) && fs.readFileSync(idFile, "utf8").trim() === ref.owner
    ? [path.join(preset, "credentials", "mcp-auth.json"), orphan] : [orphan];
}

function readLink(file: string, name: string, meta: any): CredentialRef | Entry {
  const target = path.resolve(path.dirname(file), fs.readlinkSync(file));
  if (name === authName || name === mcpAuthName) {
    const ref: CredentialRef = { type: "credential", name,
      owner: name === authName ? meta.source?.connection : meta.preset_id };
    const allowed = credentialPaths(ref, meta);
    // A deleted preset's old link may still point at its former live location.
    const former = name === mcpAuthName && validOwner(meta.agent) &&
      samePath(target, path.join(DATA_ROOT, "agents", meta.agent, "credentials", "mcp-auth.json"));
    if (allowed.some(candidate => samePath(target, candidate)) || former) return ref;
    throw new Error(`Invalid credential link: ${name}`);
  }
  const kind = snapshotObjectKind(name);
  const legacy = path.relative(path.join(STATE, "snapshot-objects"), target).split(path.sep);
  if (kind && kind !== "preset_config" && legacy.length === 2 && /^[0-9a-f]{64}$/.test(legacy[0]) && /^payload-[0-5]{3}$/.test(legacy[1]) &&
      samePath(fs.realpathSync(target), path.join(fs.realpathSync(path.join(STATE, "snapshot-objects")), ...legacy))) {
    const stat = fs.lstatSync(target);
    const bytes = fs.readFileSync(target);
    if (stat.isFile() && sha256(bytes) === legacy[0])
      return { type: "object", name, mode: modeOf(stat), ref: storeSnapshotObject(name, kind, bytes) };
  }
  throw new Error(`Unsupported link in session: ${name}`);
}

function restoreCredential(ref: CredentialRef, meta: any, to: string) {
  const target = credentialPaths(ref, meta).find(file => {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    return stat?.isFile() && platform.isOwnedNonWritableFile(stat) &&
      samePath(fs.realpathSync(file), path.join(fs.realpathSync(DATA_ROOT), path.relative(DATA_ROOT, file)));
  });
  if (target) (platform.createCredentialLink ?? fs.symlinkSync)(target, to);
  return Boolean(target);
}

function sessionEntries(dir: string, prefix = ""): string[] {
  return fs.readdirSync(dir).flatMap(local => {
    const name = prefix + local;
    if (name === "home/pi-agent") return [];
    if (!validName(name)) throw new Error("Unsupported session filename");
    const file = path.join(dir, local);
    return fs.lstatSync(file).isDirectory() ? [name, ...sessionEntries(file, `${name}/`)] : [name];
  });
}

/** The index and fixed pointer use Zstandard skippable frames; file data uses normal frames. */
export async function writeArchive(dir: string, filename: string, id: string, summary?: unknown) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  if (meta.session_id !== id) throw new Error("Session metadata ID does not match its directory");
  const entries: Entry[] = [];
  const out = fs.openSync(filename, "wx", platform.privateFileMode);
  try {
    writeAll(out, Buffer.alloc(headerSize));
    let offset = headerSize;
    const names = new Set(sessionEntries(dir));
    const savedCredentials = names.delete(credentialRefsName)
      ? JSON.parse(fs.readFileSync(path.join(dir, credentialRefsName), "utf8")) as CredentialRef[] : [];
    const missing = new Map<string, CredentialRef>();
    for (const ref of savedCredentials) {
      const owner = ref.name === authName ? meta.source?.connection : meta.preset_id;
      if (ref.type !== "credential" || names.has(ref.name) || owner !== ref.owner) continue;
      credentialPaths(ref, meta);
      missing.set(ref.name, ref);
      names.add(ref.name);
    }
    for (const name of [...names].sort(compare)) {
      const credential = missing.get(name);
      if (credential) { entries.push(credential); continue; }
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      const mode = modeOf(stat);
      if (stat.isDirectory()) entries.push({ type: "directory", name, mode });
      else if (stat.isSymbolicLink()) entries.push(readLink(file, name, meta));
      else if (!stat.isFile() || stat.nlink !== 1) throw new Error(`Unsupported session entry: ${name}`);
      else {
        if (name === authName || name === mcpAuthName) {
          const value = stat.size <= 32 && JSON.parse(fs.readFileSync(file, "utf8"));
          if (!value || Array.isArray(value) || typeof value !== "object" || Object.keys(value).length)
            throw new Error(`Session has inline credentials: ${name}`);
        }
        const kind = snapshotObjectKind(name);
        if (kind && kind !== "preset_config") {
          entries.push({ type: "object", name, mode, ref: storeSnapshotObject(name, kind, fs.readFileSync(file)) });
          continue;
        }
        const input = fs.openSync(file, "r");
        const hash = createHash("sha256");
        let bytes = 0;
        const frames: number[] = [];
        try {
          while (bytes < stat.size) {
            const length = Math.min(stat.size - bytes, blockSize);
            const data = readAt(input, length, bytes);
            hash.update(data);
            const frame = await compress(data);
            writeAll(out, frame);
            frames.push(frame.length);
            offset += frame.length;
            bytes += length;
          }
          const after = fs.fstatSync(input);
          if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ino !== stat.ino)
            throw new Error(`Session changed while archiving: ${name}`);
        } finally { fs.closeSync(input); }
        entries.push({ type: "file", name, mode, bytes, digest: hash.digest("hex"), frames });
      }
    }
    const manifest = Buffer.from(JSON.stringify({ schema: 1, session_id: id, entries, summary } satisfies Manifest));
    writeArchiveIndex(out, manifest, offset);
  } finally { fs.closeSync(out); }
}

function writeArchiveIndex(out: number, manifest: Buffer, offset: number) {
  const indexHeader = Buffer.alloc(8);
  indexHeader.writeUInt32LE(skipMagic);
  indexHeader.writeUInt32LE(manifest.length, 4);
  writeAll(out, indexHeader);
  writeAll(out, manifest);
  const header = Buffer.alloc(headerSize);
  header.writeUInt32LE(skipMagic);
  header.writeUInt32LE(headerSize - 8, 4);
  header.write("JAXONAR1", 8, "ascii");
  header.writeBigUInt64LE(BigInt(offset), 16);
  Buffer.from(sha256(manifest), "hex").copy(header, 24);
  writeAll(out, header, 0);
  fs.fsyncSync(out);
}

type FileEntry = Extract<Entry, { type: "file" }>;

export class SessionArchive {
  private readonly entries = new Map<string, Entry>();
  private readonly offsets = new Map<string, number>();
  readonly meta: any;
  readonly summary: unknown;
  readonly identity: string;
  readonly filename: string;
  private readonly bindingRefs: ObjectRef[] = [];

  constructor(filename: string, id: string) {
    this.filename = filename;
    const fd = fs.openSync(filename, "r");
    try {
      const header = readAt(fd, headerSize, 0);
      const index = Number(header.readBigUInt64LE(16));
      const size = fs.fstatSync(fd).size;
      if (header.readUInt32LE() !== skipMagic || header.readUInt32LE(4) !== headerSize - 8 ||
          header.toString("ascii", 8, 16) !== "JAXONAR1" || !Number.isSafeInteger(index) ||
          index < headerSize || index > size - 8) throw new Error("Unsupported session archive");
      const frame = readAt(fd, 8, index);
      const length = frame.readUInt32LE(4);
      if (frame.readUInt32LE() !== skipMagic || length !== size - index - 8)
        throw new Error("Invalid session archive index");
      const data = readAt(fd, length, index + 8);
      this.identity = header.subarray(24).toString("hex");
      if (sha256(data) !== this.identity) throw new Error("Session archive index digest mismatch");
      const manifest = JSON.parse(data.toString("utf8")) as Manifest;
      if (manifest.schema !== 1 || manifest.session_id !== id || !Array.isArray(manifest.entries))
        throw new Error("Invalid session archive manifest");
      this.summary = manifest.summary;
      let offset = headerSize;
      let previous = "";
      for (const entry of manifest.entries) {
        if (!entry || !validName(entry.name) || compare(previous, entry.name) >= 0 ||
            (entry.name.includes("/") && this.entries.get(path.posix.dirname(entry.name))?.type !== "directory"))
          throw new Error("Invalid session entry path");
        if (entry.type !== "credential" && (!Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777))
          throw new Error("Invalid session entry permissions");
        switch (entry.type) {
          case "file":
            if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || !/^[0-9a-f]{64}$/.test(entry.digest) ||
                !Array.isArray(entry.frames) || entry.frames.length !== Math.ceil(entry.bytes / blockSize))
              throw new Error("Invalid session file index");
            this.offsets.set(entry.name, offset);
            for (const bytes of entry.frames) {
              if (!Number.isInteger(bytes) || bytes <= 0 || bytes > blockSize * 2 || bytes > index - offset)
                throw new Error("Invalid Zstandard frame length");
              offset += bytes;
            }
            break;
          case "object":
            if (entry.ref?.logical_name !== entry.name || !entry.ref.kind || snapshotObjectKind(entry.name) !== entry.ref.kind ||
                !/^sha256:[0-9a-f]{64}$/.test(entry.ref.object_id) || !Number.isSafeInteger(entry.ref.bytes) || entry.ref.bytes < 0)
              throw new Error("Invalid session object reference");
            break;
          case "credential":
            if ((entry.name !== authName && entry.name !== mcpAuthName) || !validOwner(entry.owner))
              throw new Error("Invalid session credential");
            break;
          case "directory": break;
          default: throw new Error("Unsupported session entry type");
        }
        previous = entry.name;
        this.entries.set(entry.name, entry);
      }
      if (offset !== index) throw new Error("Session archive contains unindexed bytes");
      const metaEntry = this.entries.get("meta.json");
      if (metaEntry?.type !== "file") throw new Error("Session archive has no metadata");
      const parts: Buffer[] = [];
      for (const piece of this.fileBlocks(fd, metaEntry)) parts.push(piece);
      this.meta = JSON.parse(Buffer.concat(parts).toString("utf8"));
      const binding = this.entries.get("embedded-system.json");
      if (binding) {
        if (binding.type !== "file") throw new Error("Invalid embedded prompt binding");
        const snapshot = JSON.parse(Buffer.concat([...this.fileBlocks(fd, binding)]).toString("utf8"));
        if (snapshot && Object.hasOwn(snapshot, "system_prompt_ref")) this.bindingRefs.push(embeddedPromptRef(snapshot));
      }
      for (const name of snapshotConfigNames) {
        const entry = this.entries.get(`preset-snapshot/${name}`);
        if (entry?.type !== "file") continue;
        const data = JSON.parse(Buffer.concat([...this.fileBlocks(fd, entry)]).toString("utf8"));
        const ref = snapshotConfigRef(name, data);
        if (ref) this.bindingRefs.push(ref);
      }
      if (this.meta.session_id !== id || this.meta.status !== "closed")
        throw new Error("Only closed sessions can be archived");
    } finally { fs.closeSync(fd); }
  }

  private *fileBlocks(fd: number, entry: FileEntry) {
    const hash = createHash("sha256");
    let at = this.offsets.get(entry.name)!;
    let left = entry.bytes;
    for (const length of entry.frames) {
      const wanted = Math.min(blockSize, left);
      const block = zstdDecompressSync(readAt(fd, length, at), { maxOutputLength: wanted });
      if (block.length !== wanted) throw new Error("Invalid session file block size");
      hash.update(block);
      yield block;
      at += length;
      left -= block.length;
    }
    if (hash.digest("hex") !== entry.digest) throw new Error("Session file digest mismatch");
  }

  has(name: string) { return this.entries.has(name); }

  objectsReadable(checked = new Map<string, boolean>()) {
    const refs = [...this.entries.values()].flatMap(entry => entry.type === "object" ? [entry.ref] : []);
    refs.push(...this.bindingRefs);
    for (const ref of refs) {
      // The manifest already binds the logical name and kind. Identical references in
      // a collective snapshot can share the payload check; each new read rechecks disk.
      const key = `${ref.object_id}:${ref.bytes}`;
      let readable = checked.get(key);
      if (readable === undefined) {
        try { readSnapshotObject(ref); readable = true; }
        catch { readable = false; }
        checked.set(key, readable);
      }
      if (!readable) return false;
    }
    return true;
  }

  private *unpack(root: string, name?: string) {
    for (const ref of this.bindingRefs) readSnapshotObject(ref);
    const fd = fs.openSync(this.filename, "r");
    const directories: { to: string; mode: number }[] = [];
    const missing: CredentialRef[] = [];
    try {
      for (const entry of this.entries.values()) {
        if (name !== undefined && entry.name !== name && !entry.name.startsWith(name + "/")) continue;
        const to = path.join(root, entry.name);
        if (entry.type === "directory") {
          fs.mkdirSync(to, { recursive: true, mode: platform.privateDirectoryMode });
          directories.push({ to, mode: entry.mode });
          continue;
        }
        fs.mkdirSync(path.dirname(to), { recursive: true, mode: platform.privateDirectoryMode });
        if (entry.type === "credential") {
          if (!restoreCredential(entry, this.meta, to)) missing.push(entry);
          continue;
        }
        const output = fs.openSync(to, "wx", platform.privateFileMode);
        try {
          if (entry.type === "object") writeAll(output, readSnapshotObject(entry.ref));
          else for (const data of this.fileBlocks(fd, entry)) { writeAll(output, data); yield; }
          restoreSessionMode(to, entry.mode);
          if (name === undefined) fs.fsyncSync(output);
        } finally { fs.closeSync(output); }
      }
      if (name === undefined) {
        for (const { to, mode } of directories.reverse()) {
          syncDirectory(to);
          restoreSessionMode(to, mode);
        }
        if (missing.length) fs.writeFileSync(path.join(root, credentialRefsName), JSON.stringify(missing), {
          flag: "wx", mode: platform.privateFileMode, flush: true,
        });
        syncDirectory(root);
      }
    } finally { fs.closeSync(fd); }
  }

  async restore(root: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const disk = fs.statfsSync(root, { bigint: true });
    let bytes = 0n;
    for (const entry of this.entries.values()) {
      if (entry.type === "file") bytes += BigInt(entry.bytes);
      if (entry.type === "object") bytes += BigInt(entry.ref.bytes);
    }
    if (disk.bavail * disk.bsize < bytes)
      throw Object.assign(new Error("Insufficient space to restore the session"), { code: "ENOSPC" });
    for (const _ of this.unpack(root)) await setImmediate(undefined, { signal });
    signal?.throwIfAborted();
  }

  async verify() {
    for (const ref of this.bindingRefs) readSnapshotObject(ref);
    const fd = fs.openSync(this.filename, "r");
    try {
      for (const entry of this.entries.values()) {
        if (entry.type === "file") for (const _ of this.fileBlocks(fd, entry)) await setImmediate();
        else if (entry.type === "object") readSnapshotObject(entry.ref);
        else if (entry.type === "credential") credentialPaths(entry, this.meta);
      }
    } finally { fs.closeSync(fd); }
  }

  *readFiles(select: (name: string) => boolean) {
    const input = fs.openSync(this.filename, "r");
    try {
      for (const entry of this.entries.values())
        if (entry.type === "file" && select(entry.name)) yield [entry.name, Buffer.concat([...this.fileBlocks(input, entry)])] as const;
    } finally { fs.closeSync(input); }
  }

  async rewriteFiles(output: string, transform: (name: string, bytes: Buffer) => Buffer | undefined,
    select: (name: string) => boolean) {
    const input = fs.openSync(this.filename, "r");
    const replacements = new Map<string, Buffer>();
    try {
      for (const [name, bytes] of this.readFiles(select)) {
        const replacement = transform(name, bytes);
        if (replacement) replacements.set(name, replacement);
      }
      if (!replacements.size) return false;
      const out = fs.openSync(output, "wx", platform.privateFileMode);
      try {
        writeAll(out, Buffer.alloc(headerSize));
        let offset = headerSize;
        const entries: Entry[] = [];
        for (const entry of this.entries.values()) {
          if (entry.type !== "file") { entries.push(entry); continue; }
          const replacement = replacements.get(entry.name);
          if (!replacement) {
            let at = this.offsets.get(entry.name)!;
            for (const size of entry.frames) {
              writeAll(out, readAt(input, size, at));
              at += size;
              offset += size;
            }
            entries.push(entry);
          } else {
            const frames: number[] = [];
            for (let at = 0; at < replacement.length; at += blockSize) {
              const frame = await compress(replacement.subarray(at, at + blockSize));
              writeAll(out, frame);
              frames.push(frame.length);
              offset += frame.length;
            }
            entries.push({ ...entry, bytes: replacement.length, digest: sha256(replacement), frames });
          }
        }
        const manifest = Buffer.from(JSON.stringify({ schema: 1, session_id: this.meta.session_id,
          entries, summary: this.summary } satisfies Manifest));
        writeArchiveIndex(out, manifest, offset);
      } finally { fs.closeSync(out); }
      return true;
    } finally { fs.closeSync(input); }
  }

  project(root: string, name: string) { for (const _ of this.unpack(root, name)) { /* Read-only projection. */ } }
}

type Projections = Map<SessionArchive, { dir: string; names: Set<string> }>;
const reads = new AsyncLocalStorage<Projections>();
const finishedReads = new WeakSet<Projections>();
const backgroundReads: Projections = new Map();
let cleanupScheduled = false;

function cleanProjections(projections: Projections) {
  for (const { dir } of projections.values()) {
    try { fs.rmSync(dir, { recursive: true, force: true }); }
    catch (error) { console.error("Cleaning archive scratch", error); }
  }
  projections.clear();
}

export function cleanInterruptedArchiveReads() {
  if (!fs.lstatSync(scratchRoot, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const entry of fs.readdirSync(scratchRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && /^read-[A-Za-z0-9]{6}$/.test(entry.name))
      fs.rmSync(path.join(scratchRoot, entry.name), { force: true, recursive: true });
  }
}

export async function withArchiveReads<T>(run: () => T | Promise<T>): Promise<T> {
  const current = reads.getStore();
  if (current && !finishedReads.has(current)) return run();
  const projections: Projections = new Map();
  try { return await reads.run(projections, run); }
  finally {
    finishedReads.add(projections);
    cleanProjections(projections);
  }
}

export function archivePath(archive: SessionArchive, name: string) {
  if (!validName(name)) throw new Error("Invalid session path");
  const current = reads.getStore();
  const scope = current && !finishedReads.has(current) ? current : backgroundReads;
  if (scope === backgroundReads && !cleanupScheduled) {
    cleanupScheduled = true;
    void setImmediate().then(() => { cleanupScheduled = false; cleanProjections(backgroundReads); });
  }
  let projection = scope.get(archive);
  if (!projection) {
    platform.createPrivateDirectory(scratchRoot);
    projection = { dir: fs.mkdtempSync(path.join(scratchRoot, "read-")), names: new Set() };
    scope.set(archive, projection);
  }
  const target = path.join(projection.dir, name);
  const covered = [...projection.names].some(parent => name === parent || name.startsWith(`${parent}/`));
  if (!covered) {
    fs.rmSync(target, { force: true, recursive: true });
    try { archive.project(projection.dir, name); }
    catch { fail("SESSION_ARCHIVE_UNAVAILABLE", archive.meta.session_id); }
    projection.names.add(name);
  }
  return target;
}

export function archiveTemporary(dir: string, label: string) {
  return `${dir}.${label}-${randomUUID()}`;
}
