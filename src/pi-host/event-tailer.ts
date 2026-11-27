import * as fs from "node:fs";

/** Drops a half-written last line left by a crashed writer. Call before starting a new instance. */
export function truncatePartialTail(file: string) {
  if (!fs.existsSync(file)) return;
  const buf = fs.readFileSync(file);
  const end = buf.lastIndexOf(0x0a) + 1;
  if (end < buf.length) fs.truncateSync(file, end);
}

/** Reads complete lines after byteOffset; returns parsed events and the new offset. */
export function readFromByteOffset(file: string, byteOffset: number) {
  if (!fs.existsSync(file)) return { events: [] as any[], offset: byteOffset };
  const buf = fs.readFileSync(file).subarray(byteOffset);
  const end = buf.lastIndexOf(0x0a) + 1;
  const events = buf.subarray(0, end).toString("utf8").split("\n").filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
  return { events, offset: byteOffset + end };
}
