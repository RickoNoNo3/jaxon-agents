#!/usr/bin/env node
import { platform } from "./platform/index.ts";
import * as net from "node:net";
import * as fs from "node:fs";
import * as path from "node:path";
import { callDaemon, ensureDaemonConnection } from "./daemon/client.ts";
import { builtVersion, DATA_ROOT, PACKAGE, PREFLIGHT, RELEASE, STATE } from "./root.ts";
import { consoleInfoFrom, consoleUrl, type ConsoleInfo } from "./console/console-info.ts";
import { readCurrent } from "./launcher.ts";
import { acquireLease, storeLock } from "./release/store.ts";
import { upgradeCli } from "./release/cli.ts";
import { CLI_HELP, CONSOLE_HELP, isHelp } from "./cli-help.ts";
import { SupervisionGuard, type SupervisionAdmission } from "./api/supervision-guard.ts";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

type JsonRpcId = string | number | null;
type QueueEntry = { raw: string; message: any; admission?: SupervisionAdmission };

const requestKey = (id: JsonRpcId) => `${typeof id}:${String(id)}`;
const hasId = (message: any): message is { id: JsonRpcId } =>
  message && typeof message === "object" && "id" in message && message.id !== undefined;
const isRequest = (message: any) => message && typeof message === "object" && typeof message.method === "string" && hasId(message);
const isInitialize = (message: any) => isRequest(message) && message.method === "initialize";
const isInitialized = (message: any) =>
  message && typeof message === "object" && message.method === "notifications/initialized";

async function runRelay() {
  let socket: net.Socket | null = null;
  let connecting = false;
  let stdinClosed = false;
  let input = "";
  let queue: QueueEntry[] = [];
  let initialize: QueueEntry | null = null;
  let initialized: QueueEntry | null = null;
  let initializeWasSent = false;
  let swallowInitialize: string | null = null;
  const supervision = new SupervisionGuard();
  const pending = new Map<string, { id: JsonRpcId; admission?: SupervisionAdmission }>();

  const failPending = () => {
    for (const { id, admission } of pending.values()) {
      const error = { code: -32000, message: "DAEMON_RESTARTED", data: { retryable: true } };
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: admission ? supervision.disconnected(admission, error) : error,
      }) + "\n");
    }
    pending.clear();
  };

  const exitRelay = () => {
    if (stdinClosed) return;
    stdinClosed = true;
    socket?.destroy();
    process.exit(0);
  };

  const forward = (entry: QueueEntry) => {
    if (!socket || socket.destroyed) {
      queue.push(entry);
      return;
    }
    socket.write(entry.raw);
    if (isInitialize(entry.message)) initializeWasSent = true;
    if (isRequest(entry.message)) pending.set(requestKey(entry.message.id), { id: entry.message.id, admission: entry.admission });
  };

  const onDaemonData = (connection: net.Socket, chunk: string, state: { input: string }) => {
    state.input += chunk;
    for (;;) {
      const newline = state.input.indexOf("\n");
      if (newline < 0) return;
      const raw = state.input.slice(0, newline + 1);
      state.input = state.input.slice(newline + 1);
      let message: any = null;
      try { message = JSON.parse(raw); } catch {}

      if (RELEASE && message?.type === "handoff_pending") {
        connection.destroy();
        return;
      }
      if (RELEASE && message?.type === "relay_error" && message.code === "RELAY_PROTOCOL_INCOMPATIBLE") {
        process.stderr.write("jaxon-agents: RELAY_PROTOCOL_INCOMPATIBLE: restart the MCP client with the current launcher\n");
        process.exit(1);
      }
      let output = raw;
      if (message && typeof message === "object" && hasId(message) && typeof (message as any).method !== "string") {
        const key = requestKey(message.id);
        if (key === swallowInitialize) {
          swallowInitialize = null;
          continue;
        }
        const tracked = pending.get(key);
        pending.delete(key);
        if (tracked?.admission && socket === connection && !stdinClosed) {
          const completed = supervision.complete(tracked.admission, message);
          if (completed !== message) output = JSON.stringify(completed) + "\n";
        }
      }
      if (socket === connection && !stdinClosed) process.stdout.write(output);
    }
  };

  const disconnected = (connection: net.Socket) => {
    if (socket !== connection || stdinClosed) return;
    socket = null;
    swallowInitialize = null;
    failPending();
    void connect(true);
  };

  const connect = async (reconnect: boolean) => {
    if (connecting || stdinClosed) return;
    connecting = true;
    try {
      const connection = await ensureDaemonConnection({ type: "mcp" }, undefined, !reconnect);
      if (stdinClosed) {
        connection.destroy();
        return;
      }
      if (connection.destroyed) return;
      socket = connection;
      const state = { input: "" };
      connection.setEncoding("utf8");
      connection.on("data", (chunk: string) => onDaemonData(connection, chunk, state));
      connection.on("error", () => connection.destroy());
      connection.once("close", () => disconnected(connection));

      swallowInitialize = null;
      if (reconnect && initializeWasSent && initialize) {
        swallowInitialize = requestKey(initialize.message.id);
        connection.write(initialize.raw);
        if (initialized) connection.write(initialized.raw);
        queue = queue.filter((entry) => !isInitialize(entry.message) && !isInitialized(entry.message));
      }

      const queued = queue;
      queue = [];
      for (const entry of queued) forward(entry);
    } catch (error) {
      if (!stdinClosed) {
        process.stderr.write(`jaxon-agents: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exit(1);
      }
    } finally {
      connecting = false;
      if (!socket && !stdinClosed) setImmediate(() => void connect(true));
    }
  };

  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    input += chunk;
    for (;;) {
      const newline = input.indexOf("\n");
      if (newline < 0) break;
      const raw = input.slice(0, newline + 1);
      input = input.slice(newline + 1);
      if (raw.trim().length === 0) continue;
      let message: any = null;
      try { message = JSON.parse(raw); } catch {}
      const entry: QueueEntry = { raw, message };
      const toolCall = message?.jsonrpc === "2.0" && isRequest(message) && message.method === "tools/call"
        ? CallToolRequestSchema.safeParse(message) : null;
      if (toolCall?.success) {
        const decision = supervision.admit(message.params.name, message.params.arguments);
        if (decision.rejection) {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: decision.rejection }) + "\n");
          continue;
        }
        entry.admission = decision.admission;
      }
      if (isInitialize(message)) initialize = entry;
      if (isInitialized(message)) initialized = entry;
      forward(entry);
    }
  });
  process.stdin.once("end", exitRelay);
  process.stdin.once("close", exitRelay);
  process.stdout.on("error", exitRelay);
  process.stdin.resume();
  await connect(false);
}

const inSshSession = () => Boolean(process.env.SSH_CONNECTION || process.env.SSH_TTY);

/** config.console.open_browser, overridden per run by --open/--no-open and JAXON_OPEN_BROWSER. */
function openPreference(args: string[]): "never" | "first_run" | "always" {
  if (args.includes("--no-open")) return "never";
  if (args.includes("--open")) return "always";
  const env = String(process.env.JAXON_OPEN_BROWSER ?? "").toLowerCase();
  if (["0", "false", "no"].includes(env)) return "never";
  if (["1", "true", "yes"].includes(env)) return "always";
  try {
    const value = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, "config.json"), "utf8"))?.console?.open_browser;
    if (value === "always" || value === "first_run" || value === "never") return value;
  } catch {}
  return "never";
}

function printConsoleGuide(info: ConsoleInfo, connectionsConfigured: boolean) {
  const tty = Boolean(process.stdout.isTTY);
  const lines: string[] = [`JaXon console:  ${info.console_url}`];
  const rows: [string, string, string][] = [
    ["Overview", consoleUrl(info, "/"), ""],
    ["Stations", consoleUrl(info, "/stations"), ""],
    ["Connections", consoleUrl(info, "/connections"), connectionsConfigured ? "" : "configure model credentials here first"],
  ];
  for (const [label, url, note] of rows) lines.push(`  ${label.padEnd(13)} ${url}${note ? `   ← ${note}` : ""}`);
  if (inSshSession()) {
    lines.push("");
    lines.push(`SSH session detected. Forward the console port, then open ${info.console_url}`);
    lines.push(`  ssh -L ${info.port}:127.0.0.1:${info.port} <user>@<host>`);
  }
  lines.push("");
  lines.push("Open it in your browser. Run `jaxon-agents console` any time to see this again.");
  if (!tty) { process.stdout.write(lines.join("\n") + "\n"); return; }
  const color = (code: string, text: string) => `\u001b[${code}m${text}\u001b[0m`;
  const width = Math.min(100, Math.max(...lines.map(line => [...line].length)) + 2);
  const border = color("1;36", "─".repeat(width));
  process.stdout.write([border, color("1", lines[0]!), ...lines.slice(1, -1), color("2", lines[lines.length - 1]!), border].join("\n") + "\n");
}

async function maybeOpenConsole(info: ConsoleInfo, args: string[]) {
  const preference = openPreference(args);
  if (preference === "never") return;
  if (!process.stdout.isTTY || inSshSession() || process.env.CI || !platform.hasGui()) return;
  if (preference === "first_run") {
    const marker = path.join(STATE, "console-opened");
    if (fs.existsSync(marker)) return;
    try { fs.mkdirSync(STATE, { recursive: true }); fs.writeFileSync(marker, new Date().toISOString() + "\n", { mode: platform.privateFileMode }); } catch {}
  }
  platform.openUrl(info.console_url);
}

async function runConsole(args: string[]) {
  const json = args.includes("--json");
  const result = await callDaemon("agent", "service_status", json ? {} : { include_connections_configured: true });
  if (typeof result?.console_url !== "string") throw new Error("service_status did not return a console URL");
  const info = consoleInfoFrom(result);
  if (json) { process.stdout.write(JSON.stringify(info, null, 2) + "\n"); return; }
  printConsoleGuide(info, result.connections_configured !== false);
  await maybeOpenConsole(info, args);
}

async function runStatus() {
  const result = await callDaemon("agent", "service_status", {});
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

function runVersion(json: boolean) {
  const selected = RELEASE ? readCurrent(DATA_ROOT) : null;
  const built = builtVersion() ?? "unbuilt";
  if (!RELEASE) {
    if (json) console.log(JSON.stringify({ version: PACKAGE.version, built, mode: "source", rebuild_required: built !== PACKAGE.version }));
    else console.log(`${PACKAGE.version} · build ${built} · mode source${built !== PACKAGE.version ? " · rebuild required" : ""}`);
    return;
  }
  if (!json) { console.log(selected?.marker.version ?? built); return; }
  console.log(JSON.stringify({ version: selected?.marker.version ?? built, mode: "npm",
    ...(RELEASE ? { release: selected?.marker.id ?? null, previous: selected?.current.previous ?? null,
      runtime: selected?.marker.runtime ?? null, node: selected?.marker.node ?? null, data_root: DATA_ROOT } : {}) }));
}

try {
  const command = process.argv[2];
  if (isHelp(process.argv.slice(2))) process.stdout.write(CLI_HELP);
  else if (command === "console" && isHelp(process.argv.slice(3))) process.stdout.write(CONSOLE_HELP);
  else if (PREFLIGHT || (RELEASE && process.env.JAXON_DAEMON_PREFLIGHT === "1" && command === "--self-test" && process.argv.length === 3)) {
    const { preflight } = await import("./daemon/preflight.ts");
    await preflight();
  } else {
    if (RELEASE && command !== "--version" && command !== "version") {
      const release = RELEASE;
      const dispose = await storeLock(DATA_ROOT, () => acquireLease(DATA_ROOT, release.id), 120_000);
      process.once("exit", dispose);
    }
    if (!command) await runRelay();
    else if ((command === "--version" || command === "version") &&
      (process.argv.length === 3 || (process.argv.length === 4 && process.argv[3] === "--json"))) runVersion(process.argv[3] === "--json");
    else if (command === "upgrade") {
      if (RELEASE) await upgradeCli(process.argv.slice(3));
      else {
        process.stderr.write("jaxon-agents: SOURCE_MODE\n");
        process.exitCode = 2;
      }
    } else if (command === "console" && process.argv.slice(3).every((arg) => ["--json", "--open", "--no-open"].includes(arg))) await runConsole(process.argv.slice(3));
    else if (command === "status" && process.argv.length === 3) await runStatus();
    else {
      process.stderr.write(CLI_HELP);
      process.exitCode = 1;
    }
  }
} catch (error) {
  process.stderr.write(`jaxon-agents: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
