import { discardOpeningStaging } from "./opening-state.ts";
import { openingGeneration, restoreOpeningBackup } from "./opening-generation.ts";
import { installArchive } from "./download.ts";
import { catalogSource, fileCatalog, fileTarget, httpsCatalog, localTarball, npmCatalog, registryTarget } from "../upgrade/catalog.ts";
import * as path from "node:path";
import * as fs from "node:fs";
import { OpError } from "../ops/errors.ts";
import { readReleaseState } from "./state-preflight.ts";
import { acquireRootLock, checkPinnedNode, compareVersions, diskSchema, installSelf, nodeStat, readCurrent, writeCurrent } from "../launcher.ts";
import { assertRestartable, releaseTier } from "./meta.ts";
import { startReleaseDaemon } from "./handoff.ts";
import { STATION_RECOVERY_BLOCK, assertUpgradeWindow, bootAlive, crashLoop, failures, file, pending, readOptional, recentBoots, recordBoot, recordFailure, releaseFirstAttempt, releaseFor, releasePath, storeLock, upgradeWindowError, writeAtomic } from "./store.ts";

type Selected = NonNullable<ReturnType<typeof readCurrent>>;

function assertRollbackBoundary(root: string, selected: Selected) {
  if (openingGeneration(root, selected.marker.version, selected.marker.id).kind !== "legacy") throw restoreOpeningBackup();
}

function rollbackUnavailable(detail: string): never {
  throw upgradeWindowError(detail);
}

function checkRollbackTarget(root: string, selected: Selected, previous: Selected["marker"], major: boolean) {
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

function previousTarget(root: string, selected: Selected, major: boolean) {
  if (!selected.current.previous) throw new Error("NO_PREVIOUS_RELEASE");
  return checkRollbackTarget(root, selected, releaseFor(root, selected.current.previous), major);
}

function switchBack(root: string, selected: Selected, previous: Selected["marker"], automatic: boolean) {
  if (automatic) recordFailure(root, selected.marker, "crash_loop");
  writeCurrent(root, { release: previous.id, previous: null, committed_at: new Date().toISOString() });
  discardOpeningStaging(root);
  const blockPath = file(root, "recovery-blocked.json");
  const block = readOptional<{ release?: string; reason?: string }>(blockPath);
  if (block?.reason === STATION_RECOVERY_BLOCK && block.release === selected.marker.id) fs.rmSync(blockPath, { force: true });
}

export async function coldRollback(root: string, allowMajor: boolean, downgrade?: { packageName: string; selector: string }) {
  return storeLock(root, async () => {
    if (pending(root)) throw new Error("HANDOFF_IN_PROGRESS");
    const unlock = await acquireRootLock(root, "host", 0);
    try {
      const selected = readCurrent(root);
      if (!selected) throw restoreOpeningBackup();
      if (diskSchema(root) !== selected.marker.runtime.state_schema) throw new Error("STATE_SCHEMA_UNSUPPORTED");
      assertRollbackBoundary(root, selected);
      const target = downgrade ? await coldDowngradeTarget(root, selected, downgrade, allowMajor) : previousTarget(root, selected, allowMajor);
      const updatePath = file(root, "update-state.json");
      const saved = readOptional<{ owner?: string; choice?: { id?: string } }>(updatePath);
      if (saved?.owner === target.id && saved.choice?.id === selected.marker.id) {
        writeAtomic(updatePath, { ...saved, state: "idle", target: null, choice: null, journey: null });
      }
      switchBack(root, selected, target, false);
      startReleaseDaemon(root, target, recordBoot(root, target.id));
      return target;
    } finally { await unlock(); }
  });
}

async function coldDowngradeTarget(root: string, selected: Selected, { packageName, selector }: { packageName: string; selector: string }, major: boolean) {
  const config = readOptional<{ update?: { catalog?: unknown; channel?: string; mode?: string } }>(path.join(root, "config.json"))?.update;
  const source = catalogSource(config?.catalog, root);
  let input: ({ tarball: string } | { version: string }) & { integrity?: string };
  if (path.isAbsolute(selector) && selector.endsWith(".tgz")) input = { tarball: selector };
  else if (source?.kind === "file") {
    const catalog = fileCatalog(source.path, packageName);
    const version = fileTarget(catalog, selector, config?.channel ?? "latest");
    const entry = catalog.releases.find(r => r.version === version && !r.deprecated && r.tarball);
    if (!entry?.tarball) throw new Error("NO_UPGRADE_PATH");
    input = { tarball: localTarball(source.path, entry.tarball), integrity: entry.integrity };
  } else {
    if (process.env.CI || (process.env.JAXON_UPDATE ?? config?.mode) === "off") throw new Error("UPDATE_CHECK_FAILED");
    const catalog = source?.kind === "https" ? await httpsCatalog(source.url, packageName) : undefined;
    const version = catalog ? fileTarget(catalog, selector, config?.channel ?? "latest") : await registryTarget(packageName, root, selector);
    const entry = (catalog ?? await npmCatalog(packageName, root, version)).releases.find(r => r.version === version && !r.deprecated);
    if (!entry) throw new Error("NO_UPGRADE_PATH");
    input = { version, integrity: entry.integrity };
  }
  assertRestartable(selected.marker.node);
  const target = await installArchive(root, packageName, input, {
    offline: source?.kind === "file", executable: selected.marker.node.exec_path,
    approve: (candidate) => {
      if (compareVersions(candidate.version, selected.marker.version) >= 0) throw new Error("DOWNGRADE_REFUSED");
      const tier = releaseTier(selected.marker, candidate);
      if (tier.tier !== "T1" && !(major && tier.tier === "T2")) throw new Error("reason" in tier ? tier.reason : "DOWNGRADE_REFUSED");
    },
  });
  return checkRollbackTarget(root, selected, target, major);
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
        writeCurrent(root, { ...selected.current, release: target.id, previous: null });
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
      if (!selected) throw restoreOpeningBackup();
      let marker = selected.marker;
      if (diskSchema(root) !== marker.runtime.state_schema) throw new Error("STATE_SCHEMA_UNSUPPORTED");
      const generation = openingGeneration(root, marker.version, marker.id);
      const blocked = readOptional<{ release?: string; reason?: string }>(file(root, "recovery-blocked.json"));
      if (generation.kind !== "selected" && blocked?.release === marker.id && blocked.reason !== STATION_RECOVERY_BLOCK) throw new Error("NODE_RUNTIME_INCOMPATIBLE: last handoff could not safely restart the previous daemon");
      if (rollback === "explicit" && generation.kind === "legacy") rollbackUnavailable("use the explicit cold rollback path");
      if (generation.kind !== "clean" && !generation.binding?.clean) assertUpgradeWindow(releaseFirstAttempt(root, selected.current));
      const boots = recentBoots(root).filter(b => b.release === marker.id);
      const last = boots.at(-1);
      if (last && (bootAlive(last) || Date.now() - last.spawned_at < 750)) return null;
      if (crashLoop(root, marker.id)) {
        if (generation.kind !== "legacy") throw restoreOpeningBackup();
        let previous;
        try { previous = previousTarget(root, selected, false); }
        catch (error) { return rollbackUnavailable((error as Error).message); }
        switchBack(root, selected, previous, true);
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
          const now = readCurrent(root)?.current;
          if (!now) throw restoreOpeningBackup();
          writeCurrent(root, { ...now, release: replacement.id, previous: now.opening_previous ? null : now.previous });
          marker = replacement;
        } catch (error) {
          writeAtomic(file(root, "cold-repair-failed.json"), { release: marker.id, caller: callerPin });
          throw new Error("NODE_RUNTIME_INCOMPATIBLE: cold repair failed", { cause: error });
        }
      }
      return startReleaseDaemon(root, marker, recordBoot(root, marker.id, readCurrent(root)?.current.handoff_id));
    } finally { await unlock(); }
  }, storeTimeout);
}
