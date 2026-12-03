import { randomUUID } from "node:crypto";
import { validateNativeSelection } from "./capabilities.ts";
import type { AuthenticationObservation, ExecutionHandle, ExecutionObservation, FinalResult, NativeCliSourceAdapter,
  NormalizedEvent, ResumeRequest, SendRequest, StopResult } from "./contract.ts";
import type { DriverOpen, DriverProbe, DriverRun, DriverTerminal, FailureInput, RouteIdentity, NativeCliDriver, RouteContext, VerifyRoute } from "./driver.ts";
import { routeIdentity } from "./environment.ts";
import { backendFailure, Codes } from "./failure.ts";
import { inspectionFrom, unresolvedInspection, type NativeCliInspection } from "./inspect.ts";
import { ExecutionJournal, type RecordState } from "./journal.ts";

export interface NativeCliOptions {
  workingDirectory: string;
  journalDirectory: string;
  /** Official-route evidence. Defaults to the driver's own check; never defaults to true. */
  verifyRoute?: VerifyRoute;
  /** Delivery commit guard. Without it no turn is ever delivered to the CLI. */
  admission?: { commit(route: RouteIdentity): FailureInput | null; observe(auth: AuthenticationObservation): void };
  stopGraceMs?: number;
}

interface Live {
  record: RecordState;
  events: NormalizedEvent[];
  bytes: number;
  run?: DriverRun;
  stopping: boolean;
  done: Promise<void>;
  finish(): void;
}

const routing = (code: string, reason_code?: string): FailureInput =>
  ({ code, phase: "routing", outcome: "not_executed", ...(reason_code === undefined ? {} : { reason_code }) });
const session = (code: string): FailureInput => ({ code, phase: "session", outcome: "not_executed" });
const lost = (stopping: boolean): FailureInput => ({
  code: stopping ? Codes.BACKEND_STOP_UNKNOWN : Codes.BACKEND_RESULT_UNKNOWN,
  phase: stopping ? "stop" : "dispatch", outcome: "unknown",
});
const candidateHasRun = (live: Live | undefined) => live?.run !== undefined;
const pending = (record: RecordState) => record.dispatch === "not_started" || record.dispatch === "running";
const unavailable = (reason_code: string): AuthenticationObservation => ({
  state: "unknown", route_verified: false, account_marker_state: "unavailable", reason_code, observed_at: Date.now(),
});

/**
 * One native CLI source. The adapter owns the parts of the contract that are the
 * same for every CLI — admission, the delivery commit, one terminal per
 * execution, the journal — and leaves everything CLI-shaped to its driver.
 */
export class NativeCliAdapter implements NativeCliSourceAdapter {
  private get journal() { return this.executionJournal ??= new ExecutionJournal(this.options.journalDirectory, this.driver.kind); }
  private executionJournal?: ExecutionJournal;
  private readonly live = new Map<string, Live>();
  private readonly busy = new Set<string>();
  private readonly driver: NativeCliDriver;
  private readonly options: NativeCliOptions;

  constructor(driver: NativeCliDriver, options: NativeCliOptions) {
    this.driver = driver;
    this.options = Object.freeze({ ...options });
  }

  get kind() { return this.driver.kind; }

  private verify(route: RouteContext): Promise<boolean> {
    const verify = this.options.verifyRoute ?? this.driver.verifyRoute;
    return verify(route).then(value => value === true, () => false);
  }

  private async openRoute(workingDirectory: string): Promise<DriverOpen> {
    try { return await this.driver.open(workingDirectory); }
    catch {
      return { failure: routing(Codes.BACKEND_UNAVAILABLE, "native_open_failed"), check_state: "unavailable" };
    }
  }

  private async probeRoute(route: RouteContext): Promise<DriverProbe | null> {
    try { return await this.driver.probe(route); }
    catch { return null; }
  }

  /**
   * The connection-check projection (connections contract §7): identity, version,
   * own login, official route and handshake, or the first reason it stopped.
   */
  async inspect(): Promise<NativeCliInspection> {
    const opened = await this.openRoute(this.options.workingDirectory);
    if (!("route" in opened)) return unresolvedInspection(opened.check_state, opened.failure.reason_code ?? opened.failure.code);
    const probe = await this.probeRoute(opened.route);
    if (probe === null) return unresolvedInspection("unavailable", "native_probe_failed");
    try {
      const auth = probe.auth.route_verified && !await this.verify(opened.route) ? unavailable(Codes.BACKEND_ROUTE_UNVERIFIED) : probe.auth;
      return inspectionFrom(auth, { executable: opened.route.executable, capabilities: opened.route.capabilities });
    } finally {
      await probe.dispose?.().catch(() => {});
    }
  }

  async probeAuthentication(): Promise<AuthenticationObservation> {
    const opened = await this.openRoute(this.options.workingDirectory);
    if (!("route" in opened)) return unavailable(opened.failure.reason_code ?? opened.failure.code);
    const probe = await this.probeRoute(opened.route);
    if (probe === null) return unavailable("native_probe_failed");
    try { return probe.auth; }
    finally { await probe.dispose?.().catch(() => {}); }
  }

  send(request: SendRequest) { return this.dispatch(request); }
  resume(request: ResumeRequest) { return this.dispatch(request, request.backend_session_id); }

  private async dispatch(request: SendRequest, resumeId?: string): Promise<ExecutionHandle> {
    const execution_id = randomUUID();
    const id = request.jaxon_session_id;
    const refuse = (failure: FailureInput, backend_session_id?: string): ExecutionHandle => ({
      execution_id, accepted: false, backend_session_id,
      failure: backendFailure(this.kind, failure, execution_id, backend_session_id),
    });
    if (this.busy.has(id)) return refuse({ code: Codes.BACKEND_EXECUTION_BUSY, phase: "dispatch", outcome: "not_executed" });
    this.busy.add(id);
    let probe: DriverProbe | null = null;
    let live: Live | undefined;
    let committed = false;
    try {
      const prior = this.journal.session(id);
      if (prior && (pending(prior) || prior.session_state === "unknown" || prior.session_state === "unavailable"))
        return refuse(session(Codes.BACKEND_SESSION_UNAVAILABLE), prior.backend_session_id);
      if ((prior && prior.backend_session_id !== resumeId) || (resumeId !== undefined && !prior) || prior?.turn_id === request.turn_id)
        return refuse(session(Codes.BACKEND_SESSION_MISMATCH), prior?.backend_session_id);

      const admission = this.options.admission;
      if (!admission) return refuse(routing(Codes.BACKEND_UNAVAILABLE, "admission_guard_missing"), resumeId);
      const opened = await this.openRoute(request.working_directory);
      if (!("route" in opened)) {
        admission.observe(unavailable(opened.failure.reason_code ?? opened.failure.code));
        return refuse(opened.failure, resumeId);
      }
      const route = opened.route;
      probe = await this.probeRoute(route);
      const auth = probe?.auth ?? unavailable("native_probe_failed");
      admission.observe(auth);
      if (!auth.route_verified) return refuse(routing(Codes.BACKEND_ROUTE_UNVERIFIED, auth.reason_code), resumeId);
      if (auth.state !== "signed_in") return refuse({ code: auth.state === "signed_out"
        ? Codes.NEEDS_HUMAN_AUTH : Codes.AUTH_STATE_UNKNOWN, reason_code: auth.reason_code, phase: "authentication", outcome: "not_executed" }, resumeId);
      const unsupported = validateNativeSelection(route.capabilities, request);
      if (unsupported !== null) return refuse(unsupported, resumeId);
      if (!probe?.start) return refuse(routing(Codes.BACKEND_PROTOCOL_UNSUPPORTED, "native_start_unsupported"), resumeId);
      const marker = auth.account_marker_state === "present" ? auth.account_marker : undefined;
      if (resumeId !== undefined && marker !== prior?.account_marker) return refuse({
        code: marker === undefined || prior?.account_marker === undefined ? Codes.BACKEND_ACCOUNT_UNVERIFIABLE : Codes.BACKEND_ACCOUNT_CHANGED,
        phase: "authentication", outcome: "not_executed",
      }, resumeId);
      if (!await this.verify(route)) {
        admission.observe(unavailable(Codes.BACKEND_ROUTE_UNVERIFIED));
        return refuse(routing(Codes.BACKEND_ROUTE_UNVERIFIED), resumeId);
      }

      const record: RecordState = { execution_id, session_id: id, turn_id: request.turn_id, account_marker: marker,
        backend_session_id: resumeId, session_state: resumeId === undefined ? "unbound" : "bound", dispatch: "not_started" };
      let finish!: () => void;
      const candidate: Live = { record, events: [], bytes: 0, stopping: false, done: new Promise(resolve => { finish = resolve; }), finish };
      const started = await probe.start(request, resumeId, {
        commit: () => {
          const stale = admission.commit(routeIdentity(route));
          if (stale) return stale;
          this.journal.save(record);
          live = candidate;
          this.live.set(execution_id, candidate);
          committed = true;
          return null;
        },
        bind: backendId => this.bind(candidate, backendId),
        event: event => {
          if (!pending(candidate.record)) return;
          candidate.bytes += Buffer.byteLength(JSON.stringify(event));
          if (candidate.bytes > 8 * 1024 * 1024 || candidate.events.length >= 16_384) {
            this.settle(candidate, { failure: lost(candidate.stopping) });
            return;
          }
          candidate.events.push(event);
        },
        settle: terminal => this.settle(candidate, terminal),
      });
      if ("failure" in started) {
        if (!committed && started.failure.outcome === "not_executed") return refuse(started.failure, resumeId);
        this.settle(candidate, started);
        return { execution_id, accepted: false, backend_session_id: candidate.record.backend_session_id, failure: candidate.record.failure };
      }
      candidate.run = started.run;
      if (pending(candidate.record)) candidate.record.dispatch = "running";
      else void started.run.dispose().catch(() => {}).finally(() => this.busy.delete(id));
      return { execution_id, accepted: true, backend_session_id: candidate.record.backend_session_id };
    } catch {
      if (!live) return refuse(routing(Codes.BACKEND_UNAVAILABLE), resumeId);
      const active: Live = live;
      this.settle(active, { failure: lost(false) });
      return { execution_id, accepted: false, backend_session_id: active.record.backend_session_id, failure: active.record.failure };
    } finally {
      if (!candidateHasRun(live)) {
        await probe?.dispose?.().catch(() => {});
        this.busy.delete(id);
      }
    }
  }

  private bind(live: Live, backendId: string) {
    const record = live.record;
    if (!pending(record) || !backendId || backendId.length > 1024 || backendId.startsWith("-") || backendId.includes("\0")) return false;
    if (record.backend_session_id !== undefined) return record.backend_session_id === backendId;
    const next: RecordState = { ...record, backend_session_id: backendId, session_state: "bound" };
    this.journal.save(next);
    live.record = next;
    return true;
  }

  private settle(live: Live, terminal: DriverTerminal) {
    const record = live.record;
    if (!pending(record)) return;
    if ("result" in terminal && record.backend_session_id === undefined) terminal = { failure: lost(live.stopping) };
    const failed = (failure: FailureInput): RecordState => ({ ...record,
      dispatch: failure.outcome === "unknown" ? "unknown" : "failed",
      session_state: failure.outcome === "unknown" ? "unknown" : failure.code === Codes.BACKEND_SESSION_UNAVAILABLE ? "unavailable" : record.session_state,
      failure: backendFailure(this.kind, failure, record.execution_id, record.backend_session_id),
    });
    let next: RecordState = "result" in terminal ? { ...record, dispatch: "completed", result: terminal.result, events: live.events }
      : failed(terminal.failure);
    try { this.journal.save(next); } catch { next = failed(lost(live.stopping)); }
    live.record = next;
    live.finish();
    if (live.run) void live.run.dispose().catch(() => {}).finally(() => this.busy.delete(record.session_id));
    if (next.dispatch !== "unknown") this.live.delete(record.execution_id);
  }

  observe(execution_id: string): ExecutionObservation {
    const live = this.live.get(execution_id);
    let record: RecordState | undefined = live?.record;
    if (!record) { try { record = this.journal.execution(execution_id); } catch { /* fail closed */ } }
    const backend_session_id = record?.backend_session_id;
    const identity = { execution_id, backend_session_id };
    if (record?.dispatch === "completed" && backend_session_id !== undefined && record.result)
      return { ...identity, state: "completed", backend_session_id, backend_session_state: "bound",
        normalized_events: structuredClone(record.events ?? []), final_result: { ...record.result } };
    if (record?.dispatch === "failed" && record.failure)
      return { ...identity, state: "failed", backend_session_state: record.session_state, failure: { ...record.failure } };
    if (live?.record.dispatch === "running") return { ...identity, state: "running", backend_session_state: live.record.session_state };
    return { ...identity, state: "unknown", backend_session_state: "unknown",
      failure: record?.failure ? { ...record.failure } : backendFailure(this.kind, record ? lost(false)
        : { ...lost(false), code: Codes.BACKEND_EXECUTION_UNKNOWN }, execution_id, backend_session_id) };
  }

  async stop(execution_id: string, _reason: string): Promise<StopResult> {
    const live = this.live.get(execution_id);
    const state = () => {
      const observation = this.observe(execution_id);
      if (observation.state === "completed" || observation.state === "failed") {
        if (observation.state === "failed" && observation.failure.code === Codes.TURN_STOPPED)
          return { state: "stopped", execution_id } as const;
        return { state: "already_settled", execution_id, terminal_state: observation.state } as const;
      }
      return { state: "unknown", execution_id, failure: backendFailure(this.kind, lost(true), execution_id, observation.backend_session_id) } as const;
    };
    if (!live?.run || live.record.dispatch !== "running") return state();
    if (!live.stopping) {
      live.stopping = true;
      try { live.run.cancel(); } catch { this.settle(live, { failure: lost(true) }); }
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([live.done, new Promise<void>(resolve => { timer = setTimeout(resolve, this.options.stopGraceMs ?? 10_000); })]);
    } finally { clearTimeout(timer); }
    this.settle(live, { failure: lost(true) });
    return state();
  }
}

export type { FinalResult, NativeCliInspection };
