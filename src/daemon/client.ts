import { readOpening } from "../release/opening-state.ts";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import type * as net from "node:net";
import { platform } from "../platform/index.ts";
import { ipcHeader } from "../platform/ipc.ts";
import * as path from "node:path";
import { checkStateSchema, DATA_ROOT, PACKAGE, RELEASE, STATE } from "../root.ts";
import { acquireRootLock, checkPinnedNode, diskSchema, pathExists, readCurrent } from "../launcher.ts";
import { coldStart } from "../release/cold-start.ts";
import { STATION_RECOVERY_BLOCK, crashLoop, file, isAlive, pending, readOptional } from "../release/store.ts";
import { settleOutstandingHandoff, transitionDeadline } from "../release/handoff.ts";
import { computeFingerprint } from "./fingerprint.ts";
import { daemonEntry, daemonLog, daemonSocketPath } from "./paths.ts";

export type DaemonHeader =
  | { type: "mcp"; bridge_instance?: string; attachment_key?: string }
  | { type: "control"; identity: string };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function spawnDaemon() {
  checkStateSchema();
  platform.createPrivateDirectory(path.dirname(daemonLog()));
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

function connect(header: DaemonHeader, signal?: AbortSignal, includeOffer = true): Promise<net.Socket> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const socket = platform.connectIpc(daemonSocketPath());
    const cleanup = () => {
      socket.off("error", fail);
      socket.off("close", closed);
      signal?.removeEventListener("abort", abort);
    };
    const fail = (error: Error) => { cleanup(); socket.destroy(); reject(error); };
    const closed = () => fail(Object.assign(new Error("IPC_CLOSED"), { code: "ECONNRESET" }));
    const abort = () => fail(new Error("IPC_ABORTED", { cause: signal?.reason }));
    signal?.addEventListener("abort", abort, { once: true });
    socket.once("error", fail);
    socket.once("close", closed);
    socket.once("connect", async () => {
      try {
        const handshake = RELEASE ? { ...header, relay_protocol: RELEASE.runtime.protocol, release: RELEASE.id,
          ...(includeOffer ? { offer: { package: process.env.JAXON_OFFER_PACKAGE, node: process.env.JAXON_OFFER_NODE } } : {}) }
          : header.type === "mcp" ? { ...header, fingerprint: computeFingerprint() } : header;
        const payload = await ipcHeader(socket, STATE, handshake);
        signal?.throwIfAborted();
        if (socket.destroyed) return closed();
        socket.write(JSON.stringify(payload) + "\n");
        cleanup();
        resolve(socket);
      } catch (error) { fail(error as Error); }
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
  startup: "automatic" | "explicit" | "observe" = "automatic"): Promise<net.Socket> {
  let deadline = Date.now() + timeout;
  let starting = false;
  let retrySpawnAt = 0;
  let lastError: unknown;

  for (;;) {
    try {
      if (startup !== "observe" && RELEASE && pathExists(file(DATA_ROOT, "pending.json"))) {
        await settleOutstandingHandoff(DATA_ROOT, initialCall);
        await sleep(250);
        deadline = Date.now() + timeout;
        continue;
      }
      return await connect(header, undefined, startup !== "observe");
    } catch (error: any) {
      lastError = error;
      // Recovery can hold the store lock while the retiring daemon closes IPC.
      if (!["ENOENT", "ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT", "LOCK_BUSY"].includes(error?.code)) throw error;
      if (Date.now() >= deadline) break;
      if (startup !== "observe" && error?.code !== "LOCK_BUSY" && !starting && Date.now() >= retrySpawnAt && (RELEASE || (!nativeUpgradeInProgress() &&
          fs.existsSync(daemonEntry()) && computeFingerprint({ checkMtime: true })))) {
        starting = true;
        retrySpawnAt = Date.now() + 1_000;
        // Startup can cross the source dist/ exchange or an npm handoff.
        try {
          const child = RELEASE ? await (async () => { checkStateSchema(); return coldStart(DATA_ROOT, PACKAGE.name, startup); })() : spawnDaemon();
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

type McpProbe = {
  socket?: net.Socket;
  phase?: "handoff" | "rollback" | "maintenance" | "blocked";
  reason?: string;
  handoff_id?: string;
  release?: string;
  retry_after_ms?: number;
};
const transient = new Set(["ENOENT", "ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT", "LOCK_BUSY"]);
const hardGates = new Set(["HANDOFF_STUCK", "STATE_SCHEMA_UNSUPPORTED", "NODE_RUNTIME_INCOMPATIBLE", "CRASH_LOOP_NEEDS_ROLLBACK", "RUNTIME_STORE_CORRUPT"]);
function errorCode(error: unknown) {
  const e = error as NodeJS.ErrnoException | null;
  return e?.code ?? e?.message?.split(":", 1)[0] ?? "BACKEND_NOT_READY";
}

let recovery: { id: string; running: boolean; blocked: boolean } | undefined;
function observeRecovery(id: string, first: boolean) {
  if (recovery?.id === id && (recovery.running || recovery.blocked)) return;
  const own: NonNullable<typeof recovery> = { id, running: true, blocked: false };
  recovery = own;
  // Recovery has its own watchdog deadlines; it is not a connection probe.
  void (async () => {
    const unlock = await acquireRootLock(DATA_ROOT, "mcp-recovery", 0);
    try {
      if (pending(DATA_ROOT)?.handoff_id === id) await settleOutstandingHandoff(DATA_ROOT, first);
    } finally { await unlock(); }
  })().catch(error => { own.blocked = errorCode(error) === "HANDOFF_STUCK"; }).finally(() => { own.running = false; });
}

let activeStartup: Promise<void> | undefined;
let startupGate: { reason: string; stamp: string; retryAt: number } | undefined;
const disk = <T>(name: string) => readOptional<T>(file(DATA_ROOT, name));
const startupStamp = (release: string | undefined) => JSON.stringify({ release, schema: diskSchema(DATA_ROOT),
  blocked: disk("recovery-blocked.json"), repair: disk("cold-repair-failed.json") });

function startMcpDaemon(release?: string) {
  if (activeStartup) return;
  activeStartup = (async () => {
    checkStateSchema();
    if (RELEASE) { await coldStart(DATA_ROOT, PACKAGE.name, "automatic", 0); return; }
    if (nativeUpgradeInProgress() || !fs.existsSync(daemonEntry()) || !computeFingerprint({ checkMtime: true })) return;
    const reserve = await acquireRootLock(DATA_ROOT, "mcp-start", 0);
    try {
      const releaseHost = await acquireRootLock(DATA_ROOT, "host", 0);
      await releaseHost();
      const child = spawnDaemon();
      await new Promise<void>(resolve => child.once("close", () => resolve()));
    } finally { await reserve(); }
  })().catch(error => {
    const reason = errorCode(error);
    if (hardGates.has(reason)) {
      try { startupGate = { reason, stamp: startupStamp(release), retryAt: Date.now() + 2_000 }; } catch { /* reevaluate from disk next cycle */ }
    }
  }).finally(() => { activeStartup = undefined; });
}

export async function probeMcpDaemon(signal: AbortSignal,
  { first, bridgeInstance, attachmentKey }: { first: boolean; bridgeInstance: string; attachmentKey?: string }): Promise<McpProbe> {
  const selected = RELEASE ? readCurrent(DATA_ROOT) : null;
  const release = selected?.marker.id;
  if (RELEASE) {
    const p = pending(DATA_ROOT);
    if (p && selected?.current.handoff_id !== p.handoff_id) {
      const status = { handoff_id: p.handoff_id, release };
      const stuck = disk<{ handoff_id?: string }>("handoff-stuck.json");
      if (stuck?.handoff_id === p.handoff_id || (recovery?.id === p.handoff_id && recovery.blocked) || Date.now() >= transitionDeadline(p) + 90_000)
        return { ...status, phase: "blocked", reason: "HANDOFF_STUCK" };
      if (!isAlive(p.from_daemon) && Date.now() >= transitionDeadline(p) &&
          (!isAlive(p.watchdog) || Date.now() >= transitionDeadline(p) + 45_000)) observeRecovery(p.handoff_id, first);
      return { ...status, phase: p.tier === "T2" || p.rollback === "none" ? "maintenance" : p.state === "aborting" || selected?.current.previous === p.to ? "rollback" : "handoff",
        reason: p.state === "aborting" ? "HANDOFF_ABORTING" : "HANDOFF_PENDING", retry_after_ms: 500 };
    }
  }

  try {
    const socket = await connect({ type: "mcp", bridge_instance: bridgeInstance, attachment_key: attachmentKey }, signal);
    try {
      const info = RELEASE ? readOptional<{ release?: string }>(path.join(STATE, "daemon.json")) : null;
      return { socket, release: info?.release };
    } catch (error) { socket.destroy(); throw error; }
  } catch (error) {
    if (signal.aborted || !transient.has(errorCode(error))) throw error;
    const blocked = RELEASE && disk<{ release?: string; reason?: string; handoff_id?: string }>("recovery-blocked.json");
    if (blocked && blocked.release === release && blocked.reason !== STATION_RECOVERY_BLOCK && !readOpening(DATA_ROOT)) return { phase: "blocked", reason: "NODE_RUNTIME_INCOMPATIBLE", handoff_id: blocked.handoff_id, release };
    if (startupGate?.stamp === startupStamp(release)) {
      if (startupGate.reason === "CRASH_LOOP_NEEDS_ROLLBACK" && release && (!crashLoop(DATA_ROOT, release) || Date.now() >= startupGate.retryAt)) startupGate = undefined;
      else if (startupGate.reason === "NODE_RUNTIME_INCOMPATIBLE" && selected) {
        try { checkPinnedNode(selected.marker.node); startupGate = undefined; } catch { /* pin is unchanged */ }
      }
      if (startupGate) return { phase: "blocked", reason: startupGate.reason, release };
    }
    startupGate = undefined;
    startMcpDaemon(release);
    return { release, reason: errorCode(error) };
  }
}

interface ControlReply {
  id: unknown;
  result?: unknown;
  error?: { code?: string; message?: string; [key: string]: unknown };
}

export async function callDaemon(identity: string, op: string, params: unknown,
  { explicitRollback = false, observe = false }: { explicitRollback?: boolean; observe?: boolean } = {}): Promise<any> {
  const socket = await ensureDaemonConnection({ type: "control", identity }, undefined, true,
    observe ? "observe" : explicitRollback ? "explicit" : "automatic");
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
