import { execFile } from "node:child_process";
import { platform } from "../platform/index.ts";
import { ipcHeader } from "../platform/ipc.ts";
import { trackCandidate } from "../platform/children.ts";
import * as path from "node:path";
import { promisify } from "node:util";
import { CODE_ROOT, DATA_ROOT, STATE } from "../root.ts";
import { checkPinnedNode } from "../launcher.ts";
import { file, pending, storeLock, writeAtomic, type Pending } from "../release/store.ts";

export function candidateTimeout(expected: Pending) {
  return setTimeout(() => {
    void storeLock(DATA_ROOT, () => {
      const p = pending(DATA_ROOT);
      if (p?.handoff_id === expected.handoff_id && p.state === "open") {
        p.state = "aborting";
        writeAtomic(file(DATA_ROOT, "pending.json"), p);
        return true;
      }
      return p?.handoff_id === expected.handoff_id;
    }, 2_000).then(abort => { if (abort) process.exit(75); }, error => { console.error(error); process.exit(75); });
  }, Math.max(0, (expected.deadline! - Date.now()) - Math.min(5_000, (expected.deadline! - expected.started_at) / 4)));
}

export async function checkReleaseRuntime(node: Pending["node"], nonce?: string) {
  checkPinnedNode(node);
  const probe = promisify(execFile)(node.exec_path, [path.join(CODE_ROOT, "dist/index.js"), "--self-test"], {
    cwd: CODE_ROOT, timeout: platform.runtimePreflightTimeoutMs ?? (nonce ? 25_000 : 10_000), env: { ...platform.runtimeEnv?.(), PATH: `${path.dirname(node.exec_path)}${path.delimiter}${platform.systemPath}`,
      HOME: CODE_ROOT, JAXON_DAEMON_PREFLIGHT: "1", ...(nonce ? { JAXON_HANDOFF_ID: nonce,
        ...platform.handoffPreflightEnv?.() } : {}) },
  });
  trackCandidate(STATE, probe.child, nonce);
  await probe;
}

export async function checkCandidate(socketPath: string, expected: Pending) {
  await checkReleaseRuntime(expected.node, expected.handoff_id);
  await new Promise<void>((resolve, reject) => {
    const socket = platform.connectIpc(socketPath);
    const timer = setTimeout(() => socket.destroy(new Error("handoff probe timed out")), 3_000);
    let answer = "";
    socket.on("error", reject);
    socket.once("connect", async () => {
      try {
        const header = await ipcHeader(socket, STATE, { type: "control", identity: "agent" });
        socket.setEncoding("utf8").on("data", chunk => {
          answer += chunk;
          if (answer.length > 4096) socket.destroy(new Error("unexpected handoff probe reply"));
        });
        socket.write(JSON.stringify(header) + "\n");
      } catch (error) { reject(error); socket.destroy(); }
    });
    socket.once("end", () => {
      try {
        if (JSON.parse(answer).type !== "handoff_pending") throw new Error("unexpected handoff probe reply");
        resolve();
      } catch (error) { reject(error); }
    });
    socket.once("close", () => { clearTimeout(timer); reject(new Error("handoff probe disconnected")); });
  });
}
