import { readReleaseState } from "../release/state-preflight.ts";
import { openHotfixState } from "../release/hotfix-opening.ts";
import { readOpening, writeOpeningBinding, type OpeningBinding } from "../release/opening-state.ts";
import { openingGeneration, prepareOpening, sourceFirstAttempt } from "../release/opening-generation.ts";
import * as fs from "node:fs";
import type * as net from "node:net";
import { platform } from "../platform/index.ts";
import { ipcProof } from "../platform/ipc.ts";
import { forgetSelfOnExit, registeredChildren } from "../platform/children.ts";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  acquireLock,
  ensureJaXonPreset,
  migrateLegacyCredentials,
} from "../agents/directory-store.ts";
import { OperationsCore } from "../ops/core.ts";
import { nativeModelCatalog } from "../native-cli/model-catalog.ts";
import { errorData, fail, OpError } from "../ops/errors.ts";
import { createMcpServer } from "../api/mcp-tools.ts";
import { jaxonControl } from "./jaxon-control.ts";
import { publicPromiseContract } from "../api/mcp-discovery.ts";
import { promiseGlobalPrompt, promiseStationPrompt } from "../api/promise-copy.ts";
import { promiseSnapshot } from "../ops/promise.ts";
import { WebConsole } from "../console/server.ts";
import { computeFingerprint } from "./fingerprint.ts";
import { daemonEntry, daemonLog, daemonSocketPath } from "./paths.ts";
import type { MemberCredentials } from "../stations/activity.ts";
import { APP_VERSION, checkStateSchema, CODE_ROOT, DATA_ROOT, ensureStateSchema, PACKAGE, RELEASE, STATE } from "../root.ts";
import { readCurrent } from "../launcher.ts";
import { runtimeNode, setNodeDriftHandler } from "../environment/runtime-binaries.ts";
import { candidateHandoff, commitHandoff } from "../release/handoff.ts";
import { STATION_RECOVERY_BLOCK, UPGRADE_WINDOW_MS, assertUpgradeWindow, collect, file as releaseFile, markBoot, pending, processIdentity, readBoots, readOptional, releaseFirstAttempt, stableDelay, storeLock, upgradeWindowError, writeAtomic } from "../release/store.ts";
import { UpdateService } from "../release/update.ts";
import { candidateTimeout, checkCandidate, checkReleaseRuntime } from "./candidate.ts";

interface ConnectionHeader extends MemberCredentials {
  type?: string;
  fingerprint?: string;
  identity?: string;
  relay_protocol?: number;
  bridge_instance?: string;
  attachment_key?: string;
  ipc_token?: string;
  jaxon_token?: string;
  nonce?: string;
  offer?: { node?: string };
}

function readHeader(socket: net.Socket): Promise<ConnectionHeader> {
  return new Promise((resolve, reject) => {
    let input = Buffer.alloc(0);

    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("end", onEnd);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onEnd = () => {
      cleanup();
      reject(new Error("Connection ended before its header"));
    };
    const onData = (chunk: Buffer) => {
      input = Buffer.concat([input, chunk]);
      const newline = input.indexOf(0x0a);
      if (newline < 0) {
        if (input.length > 64 * 1024) {
          socket.pause();
          cleanup();
          reject(new Error("Daemon connection header is too large"));
        }
        return;
      }

      const line = input.subarray(0, newline).toString("utf8").replace(/\r$/, "");
      const remainder = input.subarray(newline + 1);
      socket.pause();
      cleanup();
      if (remainder.length > 0) socket.unshift(remainder);
      try {
        resolve(JSON.parse(line) as ConnectionHeader);
      } catch (error) {
        reject(error);
      }
    };

    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("end", onEnd);
  });
}

async function listenConsole(web: WebConsole): Promise<number> {
  let preferred = 7391;
  if (RELEASE) {
    try {
      const port: unknown = JSON.parse(fs.readFileSync(path.join(STATE, "daemon.json"), "utf8")).port;
      if (typeof port === "number" && Number.isInteger(port) && port >= 7391 && port <= 65535) preferred = port;
    } catch { /* no previous console port */ }
  }
  for (let port = preferred; port <= 65535; port++) {
    try {
      return await web.listen(port);
    } catch (error: any) {
      if (error?.code !== "EADDRINUSE") throw error;
    }
  }
  throw new Error("No TCP port is available for the web console");
}

function writeDaemonInfo(info: unknown) {
  const file = path.join(STATE, "daemon.json");
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(info, null, 2) + "\n");
  fs.renameSync(temporary, file);
}

async function armOpeningRecovery(handoff?: string) {
  if (!RELEASE) return;
  const identity = processIdentity(process.pid);
  if (!identity) throw new Error("SERVICE_OPENING_RECOVERY_UNAVAILABLE");
  const log = handoff
    ? fs.openSync(releaseFile(DATA_ROOT, `logs/handoff-${handoff}.log`), fs.constants.O_WRONLY | fs.constants.O_APPEND)
    : fs.openSync(daemonLog(), "a", platform.privateFileMode);
  try {
    const env = { ...process.env };
    for (const key of ["JAXON_HANDOFF_ID", "JAXON_BOOT_ID", "NODE_OPTIONS", "NODE_PATH"]) delete env[key];
    const child = platform.spawnDetached(process.execPath,
      [path.join(CODE_ROOT, "dist/daemon/opening-recovery.js"), String(identity.pid), identity.starttime, handoff ?? ""],
      { stdio: ["ignore", "pipe", log], env });
    child.unref();
    await new Promise<void>((resolve, reject) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        child.stdout?.destroy();
        if (ok) resolve();
        else reject(new Error("SERVICE_OPENING_RECOVERY_UNAVAILABLE"));
      };
      const timer = setTimeout(() => finish(false), 5_000);
      child.stdout?.once("data", bytes => finish(bytes.toString() === "1\n"));
      child.once("error", () => finish(false));
      child.once("exit", () => finish(false));
    });
  } finally { fs.closeSync(log); }
}

export async function main() {
  const nonce = RELEASE ? process.env.JAXON_HANDOFF_ID : undefined;
  const releaseHost = await acquireLock("host", nonce || process.env.JAXON_BOOT_ID || process.env.JAXON_AGENTS_REEXEC === "1" ? 15_000 : 0);
  let candidateTimer: NodeJS.Timeout | undefined;
  let deadlineTimer: NodeJS.Timeout | undefined;
  let stableTimer: NodeJS.Timeout | undefined;
  let firstAttempt: number | null = null;
  let binding!: OpeningBinding;
  const stopForDeadline = () => {
    console.error(upgradeWindowError("STABILITY_WINDOW_EXPIRED").message);
    process.exit(1);
  };
  const checkDeadline = () => assertUpgradeWindow(firstAttempt);
  const armDeadline = () => {
    checkDeadline();
    if (firstAttempt !== null) deadlineTimer = setTimeout(stopForDeadline,
      Math.max(1, firstAttempt + UPGRADE_WINDOW_MS - Date.now())).unref();
  };
  const connections = new Set<net.Socket>();
  let socketServer: net.Server | null = null;
  let consoleServer: WebConsole | null = null;

  try {
    checkStateSchema();
    const handoff = RELEASE && nonce ? await candidateHandoff(DATA_ROOT, RELEASE, nonce) : null;
    if (handoff) {
      forgetSelfOnExit(STATE, registeredChildren(STATE).find(child => child.kind === "candidate" &&
        child.handoff_id === nonce && child.pid === process.pid && child.starttime === handoff.candidate?.starttime));
      candidateTimer = candidateTimeout(handoff);
      const attempted = readBoots(DATA_ROOT).find(b => b.id === process.env.JAXON_BOOT_ID && b.release === RELEASE?.id);
      if (!attempted || !Number.isSafeInteger(attempted.spawned_at) || attempted.spawned_at <= 0 || attempted.spawned_at > Date.now())
        throw upgradeWindowError("FIRST_ATTEMPT_UNAVAILABLE");
      firstAttempt = attempted.spawned_at;
      armDeadline();
      readReleaseState(DATA_ROOT, false);
    } else if (RELEASE) {
      const running = RELEASE;
      await storeLock(DATA_ROOT, () => {
        if (readCurrent(DATA_ROOT)?.marker.id !== running.id || pending(DATA_ROOT))
          fail("RUNTIME_STORE_CORRUPT", "refusing to start a daemon outside the committed release");
      });
    }
    if (RELEASE) {
      runtimeNode();
      if (!handoff) { readReleaseState(DATA_ROOT, false); await checkReleaseRuntime(RELEASE.node); }
    }
    const fingerprint = computeFingerprint({ checkMtime: true });
    if (!fingerprint) throw new Error("No complete build is available; run npm run build.");
    const entry = daemonEntry();
    const initialize = async () => {
      const generation = openingGeneration(DATA_ROOT, APP_VERSION, RELEASE?.id);
      if (RELEASE && !generation.binding?.clean && generation.kind !== "clean") {
        const current = readCurrent(DATA_ROOT)?.current;
        if (!current) throw upgradeWindowError("FIRST_ATTEMPT_UNAVAILABLE");
        firstAttempt = releaseFirstAttempt(DATA_ROOT, current, process.env.JAXON_BOOT_ID);
        clearTimeout(deadlineTimer);
        armDeadline();
      }
      binding = generation.kind === "selected" ? generation.binding : prepareOpening(DATA_ROOT, generation, APP_VERSION, RELEASE?.id);
      if (!RELEASE) {
        firstAttempt = sourceFirstAttempt(binding);
        armDeadline();
      }
      const recoveryBlock = releaseFile(DATA_ROOT, "recovery-blocked.json");
      try {
        if (!handoff) await armOpeningRecovery();
        await openHotfixState(DATA_ROOT, APP_VERSION, binding, checkDeadline, RELEASE?.id);
      }
      catch (error) {
        const running = RELEASE;
        if (running && !readOpening(DATA_ROOT)) await storeLock(DATA_ROOT, () => {
          if (readCurrent(DATA_ROOT)?.marker.id !== running.id) return;
          // An already-running older relay can still execute its own coldStart
          // after our commit. It knows the existing hard gate, not this reason.
          writeAtomic(recoveryBlock, { release: running.id, reason: STATION_RECOVERY_BLOCK });
        });
        throw error;
      }
      if (RELEASE) await storeLock(DATA_ROOT, () => {
        const blocked = readOptional<{ release?: string; reason?: string }>(recoveryBlock);
        if (blocked?.reason === STATION_RECOVERY_BLOCK && blocked.release === RELEASE?.id)
          fs.rmSync(recoveryBlock, { force: true });
      });
      platform.createPrivateDirectory(path.join(STATE, "logs"));
      ensureStateSchema();
      if (!RELEASE) await migrateLegacyCredentials();
      await ensureJaXonPreset();
      const core = new OperationsCore();
      await core.recoverPublishedSourceApplications();
      return core;
    };

    const version = APP_VERSION;
    const mode = RELEASE ? "npm" : "source";
    let ops: OperationsCore;
    let authorizationSurface: ReturnType<OperationsCore["promiseSurface"]>;
    const initializeOperations = async () => {
      ops = await initialize();
      authorizationSurface = ops.promiseSurface({
        canReadStation: () => true,
        snapshot: ({ principal }, scope) => {
          if (scope === "global") return promiseSnapshot(promiseGlobalPrompt, principal);
          try {
            const version = ops.stations.version(ops.stations.resolve(scope));
            return promiseSnapshot(promiseGlobalPrompt, principal, version, promiseStationPrompt);
          } catch (error) {
            if (error instanceof OpError && error.code === "STATION_NOT_FOUND") return undefined;
            throw error;
          }
        },
      }, path.join(STATE, "promise-digests.json"));
    };
    if (!handoff) await initializeOperations();
    const web = consoleServer = new WebConsole();
    const activeMcp = new Set<ReturnType<typeof createMcpServer>>();
    let updater: UpdateService | undefined;
    const socketPath = daemonSocketPath();
    let startupComplete = false;
    let restarting = false;
    let restartTimer: NodeJS.Timeout | null = null;
    let restartCheckScheduled = false;
    const startedAt = Date.now();
    // Identifies this running daemon process in `jaxon://console` (changes on restart).
    const daemonInstance = randomUUID();

    const checkDiskFingerprint = (checkMtime: boolean) => {
      const current = computeFingerprint({ checkMtime });
      return Boolean(current && current !== fingerprint);
    };

    const spawnReplacement = () => {
      const log = fs.openSync(daemonLog(), "a");
      try {
        const child = platform.spawnDetached(process.execPath, [entry], {
          stdio: ["ignore", log, log],
          env: { ...process.env, JAXON_AGENTS_REEXEC: "1" },
        });
        child.on("error", () => {});
        child.unref();
      } finally {
        fs.closeSync(log);
      }
    };

    const execWhenQuiet = async () => {
      if (RELEASE || !startupComplete || restarting) return;
      if (!checkDiskFingerprint(true) || !ops.admission.close()) return;
      restarting = true;
      try {
        await ops.supervisor.hibernateIdle();
        if (!checkDiskFingerprint(true) || !fs.existsSync(entry)) {
          ops.admission.reopen();
          restarting = false;
          return;
        }

        // Tell reconnecting relays to let this PID finish exec instead of racing the
        // replacement for the host lock. A crash still releases the lock as usual.
        writeDaemonInfo({ mode, pid: process.pid, version, fingerprint, port: Number(new URL(web.url).port),
          started_at: startedAt, reexec_at: Date.now() });
        // Native exec retains the PID and log descriptors. Sockets and the host lock
        // are close-on-exec; the relay then reconnects and replays initialize.
        try { platform.reexecSelf(entry, { ...process.env, JAXON_AGENTS_REEXEC: "1" }); }
        catch (error) { console.warn("Native daemon exec failed; spawning a replacement:", error); }
        if (restartTimer) clearInterval(restartTimer);
        socketServer?.close();
        for (const server of activeMcp) void server.close().catch(() => {});
        for (const socket of connections) socket.destroy();
        spawnReplacement();
        releaseHost();
        process.exit(0);
      } catch (error) {
        ops.admission.reopen();
        restarting = false;
        console.error("Unable to restart outdated daemon:", error);
      }
    };

    const scheduleRestartCheck = () => {
      if (restartCheckScheduled) return;
      restartCheckScheduled = true;
      setImmediate(() => {
        restartCheckScheduled = false;
        void execWhenQuiet();
      });
    };

    const handleControl = (socket: net.Socket, header: ConnectionHeader) => {
      if (header.identity !== "jaxon" && header.identity !== "member" && header.identity !== "agent") { socket.destroy(); return; }
      if (!RELEASE && header.fingerprint && header.fingerprint !== fingerprint && checkDiskFingerprint(false)) scheduleRestartCheck();
      let input = "";

      const execute = async (line: string) => {
        let id: unknown = null;
        try {
          let request: { id: unknown; op: string; params?: unknown };
          try { request = JSON.parse(line); }
          catch { return fail("INVALID_ARGUMENT"); }
          if (!request || typeof request.op !== "string") return fail("INVALID_ARGUMENT");
          id = request.id;
          // `agent` is the CLI's service-status probe, not an MCP master.
          if (header.identity === "agent" && request.op !== "service_status" && (request.op !== "upgrade" || !updater)) fail("CONTROL_OP_FORBIDDEN", request.op);
          let params = request.params;
          let guide = false;
          // The human CLI guide needs one bit, not the connection list or a new public tool.
          if (header.identity === "agent" && request.op === "service_status" && params && typeof params === "object" &&
              "include_connections_configured" in params && params.include_connections_configured === true) {
            const { include_connections_configured, ...statusParams } = params;
            guide = include_connections_configured;
            params = statusParams;
          }
          const result = header.identity === "agent" && request.op === "upgrade" ? await updater!.command(request.params, header.offer?.node)
            : header.identity === "member" ? await ops.executeMember(header, request.op, request.params ?? {})
            : header.identity === "jaxon" ? await jaxonControl(ops, authorizationSurface, header, request.op, request.params)
            : await ops.execute("agent", request.op, params ?? {}, "master");
          const payload = guide ? { ...result, connections_configured: ops.connections.list().length > 0 } : result;
          if (!socket.destroyed) socket.write(JSON.stringify({ id, result: payload }) + "\n");
          if (header.identity === "agent" && request.op !== "upgrade") updater?.offer(header.offer);
        } catch (error) {
          if (!socket.destroyed) socket.write(JSON.stringify({ id, error: errorData(error) }) + "\n");
        }
      };

      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        input += chunk;
        for (;;) {
          const newline = input.indexOf("\n");
          if (newline < 0) break;
          const line = input.slice(0, newline).replace(/\r$/, "");
          input = input.slice(newline + 1);
          if (line.length > 0) void execute(line);
        }
      });
      socket.resume();
    };

    const handleMcp = async (socket: net.Socket, header: ConnectionHeader) => {
      const contract = publicPromiseContract();
      const authorization = contract ? { ...contract, surface: authorizationSurface } : undefined;
      // An older relay or Pi extension may still report the previous fingerprint.
      // Only a complete on-disk release can confirm an upgrade.
      if (!RELEASE && checkDiskFingerprint(header.fingerprint === fingerprint)) scheduleRestartCheck();

      const connection = new AbortController();
      const caller = typeof header.bridge_instance === "string" && /^[0-9a-f-]{36}$/.test(header.bridge_instance) ? header.bridge_instance : undefined;
      const attachmentPrincipal = typeof header.attachment_key === "string" && /^[a-f0-9]{64}$/.test(header.attachment_key)
        ? createHash("sha256").update(header.attachment_key).digest("hex") : undefined;
      const sendGate = (phase: typeof ops.admission.phase) => {
        if (!socket.destroyed && socket.writable) socket.write(JSON.stringify({ jsonrpc: "2.0",
          method: "notifications/jaxon/daemon_admission", params: { phase, ...(phase === "maintenance" ? { retry_after_ms: 500 } : {}) },
        }) + "\n");
      };
      let stopObserving: (() => void) | undefined;
      const server = createMcpServer(ops, connection.signal, updater ? () => updater?.availableUpdate() : undefined,
        caller ? { caller, attachmentPrincipal, release: RELEASE?.id, onInitialized: () => {
          stopObserving?.();
          stopObserving = ops.admission.observeGate(sendGate);
          if (ops.admission.closed) sendGate(ops.admission.phase);
        } } : undefined, authorization);
      activeMcp.add(server);
      socket.once("close", () => {
        stopObserving?.();
        connection.abort();
        activeMcp.delete(server);
        void server.close().catch(() => {});
        scheduleRestartCheck();
      });
      try {
        await server.connect(new StdioServerTransport(socket, socket));
        socket.resume();
      } catch (error) {
        activeMcp.delete(server);
        throw error;
      }
    };

    const ipcToken = platform.issueIpcToken?.(STATE);
    socketServer = platform.createIpcServer((socket) => {
      connections.add(socket);
      socket.once("close", () => connections.delete(socket));
      socket.on("error", () => {});
      if (ipcToken !== undefined) socket.setTimeout(5_000, () => socket.destroy());
      void readHeader(socket).then(async (header) => {
        if (ipcToken !== undefined && header?.type === "ipc_challenge") {
          const proof = ipcProof(ipcToken, header.nonce);
          if (!proof) { socket.destroy(); return; }
          socket.write(JSON.stringify({ proof }) + "\n");
          const response = readHeader(socket);
          socket.resume();
          header = await response;
        }
        if (ipcToken !== undefined && !platform.verifyIpcToken?.(ipcToken, header?.ipc_token)) { socket.destroy(); return; }
        if (ipcToken !== undefined) socket.setTimeout(0);
        if (RELEASE && !startupComplete) {
          socket.end(JSON.stringify({ type: "handoff_pending", handoff_id: handoff?.handoff_id,
            phase: handoff ? (handoff.tier === "T2" || handoff.rollback === "none" ? "maintenance" : "handoff") : "connecting", retry_after_ms: 500 }) + "\n");
          return;
        }
        if (RELEASE && header.type === "mcp" && header.relay_protocol !== RELEASE.runtime.protocol) {
          socket.end(JSON.stringify({ type: "relay_error", code: "RELAY_PROTOCOL_INCOMPATIBLE", message: "Restart the MCP client using the current JaXon launcher." }) + "\n");
          return;
        }
        if (header.type === "mcp") {
          updater?.offer(header.offer);
          await handleMcp(socket, header);
        }
        else if (header.type === "control") handleControl(socket, header);
        else if (header.type === "pi_history_handoff") socket.end(ops.supervisor.acceptPiHistoryHandoff(header.nonce) ? "1\n" : "0\n");
        else socket.destroy();
      }).catch(() => socket.destroy());
    });

    platform.prepareIpc(socketPath, !handoff || path.dirname(socketPath) !== STATE);
    if (!RELEASE || handoff) await platform.listenIpc(socketServer, socketPath);

    const port = await listenConsole(web);
    if (handoff) {
      await checkCandidate(socketPath, handoff);
      await armOpeningRecovery(handoff.handoff_id);
      await commitHandoff(DATA_ROOT, handoff);
      clearTimeout(candidateTimer);
      await initializeOperations();
    }
    if (RELEASE) {
      updater = new UpdateService(DATA_ROOT, RELEASE, PACKAGE.name, ops!, () => {
        updater?.stopTimers();
        socketServer?.close();
        web.close();
        for (const socket of connections) socket.destroy();
        process.exit(0);
      });
      setNodeDriftHandler(() => updater?.nodeChanged());
    }
    ops!.connections.consoleUrl = web.url;
    ops!.serviceInfo = () => ({
      version,
      fingerprint,
      mode,
      console_url: web.url,
      port,
      bind: "127.0.0.1",
      daemon_instance: daemonInstance,
      sessions: ops.supervisor.sessionCounts(),
      ...(updater ? { outdated: updater.outdated, runtime: updater.status() } : {}),
    });
    checkDeadline();
    if (RELEASE && !handoff) await platform.listenIpc(socketServer, socketPath);

    writeDaemonInfo({
      mode,
      ...(RELEASE ? { release: RELEASE.id, runtime: RELEASE.runtime, node: RELEASE.node } : {}),
      pid: process.pid,
      version,
      fingerprint,
      port,
      daemon_instance: daemonInstance,
      started_at: startedAt,
    });
    checkDeadline();
    web.ops = ops!;
    startupComplete = true;
    if (RELEASE) {
      const running = RELEASE;
      await storeLock(DATA_ROOT, () => {
        const selected = readCurrent(DATA_ROOT);
        checkDeadline();
        if (!markBoot(DATA_ROOT, process.env.JAXON_BOOT_ID, running.id, "healthy") ||
            (binding.clean && !markBoot(DATA_ROOT, process.env.JAXON_BOOT_ID, running.id, "stable")))
          throw upgradeWindowError("BOOT_RECORD_UNAVAILABLE");
        collect(DATA_ROOT, [running.id, selected?.current.previous, updater?.staged].filter((id): id is string => typeof id === "string"));
      });
      if (!binding.clean) stableTimer = setTimeout(() => {
        void storeLock(DATA_ROOT, () => {
          checkDeadline();
          if (pending(DATA_ROOT)?.from === running.id) return;
          if (!markBoot(DATA_ROOT, process.env.JAXON_BOOT_ID, running.id, "stable")) throw upgradeWindowError("BOOT_RECORD_UNAVAILABLE");
          clearTimeout(deadlineTimer);
        }, 120_000).catch(error => {
          console.error(error);
          process.exit(1);
        });
      }, stableDelay()).unref();
      ops!.admission.onChange = () => updater?.schedule();
      updater?.start();
    }
    nativeModelCatalog.start();
    ops!.activityGraph.startBackground();
    if (!RELEASE) {
      const markSourceStable = () => {
        checkDeadline();
        binding = { ...binding, stabilized_at: Date.now() };
        writeOpeningBinding(DATA_ROOT, binding);
        clearTimeout(deadlineTimer);
      };
      if (binding.clean && binding.stabilized_at === undefined) markSourceStable();
      else if (firstAttempt !== null) stableTimer = setTimeout(() => {
        try { markSourceStable(); }
        catch (error) { console.error(error); process.exit(1); }
      }, stableDelay()).unref();
      ops!.admission.onChange = scheduleRestartCheck;
      restartTimer = setInterval(scheduleRestartCheck, 30_000);
      restartTimer.unref();
      scheduleRestartCheck();
    }
  } catch (error) {
    clearTimeout(candidateTimer);
    clearTimeout(deadlineTimer);
    clearTimeout(stableTimer);
    socketServer?.close();
    for (const socket of connections) socket.destroy();
    consoleServer?.close();
    releaseHost();
    throw error;
  }
}
