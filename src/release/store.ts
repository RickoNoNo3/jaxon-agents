import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { acquireRootLock, missing, readJson, readRelease, safeId, setWritable, type ReleaseMarker } from "../launcher.ts";

export interface ProcessIdentity { pid: number; starttime: string }
export interface Pending {
  handoff_id: string;
  from: string;
  to: string;
  tier: "T1" | "T2";
  rollback: "from" | "none";
  node: ReleaseMarker["node"];
  from_daemon: ProcessIdentity;
  watchdog?: ProcessIdentity;
  retiring?: boolean;
  candidate?: ProcessIdentity;
  state: "open" | "aborting";
  started_at: number;
  deadline?: number;
}

export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
export const file = (root: string, name: string) => path.join(root, "runtime", name);

export function readOptional<T>(name: string): T | null {
  try { return readJson(name) as T; } catch (error) { if (missing(error)) return null; throw error; }
}

export function writeAtomic(name: string, value: unknown) {
  const temp = `${name}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(name), { recursive: true, mode: 0o700 });
    fs.writeFileSync(temp, JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(temp, name);
  } finally { fs.rmSync(temp, { force: true }); }
}

export async function storeLock<T>(root: string, action: () => T | Promise<T>, timeout = 5_000) {
  const unlock = await acquireRootLock(root, "store", timeout);
  try { return await action(); } finally { await unlock(); }
}

export function processIdentity(pid: number): ProcessIdentity | null {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  try {
    if (fs.statSync(`/proc/${pid}`).uid !== process.getuid?.()) return null;
    const raw = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = raw.slice(raw.lastIndexOf(")") + 2).trim().split(/\s+/);
    return fields[0] !== "Z" && fields[0] !== "X" && /^\d+$/.test(fields[19] ?? "") ? { pid, starttime: fields[19] } : null;
  } catch { return null; }
}

export function isAlive(identity?: ProcessIdentity) {
  return identity !== undefined && processIdentity(identity.pid)?.starttime === identity.starttime;
}

export function containsEnv(identity: ProcessIdentity, keyValue: string) {
  try {
    return isAlive(identity) && fs.readFileSync(`/proc/${identity.pid}/environ`, "utf8").split("\0").includes(keyValue) && isAlive(identity);
  } catch { return false; }
}

export function pending(root: string): Pending | null {
  const p = readOptional<Pending>(file(root, "pending.json"));
  if (p && (!/^[a-f\d-]{36}$/.test(p.handoff_id) || !safeId(p.from) || !safeId(p.to) || p.from === p.to ||
    !["open", "aborting"].includes(p.state) || !["from", "none"].includes(p.rollback) || !Number.isFinite(p.started_at)))
    throw new Error("RUNTIME_STORE_CORRUPT: invalid handoff record");
  return p;
}

export const releasePath = (root: string, id: string) => {
  if (!safeId(id)) throw new Error("RUNTIME_STORE_CORRUPT: invalid release ID");
  return file(root, `releases/${id}`);
};
export const releaseFor = (root: string, id: string) => readRelease(releasePath(root, id), root);
export function forgetPending(root: string) { fs.rmSync(file(root, "pending.json"), { force: true }); }

interface Failed { release: string; version: string; node: ReleaseMarker["node"]; reason: string; log?: string; at: number }
function failedPath(root: string, release: ReleaseMarker) {
  const nodeKey = createHash("sha256").update(JSON.stringify(release.node)).digest("hex").slice(0, 16);
  return file(root, `failed/${release.id}--${nodeKey}.json`);
}
export function recordFailure(root: string, release: ReleaseMarker, reason: string, log?: string) {
  writeAtomic(failedPath(root, release), { release: release.id, version: release.version, node: release.node, reason, log, at: Date.now() });
}
export function failures(root: string) {
  const dir = file(root, "failed");
  return directoryEntries(dir).filter(leaf => leaf.endsWith(".json"))
    .flatMap(leaf => {
      const name = path.join(dir, leaf);
      const value = readOptional<Failed>(name);
      return value ? [{ name, value }] : [];
    });
}

function directoryEntries(dir: string): string[] {
  try { return fs.readdirSync(dir); } catch (error) { if (missing(error)) return []; throw error; }
}

export function acquireLease(root: string, release: string) {
  const owner = processIdentity(process.pid);
  if (!owner) throw new Error("Could not establish release lease");
  const name = file(root, `leases/${owner.pid}-${owner.starttime}.json`);
  writeAtomic(name, { release, ...owner });
  return () => { fs.rmSync(name, { force: true }); };
}

export function collect(root: string, keep: Iterable<string>) {
  const protectedIds = new Set(keep);
  for (const leaf of directoryEntries(file(root, "leases"))) {
    if (!/^\d+-\d+\.json$/.test(leaf)) continue;
    const name = file(root, `leases/${leaf}`);
    const lease = readOptional<ProcessIdentity & { release: string }>(name);
    if (!lease) continue;
    if (isAlive(lease)) protectedIds.add(lease.release);
    else fs.rmSync(name, { force: true });
  }
  for (const id of directoryEntries(file(root, "releases"))) if (safeId(id) && !protectedIds.has(id)) {
    const name = releasePath(root, id);
    setWritable(name, true);
    fs.rmSync(name, { recursive: true, force: true });
  }
  for (const entry of directoryEntries(file(root, "staging"))) {
    const name = file(root, `staging/${entry}`);
    setWritable(name, true);
    fs.rmSync(name, { recursive: true, force: true });
  }
}

interface Boot { id: string; release: string; started_at: number; healthy?: boolean; process?: ProcessIdentity }
const bootWindow = 10 * 60_000;
export function recentBoots(root: string) {
  return (readOptional<Boot[]>(file(root, "boots.json")) ?? []).filter(b => Date.now() - b.started_at <= bootWindow);
}
export function recordBoot(root: string, release: string) {
  const id = randomUUID();
  writeAtomic(file(root, "boots.json"), [...recentBoots(root), { id, release, started_at: Date.now() }]);
  return id;
}
export function markHealthy(root: string, id: string | undefined, release: string) {
  const boots = recentBoots(root);
  if (id && boots.some(b => b.id === id && b.release === release))
    writeAtomic(file(root, "boots.json"), boots.map(b => b.id === id ? { ...b, healthy: true, process: processIdentity(process.pid) } : b));
}
