import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { STATE } from "../agents/directory-store.ts";
import { fail } from "../ops/errors.ts";
import { discardPrivateReadOnlyFile, platform, writePrivateReadOnlyFile } from "../platform/index.ts";

export const attachmentPrincipal = Symbol("attachmentPrincipal");
/** Human media the master forwards verbatim; resolved before any dispatch is accepted. */
export const forwardedHumanMedia = Symbol("forwardedHumanMedia");
export const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL = 64 * 1024 * 1024;
const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const objects = path.join(STATE, "attachment-objects");

export type MediaInput =
  | { type: "media"; media_type: string; data_base64: string; display_name?: string }
  | { type: "media_file"; media_type: string; path: string; display_name?: string }
  | { type: "attachment_ref"; attachment_id: string };
export type AttachmentInput = MediaInput | { type: "text_file"; path: string };
/** An attachment object keeps its origin: media the human attached is never re-labelled as agent-made. */
export type AttachmentSource = MediaInput["type"] | "human_media";
export const MAX_MEDIA_ITEMS = 16;
export type AttachmentRecord = {
  attachment_id: string; media_type: string; bytes: number; sha256: string;
  source: AttachmentSource; display_name?: string;
  owner_binding: { principal: string; workspace: string; session_id?: string };
  /** Set only on media the human attached: which human turn carries it and its position there. */
  human_message_id?: string; human_ordinal?: number;
  retain_refs?: { session_id: string; turn_id?: string };
};
export type PreparedMedia = { record: AttachmentRecord; bytes?: Buffer };

export function attachmentProjection({ attachment_id, media_type, display_name, sha256 }: AttachmentRecord) {
  return { type: "attachment", attachment_id, media_type, sha256, ...(display_name !== undefined ? { display_name } : {}), render: "native" } as const;
}

export function attachmentRequestIdentity(inputs: AttachmentInput[]) {
  return inputs.map(a => {
    switch (a.type) {
      case "media": return { type: a.type, media_type: a.media_type, display_name: a.display_name, sha256: hash(a.data_base64) };
      case "media_file": return { type: a.type, media_type: a.media_type, display_name: a.display_name, path: path.normalize(a.path) };
      case "text_file": return { ...a, path: path.normalize(a.path) };
      case "attachment_ref": return a;
    }
  });
}

const ascii = (bytes: Buffer, start: number, end: number) => bytes.toString("latin1", start, end);
function sniff(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) && ascii(bytes, 12, 16) === "IHDR") return "image/png";
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(ascii(bytes, 0, 6))) return "image/gif";
  if (ascii(bytes, 0, 4) === "RIFF") {
    if (ascii(bytes, 8, 12) === "WEBP") return "image/webp";
    if (ascii(bytes, 8, 12) === "WAVE") return "audio/wav";
  }
  if (ascii(bytes, 0, 4) === "fLaC") return "audio/flac";
  if (ascii(bytes, 0, 4) === "OggS" && (ascii(bytes, 28, 36) === "OpusHead" || ascii(bytes, 28, 35) === "\x01vorbis")) return "audio/ogg";
  if (ascii(bytes, 0, 3) === "ID3" || (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0 && (bytes[2] & 0xf0) !== 0xf0)) return "audio/mpeg";
}

function inside(workspace: string, file: string) {
  const relative = path.relative(workspace, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function loadMediaFile(workspace: string, base: string, input: string) {
  if (!input || path.isAbsolute(input)) fail("ATTACHMENT_PATH_OUT_OF_BOUNDS");
  const target = path.resolve(base, input);
  if (!inside(base, target)) fail("ATTACHMENT_PATH_OUT_OF_BOUNDS");
  try {
    const real = fs.realpathSync(target);
    if (!inside(workspace, real)) fail("ATTACHMENT_PATH_OUT_OF_BOUNDS");
    const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fs.fstatSync(fd, { bigint: true });
      if (!stat.isFile()) fail("INVALID_ARGUMENT");
      if (stat.size > MAX_MEDIA_BYTES) fail("ATTACHMENT_TOO_LARGE");
      const validatePath = () => {
        const resolved = fs.realpathSync(target);
        if (resolved !== real || !inside(workspace, resolved)) fail("ATTACHMENT_PATH_OUT_OF_BOUNDS");
        const current = fs.lstatSync(real, { bigint: true });
        if (current.dev !== stat.dev || current.ino !== stat.ino || !current.isFile()) fail("ATTACHMENT_PATH_OUT_OF_BOUNDS");
      };
      validatePath();
      const data = Buffer.alloc(Number(stat.size) + 1);
      let used = 0;
      while (used < data.length) {
        const count = fs.readSync(fd, data, used, data.length - used, null);
        if (!count) break;
        used += count;
      }
      validatePath();
      const after = fs.fstatSync(fd, { bigint: true });
      if (used !== Number(stat.size) || after.ctimeNs !== stat.ctimeNs || after.mtimeNs !== stat.mtimeNs) fail("ATTACHMENT_NOT_AVAILABLE");
      return data.subarray(0, used);
    } finally { fs.closeSync(fd); }
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) fail("ATTACHMENT_NOT_AVAILABLE");
    throw error;
  }
}

function decode(data: string) {
  if (data.length > Math.ceil(MAX_MEDIA_BYTES / 3) * 4) fail("ATTACHMENT_TOO_LARGE");
  const bytes = Buffer.from(data, "base64");
  if (bytes.toString("base64").replace(/=+$/, "") !== data.replace(/=+$/, "") || /={3,}$/.test(data)) fail("INVALID_ARGUMENT");
  return bytes;
}

/** A recorded grant is only usable while its immutable object is still present at the recorded size. */
function objectPresent(record: AttachmentRecord) {
  const stat = fs.statSync(path.join(objects, record.sha256), { throwIfNoEntry: false });
  return Boolean(stat?.isFile() && stat.size === record.bytes && record.bytes <= MAX_MEDIA_BYTES);
}

export function prepareMedia(inputs: AttachmentInput[], workspace: string, principal: string | undefined,
  resolve: (id: string, workspace: string, principal: string) => AttachmentRecord | undefined,
  forwarded: AttachmentRecord[] = []) {
  const media = inputs.filter(input => input.type !== "text_file");
  // The same human object may be cited more than once; it still arrives once per target turn.
  const cited = [...new Map(forwarded.map(record => [record.attachment_id, record])).values()];
  if (!media.length && !cited.length) return [];
  if (inputs.length + cited.length > MAX_MEDIA_ITEMS) return fail("ATTACHMENT_TOO_LARGE");
  let root: string;
  try { root = fs.realpathSync(workspace); }
  catch { return fail("ATTACHMENT_NOT_AVAILABLE"); }
  if (!principal) return fail("ATTACHMENT_NOT_AVAILABLE");
  const prepared: PreparedMedia[] = [];
  let total = 0;
  for (const input of media) {
    if (input.type === "attachment_ref") {
      const record = resolve(input.attachment_id, root, principal) ?? fail("ATTACHMENT_NOT_AVAILABLE");
      if (!objectPresent(record)) fail("ATTACHMENT_NOT_AVAILABLE");
      prepared.push({ record });
      total += record.bytes;
    } else {
      const data = input.type === "media" ? decode(input.data_base64) : loadMediaFile(root, path.resolve(workspace), input.path);
      if (data.length > MAX_MEDIA_BYTES) fail("ATTACHMENT_TOO_LARGE");
      const media_type = sniff(data);
      if (!media_type || media_type !== input.media_type) fail("ATTACHMENT_TYPE_UNSUPPORTED");
      const record: AttachmentRecord = { attachment_id: `att_${randomUUID()}`, media_type: input.media_type, bytes: data.length,
        sha256: hash(data), source: input.type, display_name: input.display_name, owner_binding: { principal, workspace: root } };
      prepared.push({ record, bytes: data });
      total += data.length;
    }
    if (total > MAX_TOTAL) fail("ATTACHMENT_TOO_LARGE");
  }
  for (const record of cited) {
    // The human keeps authorship; the target receives the same immutable object under its own grant,
    // and the forwarding grant itself is not a fresh human message.
    const { human_message_id: _message, human_ordinal: _ordinal, ...plain } = record;
    prepared.push({ record: { ...plain, source: "human_media", owner_binding: { principal, workspace: root } } });
    total += record.bytes;
  }
  if (total > MAX_TOTAL) fail("ATTACHMENT_TOO_LARGE");
  return prepared;
}

export function bindMedia(record: AttachmentRecord, workspace: string, session_id: string, turn_id?: string): AttachmentRecord {
  return { ...record, owner_binding: { ...record.owner_binding, workspace, session_id }, retain_refs: { session_id, turn_id } };
}

export function commitMedia(media: PreparedMedia[]) {
  if (!media.length) return [];
  platform.createPrivateDirectory(objects);
  for (const { record, bytes } of media) {
    if (!bytes) continue;
    const file = path.join(objects, record.sha256);
    if (fs.existsSync(file)) continue;
    const temp = path.join(objects, `.tmp-${randomUUID()}`);
    try {
      writePrivateReadOnlyFile(temp, bytes);
      fs.renameSync(temp, file);
    } finally { discardPrivateReadOnlyFile(temp); }
  }
  return media.map(({ record }) => record);
}

export { readMedia } from "./attachment-object.ts";
