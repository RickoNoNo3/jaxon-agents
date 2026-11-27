import { acquireRootLock, checkPinnedNode, installSelf, nodeStat, readCurrent, writeCurrent } from "../launcher.ts";
import { assertRestartable, releaseTier } from "./meta.ts";
import { startReleaseDaemon } from "./handoff.ts";
import { failures, file, pending, readOptional, recentBoots, recordBoot, recordFailure, releaseFor, releasePath, storeLock, writeAtomic } from "./store.ts";

/** Initial spawn reservations are serialized under store and a nonblocking host probe. */
export async function coldStart(root: string, packageName: string) {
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
      const blocked = readOptional<{ release?: string; reason?: string }>(file(root, "recovery-blocked.json"));
      if (blocked?.release === marker.id) throw new Error("NODE_RUNTIME_INCOMPATIBLE: last handoff could not safely restart the previous daemon");
      const boots = recentBoots(root).filter(b => b.release === marker.id);
      const last = boots.at(-1);
      if (last && !last.healthy && Date.now() - last.started_at < 750) return null;
      if (Date.now() - Date.parse(selected.current.committed_at) < 24 * 60 * 60_000 && boots.length >= 3 && boots.slice(-3).every(b => !b.healthy)) {
        const previous = selected.current.previous ? releaseFor(root, selected.current.previous) : null;
        if (!previous || releaseTier(marker, previous).tier !== "T1") throw new Error("CRASH_LOOP_NEEDS_ROLLBACK");
        try { assertRestartable(previous.node); }
        catch { throw new Error("CRASH_LOOP_NEEDS_ROLLBACK: previous pinned Node is not available"); }
        recordFailure(root, marker, "crash_loop");
        writeCurrent(root, { release: previous.id, previous: null, committed_at: new Date().toISOString() });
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
          writeCurrent(root, { release: replacement.id, previous: marker.id, committed_at: new Date().toISOString() });
          marker = replacement;
        } catch (error) {
          writeAtomic(file(root, "cold-repair-failed.json"), { release: marker.id, caller: callerPin });
          throw new Error("NODE_RUNTIME_INCOMPATIBLE: cold repair failed", { cause: error });
        }
      }
      return startReleaseDaemon(root, marker, recordBoot(root, marker.id));
    } finally { await unlock(); }
  });
}
