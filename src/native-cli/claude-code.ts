import { execFile, spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { NativeCliAdapter, type NativeCliOptions } from "./adapter.ts";
import type { AuthenticationObservation, SendRequest } from "./contract.ts";
import type { DriverExecution, DriverStart, DriverTerminal, NativeCliDriver, RouteContext } from "./driver.ts";
import { findExecutable, nativeCliEnvironment } from "./environment.ts";
import { Codes } from "./failure.ts";

const kind = "claude_code" as const;
const maxRecord = 2 * 1024 * 1024;
const controlFlags = ["--safe-mode", "--setting-sources", ""] as const;

function inspect(context: RouteContext, args: string[]) {
  return new Promise<{ status: number | null; stdout: string }>(resolve => {
    execFile(context.executable, args, { timeout: 5_000, maxBuffer: 32 * 1024, windowsHide: true,
      cwd: context.workingDirectory, env: context.env }, (error, stdout) => {
      resolve({ status: !error ? 0 : typeof error.code === "number" && !error.killed ? error.code : null, stdout });
    }).stdin?.end();
  });
}

async function probe(context: RouteContext): Promise<AuthenticationObservation> {
  const result = (state: AuthenticationObservation["state"], route_verified: boolean, reason_code?: string, cli_version?: string): AuthenticationObservation =>
    ({ state, route_verified, reason_code, cli_version, account_marker_state: "unavailable", observed_at: Date.now() });
  const version = await inspect(context, ["--version"]);
  const match = /^(2)\.(\d+)\.(\d+) \(Claude Code\)$/.exec(version.stdout.trim());
  if (version.status !== 0 || !match || Number(match[2]) === 0 || (Number(match[2]) === 1 && Number(match[3]) < 268))
    return result("unknown", false, Codes.BACKEND_UNAVAILABLE);
  const cliVersion = `${match[1]}.${match[2]}.${match[3]}`;
  const status = await inspect(context, [...controlFlags, "auth", "status"]);
  try {
    const data = JSON.parse(status.stdout);
    if (status.status === 0 && data.loggedIn === true) {
      return data.authMethod === "claude.ai" && data.apiProvider === "firstParty" ? result("signed_in", true, undefined, cliVersion)
        : result("unknown", false, Codes.BACKEND_ROUTE_UNVERIFIED, cliVersion);
    }
    if (status.status === 1 && data.loggedIn === false && data.authMethod === "none" && data.apiProvider === "firstParty")
      return result("signed_out", true, Codes.NEEDS_HUMAN_AUTH, cliVersion);
  } catch { /* fail closed */ }
  return result("unknown", true, Codes.AUTH_STATE_UNKNOWN, cliVersion);
}

const spawnFailure = { code: Codes.BACKEND_UNAVAILABLE, outcome: "not_executed", phase: "routing" } as const;

async function launch(context: RouteContext, request: SendRequest, resumeId: string | undefined, execution: DriverExecution): Promise<DriverStart> {
  const args = ["-p", ...controlFlags, "--verbose", "--output-format", "stream-json",
    ...(resumeId === undefined ? [] : [`--resume=${resumeId}`]),
    ...(request.model === undefined ? [] : [`--model=${request.model}`])];
  const child = spawn(context.executable, args, { cwd: context.workingDirectory, env: context.env, windowsHide: true });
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
    } else if (data.is_error === true && ["success", "error_during_execution", "error_max_turns", "error_max_budget_usd", "error_max_structured_output_retries"].includes(data.subtype)) {
      terminal = { failure: { code: Codes.BACKEND_PROMPT_FAILED, phase: "dispatch", outcome: "executed_failed" } };
    } else throw new Error();
  };
  child.stdout.on("data", (chunk: Buffer) => {
    if (done || terminal) return;
    const lines = (partial + decoder.write(chunk)).split("\n");
    partial = lines.pop()!;
    try {
      if (partial.length > maxRecord || lines.some(row => row.length > maxRecord)) throw new Error();
      for (const row of lines) line(row);
    } catch { lose(); }
  });
  child.stdout.on("error", lose);
  child.stdin.on("error", () => { if (accepted) lose(); });
  child.stderr.resume();
  child.once("close", () => {
    if (!accepted || done) return;
    try { line(partial + decoder.end()); } catch { lose(); }
    if (terminal) finish(terminal);
    else lose();
  });
  return new Promise(resolve => {
    child.on("error", () => { if (accepted) lose(); else resolve({ failure: spawnFailure }); });
    child.once("spawn", () => {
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
  executable: string;
  ambientEnv?: NodeJS.ProcessEnv;
}

export function createClaudeCodeSource(options: ClaudeCodeOptions) {
  const driver: NativeCliDriver = {
    kind,
    resolve: cwd => {
      const ambient = options.ambientEnv ?? process.env;
      const executable = isAbsolute(options.executable) ? findExecutable(options.executable, ambient) : null;
      return executable ? { kind, executable, workingDirectory: cwd, env: nativeCliEnvironment(ambient) } : null;
    },
    probe: async route => ({ auth: await probe(route), start: (request, resumeId, execution) => launch(route, request, resumeId, execution) }),
  };
  return new NativeCliAdapter(driver, options);
}
