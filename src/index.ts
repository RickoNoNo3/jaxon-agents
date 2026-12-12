#!/usr/bin/env node
import { platform } from "./platform/index.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { callDaemon } from "./daemon/client.ts";
import { builtVersion, DATA_ROOT, PACKAGE, PREFLIGHT, RELEASE, STATE } from "./root.ts";
import { consoleInfoFrom, consoleUrl, type ConsoleInfo } from "./console/console-info.ts";
import { readCurrent } from "./launcher.ts";
import { acquireLease, storeLock } from "./release/store.ts";
import { upgradeCli } from "./release/cli.ts";
import { CLI_HELP, CONSOLE_HELP, isHelp } from "./cli-help.ts";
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
    if (RELEASE && command && command !== "--version" && command !== "version") {
      const release = RELEASE;
      const dispose = await storeLock(DATA_ROOT, () => acquireLease(DATA_ROOT, release.id), 120_000);
      process.once("exit", dispose);
    }
    if (!command) {
      const { runMcpBridge } = await import("./api/mcp-bridge.ts");
      runMcpBridge();
    }
    else if ((command === "--version" || command === "version") &&
      (process.argv.length === 3 || (process.argv.length === 4 && process.argv[3] === "--json"))) runVersion(process.argv[3] === "--json");
    else if (command === "upgrade") {
      if (RELEASE) await upgradeCli(process.argv.slice(3));
      else if (process.argv.length === 4 && process.argv[3] === "--rollback") {
        const { rollbackSource } = await import("./release/source-rollback.ts");
        console.log(await rollbackSource());
      } else {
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
