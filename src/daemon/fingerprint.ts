import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { CODE_ROOT, RELEASE } from "../root.ts";

const manifest = path.join(CODE_ROOT, "dist", "BUILD_INFO.json");
const lockfile = path.join(CODE_ROOT, "package-lock.json");

function metadata(): string {
  return [manifest, lockfile].map((file) => {
    const stat = fs.statSync(file, { bigint: true });
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  }).join(";");
}

let cached: { metadata: string; fingerprint: string } | undefined;

/** No fingerprint is available while the build is missing, invalid or being exchanged. */
export function computeFingerprint({ checkMtime = false } = {}): string | undefined {
  if (RELEASE) return RELEASE.id;
  try {
    const before = metadata();
    if (checkMtime && cached?.metadata === before) return cached.fingerprint;

    const info = JSON.parse(fs.readFileSync(manifest, "utf8"));
    const contentHash: unknown = info?.content_hash;
    if (typeof contentHash !== "string" || !/^[0-9a-f]{64}$/.test(contentHash)) return;
    const fingerprint = createHash("sha256").update(contentHash).update(fs.readFileSync(lockfile)).digest("hex");
    if (before !== metadata()) return; // Don't cache a result assembled across releases.
    cached = { metadata: before, fingerprint };
    return fingerprint;
  } catch {
    // Retry on the next check, including when dist/ is briefly absent during publication.
    return undefined;
  }
}
