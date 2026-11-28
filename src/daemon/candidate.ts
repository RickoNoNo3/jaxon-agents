import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { platform } from "../platform/index.ts";
import { ipcHeader } from "../platform/ipc.ts";
import { trackCandidate } from "../platform/children.ts";
import * as path from "node:path";
import { promisify } from "node:util";
import { CODE_ROOT, DATA_ROOT, STATE } from "../root.ts";
import { checkPinnedNode, missing } from "../launcher.ts";
import { file, pending, storeLock, writeAtomic, type Pending } from "../release/store.ts";

/** Read-only structural startup checks. Never construct a live OperationsCore before commit. */
export function readStateForHandoff() {
  function directories(parent: string) {
    try { return fs.readdirSync(parent, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(parent, e.name)); }
    catch (error) { if (missing(error)) return []; throw error; }
  }
  function json(name: string, required: boolean) {
    try {
      if (!fs.lstatSync(name).isFile()) throw new Error("not a regular file");
      const parsed: unknown = JSON.parse(fs.readFileSync(name, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    } catch (error) {
      if (missing(error) && !required) return;
      throw new Error(`HANDOFF_STATE_UNREADABLE: ${path.relative(DATA_ROOT, name)}`);
    }
  }
  for (const dir of directories(path.join(STATE, "sessions"))) json(path.join(dir, "meta.json"), false);
  for (const dir of directories(path.join(STATE, "connections"))) json(path.join(dir, "meta.json"), false);
  for (const dir of directories(path.join(DATA_ROOT, "agents"))) {
    let current: string;
    try { current = fs.readFileSync(path.join(dir, "CURRENT"), "utf8").trim(); }
    catch (error) { if (missing(error)) continue; throw error; }
    if (!/^rev_\d{4,}$/.test(current)) throw new Error("HANDOFF_STATE_UNREADABLE: invalid agent revision");
    const rev = path.join(dir, "revisions", current);
    json(path.join(rev, "settings.json"), false);
    json(path.join(rev, "harness.json"), false);
  }
  for (const dir of directories(path.join(DATA_ROOT, "stations"))) {
    let current: string;
    try { current = fs.readFileSync(path.join(dir, "CURRENT"), "utf8").trim(); }
    catch (error) { if (missing(error)) continue; throw error; }
    if (!/^rev_\d{4,}$/.test(current)) throw new Error("HANDOFF_STATE_UNREADABLE: invalid Station revision");
    json(path.join(dir, "revisions", current, "station.json"), true);
  }
}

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
