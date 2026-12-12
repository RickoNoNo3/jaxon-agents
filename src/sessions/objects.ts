import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { platform } from "../platform/index.ts";
import { DATA_ROOT } from "../root.ts";
import { businessDirectory } from "../release/opening-state.ts";

export const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export function syncDirectory(dir: string) {
  // Node cannot open directories for fsync on Windows.
  if (platform.tag === "win32") return;
  const fd = fs.openSync(dir, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export interface ObjectRef {
  object_id: string;
  kind: "preset_prompt" | "preset_executable" | "preset_config" | "attachment_media";
  logical_name: string;
  bytes: number;
}

function objectParent(root: string, dir: string) {
  for (const folder of [path.dirname(root), root, dir]) {
    try { fs.mkdirSync(folder, { mode: platform.privateDirectoryMode }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    if (!fs.lstatSync(folder).isDirectory()) throw new Error("Invalid snapshot object directory");
    platform.assertPrivateDirectory(folder);
  }
}

function objectDirectory(id: string, objects: string) {
  if (!/^sha256:[0-9a-f]{64}$/.test(id)) throw new Error("Invalid snapshot object ID");
  const digest = id.slice(7);
  return path.join(objects, "sha256", digest.slice(0, 2), digest);
}

/** Only known frozen resources. Harness configuration and caches remain private files. */
export function snapshotObjectKind(name: string): ObjectRef["kind"] | undefined {
  if (/^preset-snapshot\/(?:settings|harness)\.json$/.test(name)) return "preset_config";
  if (name === "embedded-system.txt" || /^preset-snapshot\/(?:SYSTEM|APPEND_SYSTEM)\.md$/.test(name)) return "preset_prompt";
  if (/^preset-snapshot\/bin\/(?:fd|rg)(?:\.exe)?$/.test(name)) return "preset_executable";
}

export function readSnapshotObject(ref: ObjectRef, dataRoot = DATA_ROOT, objects = businessDirectory(dataRoot, "objects")) {
  const kind = ref.logical_name === "attachment-media" ? "attachment_media" : snapshotObjectKind(ref.logical_name);
  if (!kind || kind !== ref.kind)
    throw new Error("Invalid snapshot object kind");
  const dir = objectDirectory(ref.object_id, objects);
  const metadata = path.join(dir, "meta.json");
  const payload = path.join(dir, "payload");
  const real = fs.realpathSync(dir);
  const stat = fs.lstatSync(payload);
  if (!(platform.samePath?.(real, dir) ?? real === dir) ||
      !fs.lstatSync(metadata).isFile() || !stat.isFile() || stat.size !== ref.bytes)
    throw new Error("Invalid snapshot object files");
  const info = JSON.parse(fs.readFileSync(metadata, "utf8"));
  const bytes = fs.readFileSync(payload);
  const digest = ref.object_id.slice(7);
  if (info.schema !== 1 || info.algorithm !== "sha256" || info.digest !== digest ||
      info.bytes !== ref.bytes || bytes.length !== ref.bytes || sha256(bytes) !== digest)
    throw new Error("Snapshot object failed verification");
  return bytes;
}

export function embeddedPromptRef(binding: { system_prompt_ref?: unknown; system_prefix_hash?: unknown } | null): ObjectRef {
  const ref = binding?.system_prompt_ref as ObjectRef | undefined;
  if (!ref || ref.kind !== "preset_prompt" || ref.logical_name !== "embedded-system.txt" ||
      !Number.isSafeInteger(ref.bytes) || ref.bytes < 0 || ref.object_id !== `sha256:${binding?.system_prefix_hash}`)
    throw new Error("Invalid embedded prompt object reference");
  return ref;
}

export function storeSnapshotObject(logical_name: string, kind: ObjectRef["kind"], bytes: Buffer, objects = businessDirectory(DATA_ROOT, "objects")): ObjectRef {
  const digest = sha256(bytes);
  const ref = { object_id: `sha256:${digest}`, logical_name, kind, bytes: bytes.length };
  const dir = objectDirectory(ref.object_id, objects);
  if (!fs.existsSync(dir)) {
    const parent = path.dirname(dir);
    objectParent(path.join(objects, "sha256"), parent);
    const temp = fs.mkdtempSync(path.join(parent, ".object-"));
    try {
      const file = path.join(temp, "payload");
      fs.writeFileSync(file, bytes, { flag: "wx", mode: platform.privateFileMode, flush: true });
      if (sha256(fs.readFileSync(file)) !== digest) throw new Error("Snapshot object write failed verification");
      fs.writeFileSync(path.join(temp, "meta.json"), JSON.stringify({
        schema: 1, algorithm: "sha256", digest, bytes: bytes.length,
      }) + "\n", { flag: "wx", mode: platform.privateFileMode, flush: true });
      syncDirectory(temp);
      // A valid object directory is nonempty, so rename cannot replace one published by a peer.
      try { fs.renameSync(temp, dir); }
      catch (error) { if (!fs.existsSync(dir)) throw error; }
      syncDirectory(parent);
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }
  if (!readSnapshotObject(ref, DATA_ROOT, objects).equals(bytes)) throw new Error("Snapshot object digest collision");
  return ref;
}
