import { createHash, randomUUID } from "node:crypto";
import * as os from "node:os";
import { platform } from "../../platform/index.ts";
import type {
  AuthenticationObservation, BackendFailure, BackendSessionState, DispatchState, ExecutionHandle,
  ExecutionObservation, FinalResult, NativeCliKind, NativeCliSourceAdapter, NormalizedEvent, ResumeRequest,
  SendRequest, StopResult,
} from "../contract.ts";
import { backendFailure, Codes, safeDetail } from "../failure.ts";
import type { JsonRpcStdioClient } from "../rpc-stdio.ts";
import * as acp from "./acp.ts";
import { headlessArguments, headlessDiagnostics, parseHeadlessOutput } from "./headless.ts";
import {
  identifiesAntigravity, looksLikeAuthRequired, looksLikeSessionUnavailable, readAgyVersion, resolveAgy, type ResolvedAgy,
} from "./cli.ts";

/** The reason to report when no dispatch surface can be used at all. */
const codesForSurface = (probe: Probe) => probe.observation.route_verified
  ? Codes.BACKEND_PROTOCOL_UNSUPPORTED : Codes.BACKEND_ROUTE_UNVERIFIED;

/**
 * Admission is a product fact, not a runtime toggle. The contract forbids
 * registering Antigravity before feasibility and licence are confirmed (§1.6,
 * §9.3), so this constant is the single place that releases it. While it says
 * `not_admitted` every call is refused before the CLI is even looked up.
 */
export type Admission = "admitted" | "not_admitted";
export const ANTIGRAVITY_ADMISSION: Admission = "not_admitted";

export interface AntigravityOptions {
  admission?: Admission;
  /** Explicit absolute path; otherwise only PATH is searched. */
  binary?: string;
  /** Ambient environment to inspect and sanitize; tests isolate HOME through it. */
  ambientEnv?: NodeJS.ProcessEnv;
  /** Fail-closed by default: this adapter has no human to approve tool use. */
  permissions?: acp.PermissionPolicy;
  versionTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  sessionTimeoutMs?: number;
  stopGraceMs?: number;
  now?: () => number;
  newExecutionId?: () => string;
}

interface Probe {
  /** The published surface: exactly §2's shape, nothing else. */
  observation: AuthenticationObservation;
  binary: ResolvedAgy | null;
  surface: "acp" | "headless" | null;
  acpProbe: acp.AcpProbe | null;
  /** Kept open only when the caller dispatches in the same process. */
  client: JsonRpcStdioClient | null;
}

interface ExecutionRecord {
  execution_id: string;
  state: DispatchState;
  events: NormalizedEvent[];
  final_result?: FinalResult;
  failure?: BackendFailure;
  backend_session_id?: string;
  settled: Promise<void>;
  resolveSettled: () => void;
  stopRequested: boolean;
  stopConfirmed: boolean;
  cancel?: () => void;
  terminate?: () => Promise<unknown>;
}

const waitFor = async (promise: Promise<void>, timeoutMs: number) => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
  const settled = await Promise.race([promise.then(() => true as const), timeout]);
  if (timer) clearTimeout(timer);
  return settled;
};

/**
 * The Antigravity CLI native source: probe, send, resume, observe, stop over the
 * official CLI only. It reads no credential, writes no file, and never falls back
 * to Pi, Codex or another native source (§1). Turn accounting, queueing, the
 * failure ledger and `resolve_unknown_turn` stay in the session layer (§5).
 */
class AntigravitySource implements NativeCliSourceAdapter {
  readonly kind: NativeCliKind = "antigravity";
  private readonly admission: Admission;
  private readonly options: AntigravityOptions;
  private readonly executions = new Map<string, ExecutionRecord>();

  constructor(options: AntigravityOptions = {}) {
    this.admission = options.admission ?? ANTIGRAVITY_ADMISSION;
    this.options = options;
  }

  private get permissions() { return this.options.permissions ?? "refuse"; }

  /**
   * §3.1: no side effects. It runs `--version` and one ACP handshake, closes the
   * process, and never triggers a browser, an interactive login, a token refresh
   * or an account switch. Every call is a fresh observation, never a cached one.
   */
  async probeAuthentication(): Promise<AuthenticationObservation> {
    const probe = await this.probe(false);
    try { return probe.observation; }
    finally { await probe.client?.terminate(2_000).catch(() => {}); }
  }

  async send(request: SendRequest): Promise<ExecutionHandle> {
    return this.dispatch(request, null);
  }

  async resume(request: ResumeRequest): Promise<ExecutionHandle> {
    return this.dispatch(request, request.backend_session_id);
  }

  observe(execution_id: string): ExecutionObservation {
    const record = this.executions.get(execution_id);
    if (!record) return {
      state: "unknown", execution_id, backend_session_state: "unknown",
      failure: this.failure({ code: Codes.BACKEND_EXECUTION_UNKNOWN, phase: "dispatch", outcome: "unknown",
        message: "no execution is registered for this execution_id", execution_id }),
    };
    const sessionId = record.backend_session_id ?? record.failure?.backend_session_id;
    // A rejected continuation keeps the known ID and reports it as unusable (§3.2).
    const sessionState: BackendSessionState = record.failure?.code === Codes.BACKEND_SESSION_UNAVAILABLE ? "unavailable"
      : sessionId !== undefined ? "bound" : record.state === "running" ? "unknown" : "unbound";
    const session = {
      backend_session_state: sessionState,
      ...(sessionId === undefined ? {} : { backend_session_id: sessionId }),
    };
    if (record.state === "running") return { state: "running", execution_id, ...session };
    if (record.state === "completed" && record.backend_session_id !== undefined && record.final_result !== undefined)
      return { state: "completed", execution_id, backend_session_state: session.backend_session_state,
        backend_session_id: record.backend_session_id, normalized_events: [...record.events], final_result: record.final_result };
    return {
      state: record.state === "failed" ? "failed" : "unknown", execution_id, ...session,
      failure: record.failure ?? this.failure({ code: Codes.BACKEND_RESULT_UNKNOWN, phase: "dispatch", outcome: "unknown",
        message: "the execution has no attributable terminal", execution_id }),
    };
  }

  /**
   * §3.3: only a current `running` execution can be stopped, and only the CLI's
   * own answer confirms it. The headless fallback has no cancel channel, so a
   * kill can never be ordered against a completion and the result is `unknown`.
   */
  async stop(execution_id: string, reason: string): Promise<StopResult> {
    const record = this.executions.get(execution_id);
    if (!record) return { state: "unknown", execution_id, failure: this.failure({
      code: Codes.BACKEND_EXECUTION_UNKNOWN, phase: "stop", outcome: "unknown", message: safeDetail(reason), execution_id }) };
    if (record.state === "completed") return { state: "already_settled", execution_id, terminal_state: "completed" };
    if (record.state === "failed") return { state: "already_settled", execution_id, terminal_state: "failed" };
    if (record.state !== "running") return { state: "unknown", execution_id, failure: this.failure({
      code: Codes.BACKEND_STOP_UNKNOWN, phase: "stop", outcome: "unknown",
      message: "the execution was never handed to the CLI", execution_id, backendSession: record.backend_session_id }) };

    record.stopRequested = true;
    record.cancel?.();
    if (await waitFor(record.settled, this.options.stopGraceMs ?? 10_000)) {
      const settledState = record.state as DispatchState;
      if (settledState === "completed") return { state: "already_settled", execution_id, terminal_state: "completed" };
      if (record.stopConfirmed) return { state: "stopped", execution_id };
      if (settledState === "failed") return { state: "already_settled", execution_id, terminal_state: "failed" };
    }
    await record.terminate?.().catch(() => {});
    this.settle(record, "unknown", this.failure({
      code: Codes.BACKEND_STOP_UNKNOWN, phase: "stop", outcome: "unknown",
      message: "the CLI did not confirm the stop; completion order is unknown",
      execution_id, backendSession: record.backend_session_id }));
    return { state: "unknown", execution_id, failure: record.failure! };
  }

  private failure(input: {
    code: string; phase: BackendFailure["phase"]; outcome: BackendFailure["outcome"]; message?: string;
    retryable?: boolean; execution_id?: string; backendSession?: string;
  }) {
    return backendFailure(this.kind, {
      code: input.code, phase: input.phase, outcome: input.outcome,
      ...(input.message === undefined ? {} : { message: input.message }),
      ...(input.retryable === undefined ? {} : { retryable: input.retryable }),
      ...(input.execution_id === undefined ? {} : { execution_id: input.execution_id }),
      ...(input.backendSession === undefined ? {} : { backend_session_id: input.backendSession }),
    });
  }

  /** §3.1 in order: route before login, because an unverified route may not run. */
  private authenticationFailure(observation: AuthenticationObservation) {
    if (!observation.route_verified) return this.failure({
      code: Codes.BACKEND_ROUTE_UNVERIFIED, phase: "routing", outcome: "not_executed",
      message: "the official CLI login or endpoint could not be confirmed" });
    if (observation.state === "signed_out") return this.failure({
      code: Codes.NEEDS_HUMAN_AUTH, phase: "authentication", outcome: "not_executed",
      message: "the Antigravity CLI reports no usable login; sign in with the official CLI first" });
    if (observation.state !== "signed_in") return this.failure({
      code: Codes.AUTH_STATE_UNKNOWN, phase: "authentication", outcome: "not_executed",
      message: "the Antigravity CLI did not state a usable authentication state" });
    return null;
  }

  private async probe(keepAcp: boolean): Promise<Probe> {
    const observed_at = this.options.now?.() ?? Date.now();
    const binary = resolveAgy({ ambientEnv: this.options.ambientEnv, ...(this.options.binary ? { binary: this.options.binary } : {}) });
    const unverified = (reason_code: string, cli_version?: string): AuthenticationObservation => ({
      state: "unknown", route_verified: false, account_marker_state: "unavailable", reason_code, observed_at,
      ...(cli_version === undefined ? {} : { cli_version }),
    });
    if (!binary) return { observation: unverified(Codes.BACKEND_UNAVAILABLE), binary: null, surface: null, acpProbe: null, client: null };

    const version = await readAgyVersion(binary.path, binary.environment, this.options.versionTimeoutMs ?? 10_000);
    if (!version) return {
      observation: unverified(Codes.BACKEND_UNAVAILABLE), binary, surface: null, acpProbe: null, client: null };
    const identityByVersion = identifiesAntigravity(version.raw);
    const cli_version = version.version;

    const opened = await acp.openAcp({
      command: binary.path, env: binary.environment.env, cwd: os.tmpdir(),
      timeoutMs: this.options.handshakeTimeoutMs ?? 20_000, terminateGraceMs: 2_000,
    });
    if (!opened.ok) {
      // No ACP server: the headless mode is the documented fallback, but only an
      // identifiable CLI can carry a verified route.
      const signedOut = opened.kind === "auth_required";
      return {
        observation: {
          state: signedOut ? "signed_out" : "unknown",
          ...(cli_version === undefined ? {} : { cli_version }),
          route_verified: identityByVersion,
          account_marker_state: "unavailable",
          reason_code: !identityByVersion ? Codes.BACKEND_ROUTE_UNVERIFIED
            : signedOut ? Codes.NEEDS_HUMAN_AUTH : Codes.BACKEND_PROTOCOL_UNSUPPORTED,
          observed_at,
        },
        binary, surface: identityByVersion ? "headless" : null, acpProbe: null, client: null,
      };
    }

    if (!keepAcp) await opened.client.terminate(2_000).catch(() => {});
    const routeVerified = identifiesAntigravity(opened.probe.identity) || identityByVersion;
    const subject = opened.probe.accountSubject;
    const marker = subject === undefined ? null : `sha256:${createHash("sha256").update(subject).digest("hex").slice(0, 16)}`;
    const state = !routeVerified ? "unknown" : opened.probe.authenticated === true ? "signed_in"
      : opened.probe.authenticated === false ? "signed_out" : "unknown";
    return {
      observation: {
        state,
        ...(cli_version === undefined ? {} : { cli_version }),
        route_verified: routeVerified,
        account_marker_state: marker === null ? "unavailable" : "present",
        ...(marker === null ? {} : { account_marker: marker }),
        ...(state === "signed_in" ? {} : { reason_code: !routeVerified ? Codes.BACKEND_ROUTE_UNVERIFIED
          : state === "signed_out" ? Codes.NEEDS_HUMAN_AUTH : Codes.AUTH_STATE_UNKNOWN }),
        observed_at,
      },
      binary, surface: "acp", acpProbe: opened.probe, client: keepAcp ? opened.client : null,
    };
  }

  private async dispatch(request: SendRequest | ResumeRequest, backendSessionId: string | null): Promise<ExecutionHandle> {
    const record = this.createRecord(request);
    const refused = (failure: BackendFailure): ExecutionHandle => {
      this.settle(record, failure.outcome === "unknown" ? "unknown" : "failed", failure);
      return { execution_id: record.execution_id, accepted: false, ...this.sessionHandle(record), failure };
    };

    if (this.admission !== "admitted") return refused(this.failure({
      code: Codes.BACKEND_UNAVAILABLE, phase: "routing", outcome: "not_executed",
      message: "the Antigravity source is not admitted in this release; feasibility and licence are not confirmed" }));

    const probe = await this.probe(true);
    try {
      if (!probe.binary) return refused(this.failure({
        code: Codes.BACKEND_UNAVAILABLE, phase: "routing", outcome: "not_executed",
        message: "the Antigravity CLI (agy) is not installed or not on PATH" }));
      const authentication = this.authenticationFailure(probe.observation);
      if (authentication) return refused(authentication);
      // A headless-only install has no side-effect-free way to prove `signed_in`,
      // so §3.1 forbids dispatching on it; ACP is the only surface that can start a
      // turn. Headless stays the continuation fallback inside `dispatchAcp`.
      if (probe.surface !== "acp" || !probe.client) return refused(this.failure({
        code: codesForSurface(probe), phase: "routing", outcome: "not_executed",
        message: "the ACP server is not available; the headless mode cannot confirm its login without a model call" }));
      return await this.dispatchAcp(record, request, backendSessionId, probe);
    } finally {
      // The record owns the ACP process once a turn was accepted; otherwise close it here.
      if (record.state !== "running" && record.state !== "completed") await probe.client?.terminate(2_000).catch(() => {});
    }
  }

  private async dispatchAcp(
    record: ExecutionRecord, request: SendRequest | ResumeRequest, backendSessionId: string | null, probe: Probe,
  ): Promise<ExecutionHandle> {
    const client = probe.client!;
    const refused = (failure: BackendFailure): ExecutionHandle => {
      this.settle(record, failure.outcome === "unknown" ? "unknown" : "failed", failure);
      return { execution_id: record.execution_id, accepted: false, ...this.sessionHandle(record), failure };
    };
    acp.attachAcpEvents(client, (event) => { record.events.push(event); }, this.permissions);

    let sessionId: string | null = null;
    if (backendSessionId !== null) {
      // §3.2: an unusable ID is final; it is never retried as a fresh `send`.
      if (!probe.acpProbe?.supportsLoadSession) {
        // Documented fallback: the headless mode continues a conversation by ID.
        // Auth and route were already verified by this same ACP handshake.
        await client.terminate(this.options.stopGraceMs ?? 10_000).catch(() => {});
        return this.dispatchHeadless(record, request, backendSessionId, probe);
      }
      try {
        await acp.loadSession(client, backendSessionId, request.working_directory, this.options.sessionTimeoutMs ?? 20_000);
        sessionId = backendSessionId;
      } catch (error) {
        return refused(this.failure({
          code: Codes.BACKEND_SESSION_UNAVAILABLE, phase: "session", outcome: "not_executed",
          message: `the backend session cannot be continued: ${safeDetail(error)}`, backendSession: backendSessionId }));
      }
    } else {
      try { sessionId = await acp.newSession(client, request.working_directory, this.options.sessionTimeoutMs ?? 20_000); }
      catch (error) {
        return refused(this.failure({
          code: Codes.BACKEND_PROCESS_FAILED, phase: "session", outcome: "not_executed",
          message: `the CLI refused a new session: ${safeDetail(error)}` }));
      }
      if (!sessionId) return refused(this.failure({
        code: Codes.BACKEND_SESSION_ID_UNKNOWN, phase: "session", outcome: "unknown",
        message: "the CLI created a session but returned no continuation ID" }));
    }
    const boundSessionId = sessionId;

    record.backend_session_id = boundSessionId;
    record.state = "running";
    record.cancel = () => acp.cancel(client, boundSessionId);
    record.terminate = () => client.terminate(this.options.stopGraceMs ?? 10_000);
    const handle: ExecutionHandle = {
      execution_id: record.execution_id, accepted: true, backend_session_id: boundSessionId };

    acp.prompt(client, boundSessionId, request.input).then(
      (terminal) => {
        if (terminal?.stopReason === "cancelled" && record.stopRequested) record.stopConfirmed = true;
        if (record.stopConfirmed) this.settle(record, "failed", this.failure({
          code: Codes.BACKEND_PROCESS_FAILED, phase: "stop", outcome: "executed_failed",
          message: "the CLI confirmed the stop; the turn ended without a result",
          execution_id: record.execution_id, backendSession: boundSessionId }));
        else {
          record.final_result = { text: this.collectedText(record),
            ...(terminal?.stopReason ? { stop_reason: terminal.stopReason } : {}) };
          this.settle(record, "completed");
        }
        void client.terminate(2_000);
      },
      (error) => {
        const message = error instanceof Error ? error.message : String(error);
        const exited = /process exited/.test(message);
        this.settle(record, "failed", looksLikeAuthRequired(message) ? this.failure({
          code: Codes.NEEDS_HUMAN_AUTH, phase: "authentication", outcome: "not_executed",
          message: "the CLI rejected the turn because it is not logged in",
          execution_id: record.execution_id, backendSession: boundSessionId }) : this.failure({
          code: exited ? Codes.BACKEND_RESULT_UNKNOWN : Codes.BACKEND_PROMPT_FAILED,
          phase: "dispatch", outcome: exited ? "unknown" : "executed_failed",
          message: safeDetail(message), execution_id: record.execution_id, backendSession: boundSessionId }));
        void client.terminate(2_000);
      });
    return handle;
  }

  private dispatchHeadless(
    record: ExecutionRecord, request: SendRequest | ResumeRequest, backendSessionId: string | null, probe: Probe,
  ): ExecutionHandle {
    const refused = (failure: BackendFailure): ExecutionHandle => {
      this.settle(record, failure.outcome === "unknown" ? "unknown" : "failed", failure);
      return { execution_id: record.execution_id, accepted: false, ...this.sessionHandle(record), failure };
    };
    if (!probe.binary) return refused(this.failure({
      code: Codes.BACKEND_UNAVAILABLE, phase: "routing", outcome: "not_executed",
      message: "the Antigravity CLI (agy) is not installed or not on PATH" }));

    let child: ReturnType<typeof platform.spawnDetached>;
    try {
      child = platform.spawnDetached(probe.binary.path,
        headlessArguments(request.input, backendSessionId ?? undefined),
        { cwd: request.working_directory, env: probe.binary.environment.env, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      return refused(this.failure({
        code: Codes.BACKEND_UNAVAILABLE, phase: "routing", outcome: "not_executed", message: safeDetail(error) }));
    }

    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => { if (stdout.length < 1_000_000) stdout += chunk; });
    child.stderr?.on("data", (chunk: string) => { if (stderr.length < 16_384) stderr += chunk; });

    record.state = "running";
    record.terminate = async () => {
      try { platform.signalProcessGroup(child.pid ?? 0, "SIGKILL"); } catch { /* already gone */ }
    };
    child.once("error", (error) => this.settle(record, "failed", this.failure({
      code: Codes.BACKEND_UNAVAILABLE, phase: "routing", outcome: "not_executed",
      message: safeDetail(error), execution_id: record.execution_id })));
    child.once("exit", (code) => {
      if (record.state !== "running") return;
      const parsed = parseHeadlessOutput(stdout);
      if (parsed.backendSessionId !== undefined) record.backend_session_id = parsed.backendSessionId;
      for (const event of headlessDiagnostics(stderr)) record.events.push(event);
      if (parsed.text) record.events.push({ type: "text", text: parsed.text });
      if (record.stopRequested) return this.settle(record, "unknown", this.failure({
        code: Codes.BACKEND_STOP_UNKNOWN, phase: "stop", outcome: "unknown",
        message: "the headless CLI offers no stop confirmation; completion order is unknown",
        execution_id: record.execution_id, backendSession: record.backend_session_id }));
      if (looksLikeAuthRequired(`${stdout}\n${stderr}`)) return this.settle(record, "failed", this.failure({
        code: Codes.NEEDS_HUMAN_AUTH, phase: "authentication", outcome: "not_executed",
        message: "the CLI reports no usable login; the turn did not run", execution_id: record.execution_id }));
      if (backendSessionId !== null && looksLikeSessionUnavailable(`${stdout}\n${stderr}`))
        return this.settle(record, "failed", this.failure({
          code: Codes.BACKEND_SESSION_UNAVAILABLE, phase: "session", outcome: "not_executed",
          message: "the CLI could not continue the backend session; nothing was sent as a new session",
          execution_id: record.execution_id, backendSession: backendSessionId }));
      if (code === 0 && parsed.error === undefined) {
        if (record.backend_session_id === undefined) return this.settle(record, "unknown", this.failure({
          code: Codes.BACKEND_SESSION_ID_UNKNOWN, phase: "session", outcome: "unknown",
          message: "the CLI finished but returned no continuation ID", execution_id: record.execution_id }));
        record.final_result = { text: parsed.text,
          ...(parsed.stopReason === undefined ? {} : { stop_reason: parsed.stopReason }) };
        return this.settle(record, "completed");
      }
      this.settle(record, "failed", this.failure({
        code: Codes.BACKEND_PROCESS_FAILED, phase: "dispatch", outcome: "executed_failed",
        message: parsed.error ?? `the CLI exited with code ${code ?? "null"}`,
        execution_id: record.execution_id, backendSession: record.backend_session_id }));
    });

    return { execution_id: record.execution_id, accepted: true };
  }

  private sessionHandle(record: ExecutionRecord) {
    return record.backend_session_id === undefined ? {} : { backend_session_id: record.backend_session_id };
  }

  private collectedText(record: ExecutionRecord) {
    return record.events.filter((event) => event.type === "text")
      .map((event) => (event as { text: string }).text).join("");
  }

  private createRecord(request: SendRequest | ResumeRequest): ExecutionRecord {
    let resolveSettled = () => {};
    const settled = new Promise<void>((resolve) => { resolveSettled = resolve; });
    const record: ExecutionRecord = {
      execution_id: (this.options.newExecutionId ?? randomUUID)(),
      state: "not_started", events: [], settled, resolveSettled,
      stopRequested: false, stopConfirmed: false,
    };
    this.executions.set(record.execution_id, record);
    return record;
  }

  /** One execution_id submits one terminal; a late result never re-submits (§3.3). */
  private settle(record: ExecutionRecord, state: DispatchState, failure?: BackendFailure) {
    if (record.state === "completed" || record.state === "failed" || record.state === "unknown") return;
    record.state = state;
    record.failure = failure;
    record.resolveSettled();
  }
}

export function createAntigravitySource(options: AntigravityOptions = {}): NativeCliSourceAdapter {
  return new AntigravitySource(options);
}
