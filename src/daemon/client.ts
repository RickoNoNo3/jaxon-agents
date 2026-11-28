import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import type * as net from "node:net";
import { platform } from "../platform/index.ts";
import { ipcHeader } from "../platform/ipc.ts";
import * as path from "node:path";
import { checkStateSchema, DATA_ROOT, PACKAGE, RELEASE, STATE } from "../root.ts";
import { pathExists } from "../launcher.ts";
import { coldStart } from "../release/cold-start.ts";
import { file } from "../release/store.ts";
import { settleOutstandingHandoff } from "../release/handoff.ts";
import { computeFingerprint } from "./fingerprint.ts";
import { daemonEntry, daemonLog, daemonSocketPath } from "./paths.ts";

export type DaemonHeader =
  | { type: "mcp" }
  | { type: "control"; identity: string };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function spawnDaemon() {
  checkStateSchema();
  platform.createPrivateDirectory(path.join(STATE, "logs"));
  const log = fs.openSync(daemonLog(), "a");
  try {
    const child = platform.spawnDetached(process.execPath, [daemonEntry()], {
      stdio: ["ignore", log, log],
      env: { ...platform.runtimeEnv?.(), ...Object.fromEntries(["PATH", "LANG", "LC_ALL", "LC_MESSAGES", "HOME", "XDG_RUNTIME_DIR"]
        .filter((name) => process.env[name] !== undefined)
        .map((name) => [name, process.env[name]])) },
    });
    child.on("error", () => {});
    child.unref();
    return child;
  } finally {
    fs.closeSync(log);
  }
}

function connect(header: DaemonHeader): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = platform.connectIpc(daemonSocketPath());
    const onError = (error: Error) => reject(error);
    socket.once("error", onError);
    socket.once("connect", async () => {
      const handshake = RELEASE ? { ...header, relay_protocol: RELEASE.runtime.protocol, release: RELEASE.id,
        offer: { package: process.env.JAXON_OFFER_PACKAGE, node: process.env.JAXON_OFFER_NODE } }
        : header.type === "mcp" ? { ...header, fingerprint: computeFingerprint() } : header;
      try { socket.write(JSON.stringify(await ipcHeader(socket, STATE, handshake)) + "\n"); }
      catch (error) { socket.destroy(); reject(error); return; }
      socket.off("error", onError);
      resolve(socket);
    });
  });
}

function nativeUpgradeInProgress() {
  try {
    const { pid, reexec_at } = JSON.parse(fs.readFileSync(path.join(STATE, "daemon.json"), "utf8"));
    if (!Number.isSafeInteger(pid) || pid <= 1 || typeof reexec_at !== "number" || Date.now() - reexec_at >= 5_000) return false;
    platform.signalProcess(pid, 0);
    return true;
  } catch { return false; }
}

export async function ensureDaemonConnection(header: DaemonHeader, timeout = platform.daemonStartupTimeoutMs ?? 15_000, initialCall = true,
  rollback: "automatic" | "explicit" = "automatic"): Promise<net.Socket> {
  let deadline = Date.now() + timeout;
  let starting = false;
  let retrySpawnAt = 0;
  let lastError: unknown;

  for (;;) {
    try {
      if (RELEASE && pathExists(file(DATA_ROOT, "pending.json"))) {
        await settleOutstandingHandoff(DATA_ROOT, initialCall);
        await sleep(250);
        deadline = Date.now() + timeout;
        continue;
      }
      return await connect(header);
    } catch (error: any) {
      lastError = error;
      // Recovery can hold the store lock while the retiring daemon closes IPC.
      if (!["ENOENT", "ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT", "LOCK_BUSY"].includes(error?.code)) throw error;
      if (Date.now() >= deadline) break;
      if (error?.code !== "LOCK_BUSY" && !starting && Date.now() >= retrySpawnAt && (RELEASE || (!nativeUpgradeInProgress() &&
          fs.existsSync(daemonEntry()) && computeFingerprint({ checkMtime: true })))) {
        starting = true;
        retrySpawnAt = Date.now() + 1_000;
        // Startup can cross the source dist/ exchange or an npm handoff.
        try {
          const child = RELEASE ? await (async () => { checkStateSchema(); return coldStart(DATA_ROOT, PACKAGE.name, rollback); })() : spawnDaemon();
          if (child) child.once("close", () => { starting = false; });
          else starting = false;
        } catch (error) {
          starting = false;
          if ((error as NodeJS.ErrnoException)?.code !== "LOCK_BUSY") throw error;
          lastError = error;
        }
        if (RELEASE) { starting = false; retrySpawnAt = Date.now() + 1_000; }
      }
      await sleep(Math.min(100, Math.max(0, deadline - Date.now())));
    }
  }

  throw new Error(`Could not connect to jaxon-agents daemon within ${timeout}ms`, { cause: lastError });
}

interface ControlReply {
  id: unknown;
  result?: unknown;
  error?: { code?: string; message?: string; [key: string]: unknown };
}

export async function callDaemon(identity: string, op: string, params: unknown,
  { explicitRollback = false }: { explicitRollback?: boolean } = {}): Promise<any> {
  const socket = await ensureDaemonConnection({ type: "control", identity }, undefined, true, explicitRollback ? "explicit" : "automatic");
  const id = randomUUID();

  return await new Promise((resolve, reject) => {
    let input = "";
    let settled = false;

    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("end", onEnd);
      socket.off("close", onClose);
    };
    const succeed = (value: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.end();
      resolve(value);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(error);
    };
    const onData = (chunk: string) => {
      input += chunk;
      const newline = input.indexOf("\n");
      if (newline < 0) return;
      const line = input.slice(0, newline).replace(/\r$/, "");
      try {
        const reply = JSON.parse(line) as ControlReply & { type?: string };
        if (reply.type === "handoff_pending") return fail(Object.assign(new Error("DAEMON_RESTARTED"), { code: "DAEMON_RESTARTED" }));
        if (reply.id !== id) return;
        if (reply.error) {
          const error = new Error(reply.error.message ?? reply.error.code ?? "Daemon operation failed") as Error & {
            code?: string;
            data?: unknown;
          };
          error.code = reply.error.code;
          error.data = reply.error;
          fail(error);
        } else {
          succeed(reply.result);
        }
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    };
    const onError = (error: Error) => fail(error);
    const onEnd = () => fail(new Error("Daemon closed the control connection before replying"));
    const onClose = () => fail(new Error("Daemon control connection closed before replying"));

    socket.setEncoding("utf8");
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("end", onEnd);
    socket.once("close", onClose);
    socket.write(JSON.stringify({ id, op, params }) + "\n", (error) => {
      if (error) fail(error);
    });
  });
}
