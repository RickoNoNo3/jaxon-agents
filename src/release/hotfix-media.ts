import * as fs from "node:fs";
import * as path from "node:path";
import { SessionArchive } from "../sessions/archive.ts";
import { MAX_MEDIA_BYTES, type AttachmentRecord } from "../sessions/attachments.ts";
import { readSnapshotObject, sha256, storeSnapshotObject } from "../sessions/objects.ts";
import { platform } from "../platform/index.ts";

const envelope = /^inbox\/turn_(\d+)\.json$/;
const kinds = new Set(["media", "media_file", "attachment_ref", "human_media"]);
type Diagnostic = { session_id: string; record: string; ordinal?: number; reason: string };

function legacyBytes(file: string, expected: string, bytes: unknown): Buffer | undefined {
  try {
    if (fs.realpathSync(file) !== file) return;
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size < 1 || stat.size > MAX_MEDIA_BYTES ||
          (bytes !== undefined && bytes !== stat.size)) return;
      const data = Buffer.alloc(stat.size + 1);
      let n = 0;
      while (n < data.length) {
        const count = fs.readSync(fd, data, n, data.length - n, null);
        if (!count) break;
        n += count;
      }
      if (n === stat.size && sha256(data.subarray(0, n)) === expected) return data.subarray(0, n);
    } finally { fs.closeSync(fd); }
  } catch (error) {
    if (!["ENOENT", "EISDIR", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "EIO"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
}

function hasMediaObjectRef(record: string, content: Buffer) {
  try {
    const doc = JSON.parse(content.toString("utf8"));
    const fields = record === "meta.json" ? ["pending_media", "fork_media"] : ["attachments"];
    return fields.some(field => Array.isArray(doc?.[field]) && doc[field].some((item: AttachmentRecord) =>
      item && typeof item === "object" && kinds.has(item.source) && Object.hasOwn(item, "object_ref")));
  } catch { return false; }
}

export function containsConvertedMedia(root: string): boolean {
  const sessions = path.join(root, "state", "sessions");
  const st = fs.lstatSync(sessions, { throwIfNoEntry: false });
  if (!st) return false;
  if (!st.isDirectory()) throw new Error("SERVICE_OPENING_INVALID");
  const read = (dir: string, record: string) => {
    const absolute = path.join(dir, record);
    if (!fs.lstatSync(absolute, { throwIfNoEntry: false })?.isFile()) return false;
    return hasMediaObjectRef(record, fs.readFileSync(absolute));
  };
  for (const entry of fs.readdirSync(sessions, { withFileTypes: true })) {
    const match = /^(ses_[a-f0-9]+)(\.zst)?$/.exec(entry.name);
    if (!match) continue;
    const file = path.join(sessions, entry.name);
    if (match[2] && entry.isFile()) {
      try {
        const arc = new SessionArchive(file, match[1]);
        for (const [record, bytes] of arc.readFiles(name => name === "meta.json" ||
          (envelope.test(name) && arc.has(name.replace(/\.json$/, ".state.json"))))) {
          if (hasMediaObjectRef(record, bytes)) return true;
        }
      } catch { /* unreadable legacy archive remains isolated */ }
    } else if (!match[2] && entry.isDirectory()) {
      if (read(file, "meta.json")) return true;
      const inbox = path.join(file, "inbox");
      if (!fs.lstatSync(inbox, { throwIfNoEntry: false })?.isDirectory()) continue;
      for (const name of fs.readdirSync(inbox)) {
        if (/^turn_\d+\.json$/.test(name) && fs.lstatSync(path.join(inbox, name.replace(/\.json$/, ".state.json")), { throwIfNoEntry: false })?.isFile() &&
            read(file, `inbox/${name}`)) return true;
      }
    }
  }
  return false;
}

export async function migrateMedia(root: string, sessions: string, stagedObjects: string): Promise<Diagnostic[]> {
  const diagnostics: Diagnostic[] = [];
  const base = path.join(root, "state", "attachment-objects");
  for (const entry of fs.readdirSync(sessions, { withFileTypes: true })) {
    if (!/^(ses_[a-f0-9]+)(\.zst)?$/.test(entry.name)) continue;
    const archive = entry.name.endsWith(".zst");
    if (archive ? !entry.isFile() : !entry.isDirectory()) continue;
    const session_id = archive ? entry.name.slice(0, -4) : entry.name;
    const file = path.join(sessions, entry.name);
    const transform = (record: string, contents: Buffer) => {
      let value: Record<string, unknown>;
      try { value = JSON.parse(contents.toString("utf8")); } catch { return undefined; }
      if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
      const fields = record === "meta.json" ? ["pending_media", "fork_media"] : ["attachments"];
      let changed = false;
      for (const field of fields) {
        const items = value[field];
        if (!Array.isArray(items)) continue;
        value[field] = items.map((item: AttachmentRecord, ordinal: number) => {
          if (!item || typeof item !== "object" || !kinds.has(item.source) || typeof item.attachment_id !== "string") return item;
          const damaged = (reason: string) => { diagnostics.push({ session_id, record, ordinal, reason }); return item; };
          const digest = item.sha256;
          const ref = { object_id: `sha256:${digest}`, kind: "attachment_media" as const, logical_name: "attachment-media", bytes: item.bytes };
          if (Object.hasOwn(item, "object_ref")) {
            try {
              if (item.object_ref?.object_id !== ref.object_id || item.object_ref.kind !== ref.kind ||
                  item.object_ref.logical_name !== ref.logical_name || item.object_ref.bytes !== ref.bytes) throw new Error();
              readSnapshotObject(ref, root);
              return item;
            } catch { return damaged("object_unreadable"); }
          }
          if (typeof digest !== "string" || !/^[a-f\d]{64}$/.test(digest)) return damaged("legacy_digest_invalid");
          const data = legacyBytes(path.join(base, digest), digest, item.bytes);
          if (!data) return damaged("legacy_payload_unreadable");
          ref.bytes = data.length;
          if (fs.lstatSync(path.join(root, "objects", "sha256", digest.slice(0, 2), digest), { throwIfNoEntry: false })) {
            try { readSnapshotObject(ref, root); } catch { return damaged("object_unreadable"); }
          } else {
            storeSnapshotObject(ref.logical_name, ref.kind, data, stagedObjects);
          }
          changed = true;
          return { ...item, bytes: data.length, object_ref: ref };
        });
      }
      return changed ? Buffer.from(JSON.stringify(value) + "\n") : undefined;
    };
    if (archive) {
      let source: SessionArchive;
      try { source = new SessionArchive(file, session_id); }
      catch { diagnostics.push({ session_id, record: ".zst", reason: "archive_unreadable" }); continue; }
      const temp = `${file}.migration`;
      if (await source.rewriteFiles(temp, transform, name => name === "meta.json" ||
        (envelope.test(name) && source.has(name.replace(/\.json$/, ".state.json"))))) {
        await new SessionArchive(temp, session_id).verify();
        fs.renameSync(temp, file);
      }
    } else {
      const update = (name: string) => {
        const record = path.join(file, name);
        if (!fs.lstatSync(record, { throwIfNoEntry: false })?.isFile()) return;
        const next = transform(name, fs.readFileSync(record));
        if (!next) return;
        const temp = `${record}.migration`;
        fs.writeFileSync(temp, next, { flag: "wx", mode: platform.privateFileMode });
        fs.renameSync(temp, record);
      };
      update("meta.json");
      const inbox = path.join(file, "inbox");
      if (!fs.lstatSync(inbox, { throwIfNoEntry: false })?.isDirectory()) continue;
      for (const name of fs.readdirSync(inbox)) {
        const match = /^turn_(\d+)\.json$/.exec(name);
        if (match && fs.lstatSync(path.join(inbox, `turn_${match[1]}.state.json`), { throwIfNoEntry: false })?.isFile()) update(`inbox/${name}`);
      }
    }
  }
  return diagnostics;
}
