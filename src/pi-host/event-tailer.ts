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
  let fd: number;
  try { fd = fs.openSync(file, "r"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { events: [] as any[], offset: byteOffset };
    throw error;
  }
  let buf: Buffer;
  try {
    const remaining = fs.fstatSync(fd).size - byteOffset;
    if (remaining <= 0) return { events: [] as any[], offset: byteOffset };
    buf = Buffer.allocUnsafe(remaining);
    let read = 0;
    while (read < remaining) {
      const length = fs.readSync(fd, buf, read, remaining - read, byteOffset + read);
      if (!length) break;
      read += length;
    }
    buf = buf.subarray(0, read);
  } finally { fs.closeSync(fd); }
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
