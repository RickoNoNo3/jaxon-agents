import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { platform } from "../platform/index.ts";

type Code = "BACKEND_UNAVAILABLE" | "BACKEND_ROUTE_UNVERIFIED" | "NEEDS_HUMAN_AUTH" | "AUTH_STATE_UNKNOWN" |
  "BACKEND_SESSION_UNAVAILABLE" | "BACKEND_SESSION_MISMATCH" | "BACKEND_EXECUTION_BUSY" | "BACKEND_RESULT_UNKNOWN" |
  "BACKEND_EXECUTION_FAILED" | "BACKEND_STOP_UNKNOWN" | "TURN_STOPPED";
type Outcome = "not_executed" | "executed_failed" | "unknown";
const kind = "claude_code" as const;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const maxRecord = 2 * 1024 * 1024;
const probeOptions = { timeout: 5_000, maxBuffer: 32 * 1024, windowsHide: true };
const controlFlags = ["--safe-mode", "--setting-sources", ""] as const;

export interface ClaudeExecutionEnvironment {
  readonly executable: string;
  readonly workingDirectory: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
}

export interface ClaudeAuthentication {
  state: "signed_in" | "signed_out" | "unknown";
  route_verified: boolean;
  account_marker_state: "unavailable";
  cli_version?: string;
  reason_code?: Code;
  observed_at: number;
}

export interface ClaudeSendRequest {
  jaxon_session_id: string;
  turn_id: string;
  input: string;
  working_directory: string;
  model?: string;
  client_request_id: string;
}

export interface ClaudeFailure {
  code: Code;
  message: Code;
  phase: "routing" | "authentication" | "session" | "dispatch" | "stop";
  retryable: boolean;
  outcome: Outcome;
  backend_kind: typeof kind;
  backend_session_id?: string;
  execution_id: string;
}

type Execution = { execution_id: string; backend_session_id?: string };
type Observation = Execution & (
  { state: "running" } |
  { state: "completed"; backend_session_id: string; final_result: string; normalized_events: [] } |
  { state: "failed" | "unknown"; failure: ClaudeFailure }
);
type StopResult = Execution & (
  { state: "stopped" } |
  { state: "already_settled"; terminal_state: "completed" | "failed" } |
  { state: "unknown"; failure: ClaudeFailure }
);

type Entry = Execution & {
  jaxon_session_id: string;
  turn_id: string;
  input_fingerprint: string;
  session_state: "unbound" | "bound" | "unknown";
  dispatch: "running" | "completed" | "failed" | "unknown" | "stopped";
  final_result?: string;
  failure?: ClaudeFailure;
};
type Active = {
  entry: Entry;
  lose: () => void;
  child: ChildProcessWithoutNullStreams;
  settled: Promise<Entry>;
  finish: (entry: Entry) => void;
  stopping: boolean;
  terminal?: Entry;
};

function inspect(context: ClaudeExecutionEnvironment, args: string[]) {
  return new Promise<{ status: number | null; stdout: string }>(resolve => {
    execFile(context.executable, args, { ...probeOptions, cwd: context.workingDirectory, env: context.env }, (error, stdout) => {
      resolve({ status: !error ? 0 : typeof error.code === "number" && !error.killed ? error.code : null, stdout });
    }).stdin?.end();
  });
}

export class ClaudeCodeAdapter {
  readonly kind = kind;
  private readonly busy = new Set<string>();
  private readonly active = new Map<string, Active>();

  // The daemon must be the sole journal owner. Admission belongs to the trusted
  // launcher and covers this exact executable, environment, settings and cwd;
  // neither PATH discovery nor `claude auth status` verifies the model route.
  private readonly options: {
    executable: string;
    journalDirectory: string;
    verifyRoute?: (context: ClaudeExecutionEnvironment) => Promise<boolean>;
  };

  constructor(options: ClaudeCodeAdapter["options"]) {
    this.options = Object.freeze({ ...options });
    platform.createPrivateDirectory(options.journalDirectory);
    platform.assertPrivateDirectory(options.journalDirectory);
  }

  private context(cwd: string): ClaudeExecutionEnvironment {
    const env: NodeJS.ProcessEnv = {};
    for (const name of ["HOME", "USERPROFILE", "SystemRoot", "WINDIR", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL"]) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    return Object.freeze({ executable: this.options.executable, workingDirectory: cwd, env: Object.freeze(env) });
  }

  private async verified(context: ClaudeExecutionEnvironment) {
    try { return await this.options.verifyRoute?.(context) === true; } catch { return false; }
  }

  private async probe(context: ClaudeExecutionEnvironment): Promise<ClaudeAuthentication> {
    const result = (state: ClaudeAuthentication["state"], route_verified: boolean, reason_code?: Code, cli_version?: string): ClaudeAuthentication =>
      ({ state, route_verified, reason_code, cli_version, account_marker_state: "unavailable", observed_at: Date.now() });
    try {
      if (!isAbsolute(context.executable)) throw new Error();
      accessSync(context.executable, constants.X_OK);
    } catch { return result("unknown", false, "BACKEND_UNAVAILABLE"); }
    if (!await this.verified(context)) return result("unknown", false, "BACKEND_ROUTE_UNVERIFIED");
    const version = await inspect(context, ["--version"]);
    const match = /^(2)\.(\d+)\.(\d+) \(Claude Code\)$/.exec(version.stdout.trim());
    if (version.status !== 0 || !match || Number(match[2]) === 0 || (Number(match[2]) === 1 && Number(match[3]) < 268))
      return result("unknown", true, "BACKEND_UNAVAILABLE");
    const cliVersion = `${match[1]}.${match[2]}.${match[3]}`;
    const status = await inspect(context, [...controlFlags, "auth", "status"]);
    try {
      const data = JSON.parse(status.stdout);
      if (status.status === 0 && data.loggedIn === true) {
        return data.authMethod === "claude.ai" && data.apiProvider === "firstParty" ? result("signed_in", true, undefined, cliVersion)
          : result("unknown", false, "BACKEND_ROUTE_UNVERIFIED", cliVersion);
      }
      if (status.status === 1 && data.loggedIn === false && data.authMethod === "none" && data.apiProvider === "firstParty")
        return result("signed_out", true, "NEEDS_HUMAN_AUTH", cliVersion);
    } catch { /* No human-readable fallback. */ }
    return result("unknown", true, "AUTH_STATE_UNKNOWN", cliVersion);
  }

  probeAuthentication(workingDirectory: string) { return this.probe(this.context(workingDirectory)); }

  private file(id: string) { return join(this.options.journalDirectory, `${digest(id)}.json`); }

  private read(id: string): Entry | undefined {
    try { return JSON.parse(readFileSync(this.file(id), "utf8")) as Entry; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }

  private save(entry: Entry) {
    const file = this.file(entry.jaxon_session_id);
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(entry), { mode: platform.privateFileMode, flag: "wx", flush: true });
      renameSync(tmp, file);
    } finally { rmSync(tmp, { force: true }); }
  }

  private failure(entry: Execution, code: Code, outcome: Outcome, phase: ClaudeFailure["phase"]): ClaudeFailure {
    return { ...this.identity(entry), code, message: code, phase, outcome, retryable: false, backend_kind: kind };
  }

  private identity(entry: Execution): Execution {
    return { execution_id: entry.execution_id, backend_session_id: entry.backend_session_id };
  }

  send(request: ClaudeSendRequest) { return this.dispatch(request); }
  resume(request: ClaudeSendRequest & { backend_session_id: string }) { return this.dispatch(request, request.backend_session_id); }

  private async dispatch(request: ClaudeSendRequest, resumeId?: string) {
    const id = request.jaxon_session_id;
    const entry: Entry = { jaxon_session_id: id, turn_id: request.turn_id, execution_id: randomUUID(),
      input_fingerprint: digest(request.input), dispatch: "running", session_state: "unbound" };
    const reject = (code: Code, phase: ClaudeFailure["phase"]): never => {
      throw this.failure(entry, code, "not_executed", phase);
    };
    if (this.busy.has(id)) return reject("BACKEND_EXECUTION_BUSY", "dispatch");
    this.busy.add(id);
    let launched = false;
    try {
      const prior = this.read(id);
      if (prior?.dispatch === "running" || prior?.session_state === "unknown")
        return reject("BACKEND_SESSION_UNAVAILABLE", "session");
      if (prior?.backend_session_id !== resumeId || prior?.turn_id === request.turn_id)
        return reject("BACKEND_SESSION_MISMATCH", "session");
      const context = this.context(request.working_directory);
      const auth = await this.probe(context);
      if (auth.state !== "signed_in") {
        const code = auth.reason_code ?? "AUTH_STATE_UNKNOWN";
        return reject(code, code === "BACKEND_ROUTE_UNVERIFIED" || code === "BACKEND_UNAVAILABLE" ? "routing" : "authentication");
      }
      if (!await this.verified(context)) return reject("BACKEND_ROUTE_UNVERIFIED", "routing");
      if (resumeId !== undefined) {
        entry.backend_session_id = resumeId;
        entry.session_state = "bound";
      }
      this.save(entry);
      const args = ["-p", ...controlFlags, "--verbose", "--output-format", "stream-json",
        ...(resumeId === undefined ? [] : [`--resume=${resumeId}`]),
        ...(request.model === undefined ? [] : [`--model=${request.model}`])];
      const child = spawn(context.executable, args, { cwd: context.workingDirectory, env: context.env, windowsHide: true });
      this.track(entry, child);
      launched = true;
      const accepted = await new Promise<boolean>(resolve => {
        child.once("spawn", () => { child.stdin.end(request.input); resolve(true); });
        child.once("error", () => resolve(false));
      });
      return { execution_id: entry.execution_id, accepted, backend_session_id: entry.backend_session_id };
    } finally { if (!launched) this.busy.delete(id); }
  }

  private track(entry: Entry, child: ChildProcessWithoutNullStreams) {
    const active: Active = { entry, lose: () => {}, child, stopping: false, settled: Promise.resolve(entry), finish: () => {} };
    active.settled = new Promise(resolve => { active.finish = resolve; });
    this.active.set(entry.execution_id, active);
    let spawnError = false;
    let partial = "";
    const decoder = new StringDecoder();
    const commit = (next: Entry) => {
      if (entry.dispatch !== "running") return;
      try { this.save(next); } catch {
        next = unknown(active.stopping ? "BACKEND_STOP_UNKNOWN" : "BACKEND_RESULT_UNKNOWN");
      }
      Object.assign(entry, next);
      active.finish(entry);
    };
    const unknown = (code: "BACKEND_STOP_UNKNOWN" | "BACKEND_RESULT_UNKNOWN"): Entry =>
      ({ ...entry, session_state: "unknown", dispatch: "unknown", final_result: undefined,
        failure: this.failure(entry, code, "unknown", code === "BACKEND_STOP_UNKNOWN" ? "stop" : "dispatch") });
    const line = (line: string) => {
      if (entry.dispatch !== "running" || active.terminal || !line.trim()) return;
      const data = JSON.parse(line);
      const init = data.type === "system" && data.subtype === "init";
      if (!init && data.type !== "result") return;
      const id = data.session_id;
      if (typeof id !== "string" || !id || id.length > 1024 || id.includes("\0") ||
          (entry.backend_session_id !== undefined && id !== entry.backend_session_id)) throw new Error();
      if (entry.backend_session_id === undefined) {
        const bound: Entry = { ...entry, backend_session_id: id, session_state: "bound" };
        this.save(bound);
        Object.assign(entry, bound);
      }
      if (init) return;
      if (data.is_error === false && data.subtype === "success" && typeof data.result === "string") {
        active.terminal = { ...entry, dispatch: "completed", final_result: data.result };
      } else if (data.is_error === true && ["success", "error_during_execution", "error_max_turns", "error_max_budget_usd", "error_max_structured_output_retries"].includes(data.subtype)) {
        active.terminal = { ...entry, dispatch: "failed", failure: this.failure(entry, "BACKEND_EXECUTION_FAILED", "executed_failed", "dispatch") };
      } else throw new Error();
    };
    const lost = () => {
      commit(unknown(active.stopping ? "BACKEND_STOP_UNKNOWN" : "BACKEND_RESULT_UNKNOWN"));
      child.kill("SIGTERM");
    };
    active.lose = lost;
    child.stdout.on("data", (chunk: Buffer) => {
      if (entry.dispatch !== "running" || active.terminal) return;
      const lines = (partial + decoder.write(chunk)).split("\n");
      partial = lines.pop()!;
      try {
        if (partial.length > maxRecord || lines.some(row => row.length > maxRecord)) throw new Error();
        for (const row of lines) line(row);
      } catch { lost(); }
    });
    child.stdout.on("error", lost);
    child.stdin.on("error", () => {});
    child.stderr.resume();
    child.on("error", () => { if (!child.pid) spawnError = true; });
    child.once("close", code => {
      try { line(partial + decoder.end()); } catch { lost(); }
      if (entry.dispatch === "running") {
        if (active.terminal) commit(active.terminal);
        else if (spawnError) commit({ ...entry, dispatch: "failed",
          failure: this.failure(entry, "BACKEND_UNAVAILABLE", "not_executed", "routing") });
        else if (active.stopping && code === 143 && entry.backend_session_id)
          commit({ ...entry, dispatch: "stopped", failure: this.failure(entry, "TURN_STOPPED", "executed_failed", "stop") });
        else commit(unknown(active.stopping ? "BACKEND_STOP_UNKNOWN" : "BACKEND_RESULT_UNKNOWN"));
      }
      this.active.delete(entry.execution_id);
      this.busy.delete(entry.jaxon_session_id);
    });
  }

  observe(jaxonSessionId: string, executionId: string): Observation | undefined {
    const entry = this.active.get(executionId)?.entry ?? this.read(jaxonSessionId);
    if (!entry || entry.jaxon_session_id !== jaxonSessionId || entry.execution_id !== executionId) return;
    const ids = this.identity(entry);
    if (entry.dispatch === "running") return this.active.has(executionId) ? { ...ids, state: "running" }
      : { ...ids, state: "unknown", failure: this.failure(entry, "BACKEND_RESULT_UNKNOWN", "unknown", "dispatch") };
    if (entry.dispatch === "completed") return { ...ids, state: "completed", backend_session_id: entry.backend_session_id!,
      normalized_events: [], final_result: entry.final_result! };
    return { ...ids, state: entry.dispatch === "stopped" ? "failed" : entry.dispatch, failure: entry.failure! };
  }

  async stop(jaxonSessionId: string, executionId: string): Promise<StopResult | undefined> {
    const entry = this.active.get(executionId)?.entry ?? this.read(jaxonSessionId);
    if (!entry || entry.jaxon_session_id !== jaxonSessionId || entry.execution_id !== executionId) return;
    const ids = this.identity(entry);
    if (entry.dispatch === "stopped") return { ...ids, state: "stopped" };
    if (entry.dispatch === "completed" || entry.dispatch === "failed")
      return { ...ids, state: "already_settled", terminal_state: entry.dispatch };
    const active = this.active.get(executionId);
    if (active && entry.dispatch === "running") {
      if (!active.stopping && !active.terminal) {
        active.stopping = true;
        if (!active.child.kill("SIGTERM")) active.lose();
        else {
          const timer = setTimeout(active.lose, 5_000);
          timer.unref();
          void active.settled.then(() => clearTimeout(timer));
        }
      }
      const next = await active.settled;
      if (next.dispatch === "stopped") return { ...this.identity(next), state: "stopped" };
      if (next.dispatch === "completed" || next.dispatch === "failed")
        return { ...this.identity(next), state: "already_settled", terminal_state: next.dispatch };
    }
    return { ...ids, state: "unknown", failure: this.failure(entry, "BACKEND_STOP_UNKNOWN", "unknown", "stop") };
  }
}
