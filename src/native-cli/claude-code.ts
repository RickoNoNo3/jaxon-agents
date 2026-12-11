import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { NativeCliAdapter, type NativeCliOptions } from "./adapter.ts";
import { candidateFailure, searchCandidates, type CandidateIdentity, type CandidateSearch } from "./candidates.ts";
import { nativeCapabilities, type NativeCliCapabilities } from "./capabilities.ts";
import type { AuthenticationObservation, SendRequest } from "./contract.ts";
import type { DriverExecution, DriverOpen, DriverProbe, DriverStart, DriverTerminal, NativeCliDriver, RouteContext } from "./driver.ts";
import { candidateExecutables, environmentIsolated, nativeCliEnvironment, resolveExplicitExecutable } from "./environment.ts";
import { Codes } from "./failure.ts";
import { claudeRouteVerified, execText, helpFlags } from "./route.ts";

/**
 * Claude Code as a native source. Two things are deliberately strict here:
 *
 * - The CLI's own answer is the only evidence used. `--version`, `auth status`
 *   and `--help` are read; no settings file, credential or token is opened.
 * - Settings isolation is negotiated, not assumed: the settings-isolation flags
 *   are passed only when this build lists them, and the probe call succeeding
 *   proves it accepted them. Without that, the route is unverified.
 */

const kind = "claude_code" as const;
const maxRecord = 2 * 1024 * 1024;
const inspectTimeoutMs = 5_000;
const versionPattern = /^(\d+)\.(\d+)\.(\d+) \(Claude Code\)$/;

/**
 * The oldest Claude Code this build speaks to. It gates the CLI's own
 * `auth status` and stream-json shapes; a newer major is unknown protocol and is
 * reported unsupported rather than assumed compatible.
 */
function supported(version: readonly [number, number, number]): boolean {
  const [major, minor, patch] = version;
  return major === 2 && (minor > 1 || (minor === 1 && patch >= 268));
}

async function identify(executable: string, cwd: string, env: Readonly<Record<string, string>>): Promise<CandidateIdentity> {
  const result = await execText(executable, ["--version"], { cwd, env, timeoutMs: inspectTimeoutMs });
  const match = versionPattern.exec(result.stdout.trim());
  if (result.failed || match === null) return { identity: false, supported: false };
  const version: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return { identity: true, cli_version: version.join("."), supported: supported(version) };
}

function isolationArguments(capabilities: NativeCliCapabilities): string[] {
  return [
    ...(capabilities.flags.includes("--safe-mode") ? ["--safe-mode"] : []),
    ...(capabilities.flags.includes("--setting-sources") ? ["--setting-sources", ""] : []),
  ];
}

function observation(capabilities: NativeCliCapabilities, state: AuthenticationObservation["state"],
  route_verified: boolean, reason_code?: string): AuthenticationObservation {
  return { state, route_verified, reason_code, cli_version: capabilities.cli_version,
    account_marker_state: "unavailable", observed_at: Date.now() };
}

async function launch(context: RouteContext, request: SendRequest, resumeId: string | undefined,
  execution: DriverExecution): Promise<DriverStart> {
  if (request.freezeSystemPrompt && !context.capabilities.flags.includes("--system-prompt-file"))
    return { failure: { code: Codes.BACKEND_PROTOCOL_UNSUPPORTED, phase: "dispatch", outcome: "not_executed",
      reason_code: "native_system_context_unsupported" } };
  let systemDir: string | undefined;
  let systemFile: string | undefined;
  const cleanSystemPrompt = () => {
    if (systemDir) rmSync(systemDir, { recursive: true, force: true });
  };
  if (request.freezeSystemPrompt) {
    try {
      const systemPrompt = request.freezeSystemPrompt();
      systemDir = mkdtempSync(join(tmpdir(), "jaxon-native-system-"));
      systemFile = join(systemDir, "system.md");
      writeFileSync(systemFile, systemPrompt, { mode: 0o600, flag: "wx" });
    } catch {
      cleanSystemPrompt();
      return { failure: { code: "MEMBER_CONTEXT_UNAVAILABLE", phase: "dispatch", outcome: "not_executed" } };
    }
  }
  const args = ["-p", ...isolationArguments(context.capabilities), "--verbose", "--output-format", "stream-json",
    ...(resumeId === undefined ? [] : [`--resume=${resumeId}`]),
    ...(systemFile === undefined ? [] : [`--system-prompt-file=${systemFile}`]),
    ...(request.model === undefined ? [] : [`--model=${request.model}`])];
  let child;
  try {
    child = spawn(context.executable, args, { cwd: context.workingDirectory, env: context.env as NodeJS.ProcessEnv, windowsHide: true });
  } catch {
    cleanSystemPrompt();
    return { failure: { code: Codes.BACKEND_UNAVAILABLE, phase: "routing", outcome: "not_executed" } };
  }
  child.once("close", cleanSystemPrompt);
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  let partial = "";
  let accepted = false;
  let stopping = false;
  let done = false;
  let terminal: DriverTerminal | undefined;
  const decoder = new StringDecoder();
  const finish = (result: DriverTerminal) => { if (!done) { done = true; execution.settle(result); } };
  const lose = () => finish({ failure: { code: stopping ? Codes.BACKEND_STOP_UNKNOWN : Codes.BACKEND_RESULT_UNKNOWN,
    phase: stopping ? "stop" : "dispatch", outcome: "unknown" } });
  const line = (row: string) => {
    if (done || terminal || !row.trim()) return;
    const data = JSON.parse(row);
    const init = data.type === "system" && data.subtype === "init";
    if (!init && data.type !== "result") return;
    if (typeof data.session_id !== "string" || !execution.bind(data.session_id)) throw new Error();
    if (init) return;
    if (data.is_error === false && data.subtype === "success" && typeof data.result === "string") {
      execution.event({ type: "text", text: data.result });
      terminal = { result: { text: data.result } };
    } else if (data.is_error === true && ["success", "error_during_execution", "error_max_turns", "error_max_budget_usd",
      "error_max_structured_output_retries"].includes(data.subtype)) {
      terminal = { failure: { code: Codes.BACKEND_PROMPT_FAILED, phase: "dispatch", outcome: "executed_failed" } };
    } else throw new Error();
  };
  child.stdout.on("data", (chunk: Buffer) => {
    if (!accepted || done || terminal) return;
    const lines = (partial + decoder.write(chunk)).split("\n");
    partial = lines.pop()!;
    try {
      if (partial.length > maxRecord || lines.some(row => row.length > maxRecord)) throw new Error();
      for (const row of lines) line(row);
    } catch { lose(); }
  });
  child.stdout.on("error", () => { if (accepted) lose(); });
  child.stdin.on("error", () => { if (accepted) lose(); });
  child.stderr.resume();
  child.once("close", () => {
    if (!accepted || done) return;
    try { line(partial + decoder.end()); } catch { lose(); }
    if (terminal) finish(terminal);
    else lose();
  });
  return new Promise(resolve => {
    child.on("error", () => { if (accepted) lose(); else resolve({ failure: { code: Codes.BACKEND_UNAVAILABLE,
      outcome: "not_executed", phase: "routing" } }); });
    child.once("spawn", () => {
      let refused;
      try { refused = execution.commit(); }
      catch { refused = { code: Codes.BACKEND_UNAVAILABLE, phase: "routing", outcome: "not_executed" } as const; }
      if (refused) {
        child.kill("SIGKILL");
        resolve({ failure: refused });
        return;
      }
      accepted = true;
      child.stdin.end(request.input);
      resolve({ run: {
        cancel: () => { if (!terminal) { stopping = true; child.kill("SIGTERM"); } },
        dispose: async () => {
          if (child.exitCode !== null || child.signalCode !== null) return;
          child.kill("SIGKILL");
          await closed;
        },
      } });
    });
  });
}

export interface ClaudeCodeOptions extends NativeCliOptions {
  /** A user-configured path, or null/undefined to search the documented candidates. */
  executable?: string | null;
  ambientEnv?: NodeJS.ProcessEnv;
}

export function createClaudeCodeSource(options: ClaudeCodeOptions): NativeCliAdapter {
  const ambient = () => options.ambientEnv ?? process.env;

  const open = async (workingDirectory: string): Promise<DriverOpen> => {
    const env = nativeCliEnvironment(ambient());
    const explicit = options.executable?.trim() ?? "";
    const candidates = explicit === ""
      ? candidateExecutables(kind, ambient())
      : [resolveExplicitExecutable(explicit, ambient())].filter((file): file is string => file !== null);
    const search: CandidateSearch = await searchCandidates(explicit === "" ? null : explicit, candidates,
      executable => identify(executable, workingDirectory, env));
    if (search.state !== "selected")
      return { failure: candidateFailure(search), check_state: search.state === "unsupported" ? "unsupported" : "not_found" };
    const flags = await helpFlags(search.executable, workingDirectory, env);
    const capabilities = nativeCapabilities(kind, search.cli_version, flags);
    return { route: { kind, executable: search.executable, workingDirectory, env, capabilities } };
  };

  const driver: NativeCliDriver = {
    kind,
    open,
    verifyRoute: claudeRouteVerified,
    probe: async (route): Promise<DriverProbe> => {
      const capabilities = route.capabilities;
      const start = (request: SendRequest, resumeId: string | undefined, execution: DriverExecution) =>
        launch(route, request, resumeId, execution);
      if (!capabilities.flags.includes("--setting-sources") || !environmentIsolated(route.env))
        return { auth: observation(capabilities, "unknown", false, Codes.BACKEND_ROUTE_UNVERIFIED), start };
      const control = isolationArguments(capabilities);
      const status = await execText(route.executable, [...control, "auth", "status"],
        { cwd: route.workingDirectory, env: route.env, timeoutMs: inspectTimeoutMs });
      let data: { loggedIn?: unknown; authMethod?: unknown; apiProvider?: unknown; email?: unknown };
      try { data = JSON.parse(status.stdout) as typeof data; }
      catch { return { auth: observation(capabilities, "unknown", true, Codes.AUTH_STATE_UNKNOWN), start }; }
      if (status.status === 0 && data.loggedIn === true)
        return data.authMethod === "claude.ai" && data.apiProvider === "firstParty"
          ? { auth: { ...observation(capabilities, "signed_in", true), ...(typeof data.email === "string" && data.email.trim()
              ? { account_marker_state: "present" as const, account_marker: createHash("sha256").update(data.email.trim()).digest("hex") } : {}) }, start }
          : { auth: observation(capabilities, "unknown", false, Codes.BACKEND_ROUTE_UNVERIFIED), start };
      if (status.status === 1 && data.loggedIn === false && data.authMethod === "none" && data.apiProvider === "firstParty")
        return { auth: observation(capabilities, "signed_out", true, Codes.NEEDS_HUMAN_AUTH), start };
      return { auth: observation(capabilities, "unknown", true, Codes.AUTH_STATE_UNKNOWN), start };
    },
  };
  return new NativeCliAdapter(driver, options);
}
