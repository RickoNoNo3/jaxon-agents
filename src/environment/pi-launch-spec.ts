import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AGENTS, JAXON, settingsOf } from "../agents/directory-store.ts";
import { daemonSocketPath } from "../daemon/paths.ts";
import { CODE_ROOT } from "../root.ts";
import { stationMemberLanguage } from "../stations/member-instructions.ts";
import { requirePiSessionSource } from "../sessions/source-kind.ts";
import { piExec } from "./runtime-binaries.ts";

import { platform } from "../platform/index.ts";
import { temporaryEnvironment } from "../platform/temporary.ts";
export const HARNESS_EXTENSION = path.join(CODE_ROOT, "dist/pi-host/mcp-bridge.entry.js");
const JAXON_EXTENSION = path.join(CODE_ROOT, "dist/agents/jaxon-admin.entry.js");
const MEMBER_EXTENSION = path.join(CODE_ROOT, "dist/stations/station-member.entry.js");

export interface PiLaunchSpec {
  mcpServerEnv: Record<string, string>;
  piCommand: string;
  cwd: string;
  sessionFile: string;
  eventFile: string;
  inboxDir: string;
}

export function piEnvironment(agentDir: string, _home?: string, extra: Record<string, string> = {}) {
  const userHome = process.env.HOME || os.homedir();
  const shell = platform.piShellEnvironment(userHome);
  return {
    ...platform.runtimeEnv?.(),
    ...temporaryEnvironment(),
    PATH: shell.PATH,
    LANG: process.env.LANG ?? "C.UTF-8",
    TERM: "xterm-256color",
    SHELL: shell.SHELL,
    HOME: userHome,
    ...(process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : {}),
    PI_CODING_AGENT_DIR: agentDir,
    MCP_DAEMON_SOCKET: daemonSocketPath(),
    ...extra,
  };
}

/** Only explicitly selected resources are loaded; workspace configuration is never discovered. */
export function piArguments(snapshot: string, agent: string, sessionFile?: string, member = false) {
  requirePiSessionSource(settingsOf(snapshot));
  const extDir = path.join(snapshot, "extensions");
  const presetExtensions = fs.existsSync(extDir)
    ? fs.readdirSync(extDir).filter((f) => /\.entry\.[jt]s$/.test(f) && !f.startsWith("mcp-bridge.")).map((f) => path.join(extDir, f))
    : [];
  const extensions = [HARNESS_EXTENSION, ...(sessionFile && agent === JAXON ? [JAXON_EXTENSION] : []),
    ...presetExtensions, ...(sessionFile && member && agent !== JAXON ? [MEMBER_EXTENSION] : [])];
  return [
    ...piExec(),
    ...(sessionFile ? ["--session", sessionFile] : ["--print", "--no-session"]),
    "--no-approve", "--no-context-files", "--no-skills", "--no-extensions", "--no-prompt-templates", "--no-themes",
    "-e", "builtin:mcp", "-e", "builtin:codemode", "-e", "builtin:tool-search", ...extensions.flatMap((e) => ["-e", e]),
    ...(fs.existsSync(path.join(snapshot, "skills")) ? ["--skill", path.join(snapshot, "skills")] : []),
    ...(fs.existsSync(path.join(snapshot, "prompts")) ? ["--prompt-template", path.join(snapshot, "prompts")] : []),
  ];
}

export function buildLaunchSpec(sessionDir: string, agent: string, workspace: string, instanceId: string,
  member?: { session_id: string; token: string }, networkLatencyKey = "jaxon"): PiLaunchSpec {
  const snapshot = path.join(sessionDir, "preset-snapshot");
  const home = path.join(sessionDir, "home");
  const spec = {
    cwd: agent === JAXON ? AGENTS : workspace,
    sessionFile: path.join(sessionDir, "session.jsonl"),
    eventFile: path.join(sessionDir, "events.jsonl"),
    inboxDir: path.join(sessionDir, "inbox"),
  };
  const args = piArguments(snapshot, agent, spec.sessionFile, Boolean(member));
  const mcpServerEnv = piEnvironment(snapshot, home, {
    ...(member ? { MCP_SESSION_ID: member.session_id, MCP_MEMBER_TOKEN: member.token,
      MCP_STATION_MEMBER_LANGUAGE: stationMemberLanguage(),
      ...(process.env.JAXON_CONTEXT_COMPACTION_RATIO !== undefined ? { JAXON_CONTEXT_COMPACTION_RATIO: process.env.JAXON_CONTEXT_COMPACTION_RATIO } : {}) } : {}),
    MCP_EVENT_FILE: spec.eventFile,
    MCP_INBOX_DIR: spec.inboxDir,
    MCP_INSTANCE_ID: instanceId,
    JAXON_NETWORK_LATENCY_KEY: networkLatencyKey,
  });
  return { ...spec, mcpServerEnv, piCommand: platform.shellExec(args) };
}
