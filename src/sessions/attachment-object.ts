import * as fs from "node:fs";
import * as path from "node:path";
import { readSnapshotObject } from "./objects.ts";
import type { AttachmentRecord } from "./attachments.ts";

export function readMedia(dataRoot: string, record: Pick<AttachmentRecord, "sha256" | "bytes" | "object_ref">) {
  const ref = record.object_ref;
  if (!/^[a-f0-9]{64}$/.test(record.sha256) || !Number.isSafeInteger(record.bytes) || record.bytes < 1 ||
      record.bytes > 20 * 1024 * 1024 || !ref || ref.kind !== "attachment_media" || ref.logical_name !== "attachment-media" ||
      ref.bytes !== record.bytes || ref.object_id !== `sha256:${record.sha256}`) throw new Error("ATTACHMENT_DELIVERY_FAILED");
  return readSnapshotObject(ref, dataRoot);
}

type Pointer = Pick<AttachmentRecord, "attachment_id" | "sha256" | "media_type">;

export function committedMedia(file: (name: string) => string, pointers: readonly Pointer[]): AttachmentRecord[] {
  if (!pointers.length) return [];
  const read = (name: string) => {
    const filename = file(name);
    return fs.lstatSync(filename, { throwIfNoEntry: false })?.isFile() ? JSON.parse(fs.readFileSync(filename, "utf8")) : undefined;
  };
  const meta = read("meta.json");
  const records: AttachmentRecord[] = [...(meta?.fork_media ?? []), ...(meta?.pending_media ?? [])];
  const inbox = file("inbox");
  if (fs.lstatSync(inbox, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of fs.readdirSync(inbox)) {
      if (!/^turn_\d+\.json$/.test(name)) continue;
      const state = read(`inbox/${name.replace(/\.json$/, ".state.json")}`);
      if (!state || (state.state === "queued" && !meta?.queue?.some((item: { turn_id: string }) => item.turn_id === name.slice(0, -5)))) continue;
      records.push(...(read(`inbox/${name}`)?.attachments ?? []));
    }
  }
  return pointers.map(pointer => {
    const record = records.find(value => value?.attachment_id === pointer.attachment_id && value.sha256 === pointer.sha256 &&
      value.media_type === pointer.media_type);
    if (!record?.object_ref) throw Object.assign(new Error("ATTACHMENT_DELIVERY_FAILED"), { code: "ATTACHMENT_DELIVERY_FAILED" });
    return record;
  });
}
