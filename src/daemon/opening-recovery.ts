import { codeContext, acquireRootLock, diskSchema, readCurrent } from "../launcher.ts";
import { coldStart } from "../release/cold-start.ts";
import { isAlive, pending, sleep } from "../release/store.ts";

async function run() {
  const context = codeContext(import.meta.url);
  if (context.mode !== "release" || !context.marker) throw new Error("SERVICE_OPENING_INVALID");
  const { dataRoot: root, pkg, marker } = context;
  const lock = `opening-recovery:${marker.id}`;
  const pid = Number(process.argv[2]);
  const starttime = process.argv[3];
  const nonce = process.argv[4];
  if (!Number.isSafeInteger(pid) || pid <= 0 || !/^\d+$/.test(starttime ?? "")) throw new Error("SERVICE_OPENING_INVALID");
  const unlock = await acquireRootLock(root, lock, 0).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "LOCK_BUSY") return null;
    throw error;
  });
  try {
    process.stdout.write("1\n");
    if (!unlock) return;
    for (;;) {
      const selected = readCurrent(root);
      const handoff = pending(root);
      if (selected?.marker.id !== marker.id) {
        if (!nonce || handoff?.handoff_id !== nonce || handoff.to !== marker.id || !isAlive({ pid, starttime })) return;
      } else {
        if (diskSchema(root) !== marker.runtime.state_schema) throw new Error("STATE_SCHEMA_UNSUPPORTED");
        if (!handoff) {
          try { (await coldStart(root, pkg.name, "automatic", 0))?.unref(); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "LOCK_BUSY") throw error;
          }
        }
      }
      await sleep(1_000);
    }
  } finally { await unlock?.(); }
}

run().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
