import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { acquireRootLock, missing, readCurrent, readJson, readRelease, safeId, unpublishedReleasePrefix, type Current, type ReleaseMarker } from "../launcher.ts";

import { fsyncPath } from "./opening-state.ts";
import { platform, type ProcessIdentity } from "../platform/index.ts";

export type { ProcessIdentity };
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
export const STATION_RECOVERY_BLOCK = "STATION_NORMALIZATION_FAILED";

export function readOptional<T>(name: string): T | null {
  try { return readJson(name) as T; } catch (error) { if (missing(error)) return null; throw error; }
}

export function writeAtomic(name: string, value: unknown) {
  const temp = `${name}.${randomUUID()}.tmp`;
  try {
    platform.createPrivateDirectory(path.dirname(name));
    fs.writeFileSync(temp, JSON.stringify(value) + "\n", { mode: platform.privateFileMode, flag: "wx" });
    fs.renameSync(temp, name);
  } finally { fs.rmSync(temp, { force: true }); }
}

export async function storeLock<T>(root: string, action: () => T | Promise<T>, timeout = 5_000) {
  const unlock = await acquireRootLock(root, "store", timeout);
  try { return await action(); } finally { await unlock(); }
}

export function processIdentity(pid: number): ProcessIdentity | null {
  return platform.processIdentity(pid);
}

export function isAlive(identity?: ProcessIdentity) {
  return identity !== undefined && processIdentity(identity.pid)?.starttime === identity.starttime;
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
  for (const id of directoryEntries(file(root, "releases"))) {
    if (protectedIds.has(id)) continue;
    const unpublished = id.startsWith(unpublishedReleasePrefix) &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id.slice(unpublishedReleasePrefix.length));
    if (!unpublished && !safeId(id)) continue;
    const name = file(root, `releases/${id}`);
    removeCollectedDirectory(name);
  }
  for (const entry of directoryEntries(file(root, "staging"))) {
    const name = file(root, `staging/${entry}`);
    removeCollectedDirectory(name);
  }
}

function removeCollectedDirectory(dir: string) {
  if (platform.removeCollectedDirectory) {
    platform.removeCollectedDirectory(dir, path.join(path.dirname(dir), `${unpublishedReleasePrefix}${randomUUID()}`));
    return;
  }
  platform.unsealReadOnly(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

export interface Boot { id: string; release: string; spawned_at: number; state: "spawned" | "healthy" | "stable" | "handed_off";
  pid?: number; starttime?: string; stable_at?: number; handoff_id?: string }
const bootWindow = 10 * 60_000;
export const readBoots = (root: string) => readOptional<Boot[]>(file(root, "boots.json")) ?? [];
export const recentBoots = (root: string) => readBoots(root).filter(b => Date.now() - b.spawned_at <= bootWindow);
export function bootAlive(boot: Boot) {
  return boot.pid !== undefined && boot.starttime !== undefined && isAlive({ pid: boot.pid, starttime: boot.starttime });
}
export const UPGRADE_WINDOW_MS = 24 * 60 * 60_000;

export function upgradeWindowError(detail: string) {
  return Object.assign(new Error(`CRASH_LOOP_NEEDS_ROLLBACK: ${detail}`), { code: "CRASH_LOOP_NEEDS_ROLLBACK" });
}

function relevantBoots(boots: Boot[], current: Current) {
  return boots.filter(b => (current.handoff_id && b.handoff_id === current.handoff_id) ||
    (b.release === current.release && b.spawned_at >= Date.parse(current.committed_at)));
}

export function releaseFirstAttempt(root: string, current: Current, bootId?: string) {
  const boots = readBoots(root);
  const relevant = relevantBoots(boots, current);
  if (relevant.some(b => b.state === "stable" || b.stable_at !== undefined)) return null;
  const started = relevant[0] ?? boots.find(b => b.id === bootId && b.release === current.release);
  if (!started || !Number.isSafeInteger(started.spawned_at) || started.spawned_at <= 0 || started.spawned_at > Date.now())
    throw upgradeWindowError("FIRST_ATTEMPT_UNAVAILABLE");
  return started.spawned_at;
}

export function assertUpgradeWindow(first: number | null) {
  if (first !== null && Date.now() - first >= UPGRADE_WINDOW_MS) throw upgradeWindowError("STABILITY_WINDOW_EXPIRED");
}

export function crashLoop(root: string, release: string) {
  const current = readCurrent(root)?.current;
  if (!current || current.release !== release) return false;
  const relevant = relevantBoots(readBoots(root), current);
  const reset = relevant.findLastIndex(b => b.state === "stable" || b.stable_at !== undefined);
  const last = relevant.slice(reset + 1).filter(b => b.state !== "handed_off").slice(-3);
  return last.length === 3 && last.every(b => Date.now() - b.spawned_at <= bootWindow && !bootAlive(b));
}

function writeBoots(root: string, boots: Boot[]) {
  const target = file(root, "boots.json");
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    platform.createPrivateDirectory(path.dirname(target));
    fs.writeFileSync(temp, JSON.stringify(boots) + "\n", { mode: platform.privateFileMode, flag: "wx", flush: true });
    fs.renameSync(temp, target);
    fsyncPath(path.dirname(target));
  } finally { fs.rmSync(temp, { force: true }); }
}

export function recordBoot(root: string, release: string, handoff_id?: string) {
  const id = randomUUID();
  const boots = readBoots(root);
  const current = readCurrent(root)?.current;
  const relevant = current ? relevantBoots(boots, current) : [];
  const first = relevant[0], stable = relevant.findLast(b => b.stable_at !== undefined || b.state === "stable");
  const keep = boots.filter(b => b === first || b === stable || Date.now() - b.spawned_at <= bootWindow || bootAlive(b));
  writeBoots(root, [...keep, { id, release, spawned_at: Date.now(), state: "spawned", ...(handoff_id ? { handoff_id } : {}) }]);
  return id;
}
export function attachBoot(root: string, id: string, identity: ProcessIdentity | null) {
  if (!identity) return;
  writeBoots(root, readBoots(root).map(b => b.id === id ? { ...b, ...identity } : b));
}
export function linkBootToHandoff(root: string, id: string | undefined, handoffId: string) {
  if (!id) return;
  const boots = readBoots(root);
  if (!boots.some(b => b.id === id)) return;
  writeBoots(root, boots.map(b => b.id === id ? { ...b, handoff_id: handoffId } : b));
}
export function markBoot(root: string, id: string | undefined, release: string, state: "healthy" | "stable" | "handed_off") {
  const self = processIdentity(process.pid);
  if (!id || !self) return false;
  const boots = readBoots(root);
  const boot = boots.find(b => b.id === id && b.release === release && (!b.pid || b.pid === self.pid && b.starttime === self.starttime));
  if (!boot || (state === "stable" && boot.state !== "healthy") || (state === "healthy" && boot.state !== "spawned")) return false;
  writeBoots(root, boots.map(b => b === boot ? { ...b, ...self, state,
    ...(state === "stable" ? { stable_at: Date.now() } : {}) } : b));
  return true;
}
export function stableDelay() {
  const ms = Number(process.env.JAXON_STABLE_MS);
  return Number.isInteger(ms) && ms > 0 && ms <= 120_000 ? ms : 120_000;
}
