import { discardOpeningStaging, confirmOpening } from "./opening-state.ts";
import * as fs from "node:fs";
import { OpError } from "../ops/errors.ts";
import { readReleaseState } from "./state-preflight.ts";
import { acquireRootLock, checkPinnedNode, diskSchema, installSelf, nodeStat, readCurrent, writeCurrent } from "../launcher.ts";
import { assertRestartable, releaseTier } from "./meta.ts";
import { startReleaseDaemon } from "./handoff.ts";
import { STATION_RECOVERY_BLOCK, bootAlive, crashLoop, failures, file, pending, readOptional, recentBoots, recordBoot, recordFailure, releaseFor, releasePath, storeLock, writeAtomic } from "./store.ts";

function assertRollbackBoundary(root: string) {
  try {
    if (!confirmOpening(root)) return;
  } catch { rollbackUnavailable("SERVICE_OPENING_RESTORE_BACKUP"); }
  rollbackUnavailable("SERVICE_OPENING_RESTORE_BACKUP");
}

function rollbackUnavailable(detail: string): never {
  throw Object.assign(new Error(`CRASH_LOOP_NEEDS_ROLLBACK: ${detail}`), { code: "CRASH_LOOP_NEEDS_ROLLBACK" });
}

function previousTarget(root: string, selected: NonNullable<ReturnType<typeof readCurrent>>, major: boolean) {
  assertRollbackBoundary(root);
  if (!selected.current.previous) throw new Error("NO_PREVIOUS_RELEASE");
  const previous = releaseFor(root, selected.current.previous);
  const tier = releaseTier(selected.marker, previous);
  if (tier.tier === "T2" && !major) throw new Error("MAJOR_UPGRADE_REQUIRES_CONSENT");
  if (tier.tier !== "T1" && tier.tier !== "T2") throw new Error("reason" in tier ? tier.reason : "NO_PREVIOUS_RELEASE");
  if (diskSchema(root) !== previous.runtime.state_schema) throw new Error("STATE_SCHEMA_UNSUPPORTED");
  assertRestartable(previous.node);
  // The older runtime may reject unreadable shared state before it starts.
  // Do not consume the rollback pointer until the data passes its read gate.
  readReleaseState(root, true);
  return previous;
}

function switchBack(root: string, selected: NonNullable<ReturnType<typeof readCurrent>>, previous: ReturnType<typeof previousTarget>) {
  recordFailure(root, selected.marker, "crash_loop");
  writeCurrent(root, { release: previous.id, previous: null, committed_at: new Date().toISOString() });
  discardOpeningStaging(root);
  const blockPath = file(root, "recovery-blocked.json");
  const block = readOptional<{ release?: string; reason?: string }>(blockPath);
  if (block?.reason === STATION_RECOVERY_BLOCK && block.release === selected.marker.id) fs.rmSync(blockPath, { force: true });
}

export async function coldRollback(root: string, allowMajor: boolean) {
  return storeLock(root, async () => {
    if (pending(root)) throw new Error("HANDOFF_IN_PROGRESS");
    const unlock = await acquireRootLock(root, "host", 0);
    try {
      const selected = readCurrent(root);
      if (!selected) throw new Error("RUNTIME_STORE_CORRUPT: no usable current release");
      if (diskSchema(root) !== selected.marker.runtime.state_schema) throw new Error("STATE_SCHEMA_UNSUPPORTED");
      assertRollbackBoundary(root);
      if (!crashLoop(root, selected.marker.id)) rollbackUnavailable("no active crash loop; retry through the daemon");
      let previous;
      try { previous = previousTarget(root, selected, allowMajor); }
      catch (error) { return rollbackUnavailable((error as Error).message); }
      switchBack(root, selected, previous);
      startReleaseDaemon(root, previous, recordBoot(root, previous.id));
      return previous;
    } finally { await unlock(); }
  });
}

export async function coldRepairNode(root: string, packageName: string, node: string) {
  return storeLock(root, async () => {
    if (pending(root)) return null;
    let unlock;
    try { unlock = await acquireRootLock(root, "host", 0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "LOCK_BUSY") return null;
      throw error;
    }
    try {
      const selected = readCurrent(root);
      if (!selected) throw new Error("RUNTIME_STORE_CORRUPT");
      if (recentBoots(root).some(boot => bootAlive(boot))) return null;
      const { marker, releaseRoot } = selected;
      let target;
      try {
        if (diskSchema(root) !== marker.runtime.state_schema) throw new Error("STATE_SCHEMA_UNSUPPORTED");
        readReleaseState(root, false);
        const executable = fs.realpathSync(node);
        target = await installSelf(root, releaseRoot, packageName, { executable });
        if (target.id === marker.id) throw new Error("no distinct ABI variant to activate");
        if (target.node.exec_path !== executable) throw new Error("NODE_RUNTIME_CHANGED");
        assertRestartable(target.node);
        writeCurrent(root, { release: target.id, previous: null, committed_at: new Date().toISOString() });
      } catch (error) {
        throw new OpError("NODE_RUNTIME_INCOMPATIBLE", `NODE_RUNTIME_INCOMPATIBLE: ${error instanceof Error ? error.message : String(error)}`);
      }
      return target;
    } finally { await unlock(); }
  });
}

/** Initial spawn reservations are serialized under store and a nonblocking host probe. */
export async function coldStart(root: string, packageName: string, rollback: "automatic" | "explicit" = "automatic", storeTimeout = 5_000) {
  return storeLock(root, async () => {
    if (pending(root)) return null;
    let unlock;
    try { unlock = await acquireRootLock(root, "host", 0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "LOCK_BUSY") return null;
      throw error;
    }
    try {
      const selected = readCurrent(root);
      if (!selected) throw new Error("RUNTIME_STORE_CORRUPT: no usable current release");
      let marker = selected.marker;
      if (diskSchema(root) !== marker.runtime.state_schema) throw new Error("STATE_SCHEMA_UNSUPPORTED");
      let active;
      try { active = confirmOpening(root); } catch { rollbackUnavailable("SERVICE_OPENING_RESTORE_BACKUP"); }
      const blocked = readOptional<{ release?: string; reason?: string }>(file(root, "recovery-blocked.json"));
      if (!active && blocked?.release === marker.id && blocked.reason !== STATION_RECOVERY_BLOCK) throw new Error("NODE_RUNTIME_INCOMPATIBLE: last handoff could not safely restart the previous daemon");
      const boots = recentBoots(root).filter(b => b.release === marker.id);
      const last = boots.at(-1);
      if (last && (bootAlive(last) || Date.now() - last.spawned_at < 750)) return null;
      if (crashLoop(root, marker.id)) {
        // Let an explicit rollback own the transition instead of consuming its
        // previous pointer while the CLI is still trying to connect.
        if (rollback === "explicit") rollbackUnavailable("use the explicit cold rollback path");
        const age = Date.now() - Date.parse(selected.current.committed_at);
        if (!Number.isFinite(age) || age < 0 || age >= 24 * 60 * 60_000) rollbackUnavailable("release is outside the automatic rollback window");
        let previous;
        try { previous = previousTarget(root, selected, false); }
        catch (error) { return rollbackUnavailable((error as Error).message); }
        switchBack(root, selected, previous);
        marker = previous;
      }
      try { checkPinnedNode(marker.node); }
      catch {
        const callerPin = JSON.stringify({ path: process.execPath, abi: process.versions.modules, stat: nodeStat(process.execPath) });
        const lastRepair = readOptional<{ release?: string; caller?: string }>(file(root, "cold-repair-failed.json"));
        if (lastRepair?.release === marker.id && lastRepair.caller === callerPin)
          throw new Error("NODE_RUNTIME_INCOMPATIBLE: the cold repair already failed with this executable");
        try {
          const replacement = await installSelf(root, releasePath(root, marker.id), packageName);
          assertRestartable(replacement.node);
          if (failures(root).some(({ value }) => value.release === replacement.id && JSON.stringify(value.node) === JSON.stringify(replacement.node)))
            throw new Error("replacement has previously failed");
          writeCurrent(root, { release: replacement.id, previous: selected.current.opening_previous ? null : marker.id,
            ...(selected.current.opening_previous ? { opening_previous: selected.current.opening_previous } : {}), committed_at: new Date().toISOString() });
          marker = replacement;
        } catch (error) {
          writeAtomic(file(root, "cold-repair-failed.json"), { release: marker.id, caller: callerPin });
          throw new Error("NODE_RUNTIME_INCOMPATIBLE: cold repair failed", { cause: error });
        }
      }
      return startReleaseDaemon(root, marker, recordBoot(root, marker.id));
    } finally { await unlock(); }
  }, storeTimeout);
}
