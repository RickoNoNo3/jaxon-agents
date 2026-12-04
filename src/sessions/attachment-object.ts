import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { AttachmentRecord } from "./attachments.ts";

export function readMedia(objects: string, record: Pick<AttachmentRecord, "sha256" | "bytes">) {
  if (!/^[a-f0-9]{64}$/.test(record.sha256)) throw new Error("ATTACHMENT_DELIVERY_FAILED");
  if (!Number.isSafeInteger(record.bytes) || record.bytes < 1 || record.bytes > 20 * 1024 * 1024) throw new Error("ATTACHMENT_DELIVERY_FAILED");
  const fd = fs.openSync(path.join(objects, record.sha256), fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size !== record.bytes) throw new Error("ATTACHMENT_DELIVERY_FAILED");
    const buffer = Buffer.alloc(record.bytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = fs.readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    const bytes = buffer.subarray(0, length);
    if (length !== record.bytes || createHash("sha256").update(bytes).digest("hex") !== record.sha256) throw new Error("ATTACHMENT_DELIVERY_FAILED");
    return bytes;
  } finally { fs.closeSync(fd); }
}
