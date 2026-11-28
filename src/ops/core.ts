import * as store from "../agents/directory-store.ts";
import { isDeepStrictEqual } from "node:util";
import { sessionSwitchKey } from "../agents/session-switch.ts";
import { ConnectionManager } from "../connections/manager.ts";
import { ReadinessService } from "../readiness/service.ts";
import { allocateSessionId, SessionSupervisor } from "../sessions/supervisor.ts";
import { sameSourceFields, sourceOfRevision, type SessionSource } from "../sessions/source.ts";
import type { UsageBounds } from "../sessions/dashboard-usage.ts";
import { StationStore, lint, type StationRef } from "../stations/station-store.ts";
import { StationActivity, stationContext, stationRef, type MemberCredentials, type RevisedDelivery } from "../stations/activity.ts";
import { BoardStore } from "../stations/boards.ts";
import { stationMemberInstructions } from "../stations/member-instructions.ts";
import { StationCueStore, type Cue, type CueDelivery, type CueSkipReason } from "../stations/cues.ts";
import type { WaitOptions } from "./wait.ts";
import { CheckpointFeed, previewLine } from "./station-wait.ts";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { operationDefs, operationNames, nonIdempotent, operationSchema, stationPublishing, dispatchOperation } from "./catalog.ts";
import { DispatchGateService, type DispatchClient, type DispatchTarget } from "../dispatch/gate.ts";
import { dispatchGate } from "../dispatch/settings.ts";
import { fail, OpError } from "./errors.ts";
import { IdempotencyStore } from "./idempotency.ts";
import type { Actor } from "../connections/types.ts";
import { ActivityRegistry } from "../daemon/activity.ts";
import { StationActivityGraph } from "../console/activity.ts";

const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
function samePiSettings(next: any, previous: any) {
  if (!next || !previous || typeof next !== "object" || typeof previous !== "object" || Array.isArray(next) || Array.isArray(previous)) return false;
  if (!Object.hasOwn(next, sessionSwitchKey) && !Object.hasOwn(previous, sessionSwitchKey)) return false;
  const { [sessionSwitchKey]: _next, ...nextPi } = next;
  const { [sessionSwitchKey]: _previous, ...previousPi } = previous;
  return isDeepStrictEqual(nextPi, previousPi);
}
type Rec = (patch: Record<string, unknown>) => void;
type Front = "master" | "human" | "jaxon";
const jaxonOps = new Set([...operationDefs.filter(({ name }) => name.startsWith("agent_") || name.startsWith("station_")).map(({ name }) => name), "connection_list"]);
const memberOps = new Set(["member_context", "board_read", "board_write", "cue"]);
const stationParamOps = new Set(["session_start", "station_get", "station_update", "board_read", "board_write", "board_clear", "session_list"]);
const stationSessionOps = new Set(["session_read", "session_send", "session_reply", "session_interrupt", "session_close", "session_duplicate"]);
const stationColdOps = new Set(["session_start", "session_duplicate", "session_send", "station_update", "board_read", "board_write", "board_clear"]);

/** Single implementation behind MCP, console and JaXon. */
export class OperationsCore {
  readonly admission = new ActivityRegistry();
  connections = new ConnectionManager(this.admission);
  readiness = new ReadinessService(this.connections, this.admission);
  supervisor = new SessionSupervisor(this.connections, this.readiness, this.admission);
  stations = new StationStore();
  activity = new StationActivity(this.stations, () => this.supervisor.allMetadata(), undefined, this.admission);
  boards = new BoardStore(this.activity);
  private readonly dispatchChecks = new DispatchGateService(this.boards, this.supervisor.sessions);
  cues = new StationCueStore(this.activity.root);
  private stationListeners = new Set<(stationId: string) => void>();
  activityGraph = new StationActivityGraph(this);
  onStationChange(listener: (stationId: string) => void) {
    this.stationListeners.add(listener);
    return () => { this.stationListeners.delete(listener); };
  }
  private stationChanged(id: string) { for (const listener of this.stationListeners) listener(id); }

  serviceInfo: (() => any) | null = null;
  private opSequence = 0;
  private begin(name: string) { return this.admission.enter(`op:${name}:${++this.opSequence}`); }
  private idempotency = new IdempotencyStore((id) => this.supervisor.sessions.get(id)?.meta.status ?? "unknown");
  private memberBoardVersions = new Map<string, number>();
  private checkpointFeeds = new Map<string, CheckpointFeed>();
  private cueWaits = new Map<string, Map<string, number>>();

  private cueWaitCycle(from: string, target: string) {
    const seen = new Set<string>();
    const todo = [target];
    while (todo.length) {
      const id = todo.pop()!;
      if (id === from) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const next of this.cueWaits.get(id)?.keys() ?? []) todo.push(next);
    }
    return false;
  }

  private trackCueWait(from: string, target: string, result: Promise<CueDelivery>) {
    let targets = this.cueWaits.get(from);
    if (!targets) this.cueWaits.set(from, targets = new Map());
    targets.set(target, (targets.get(target) ?? 0) + 1);
    const edges = targets;
    return result.finally(() => {
      const count = edges.get(target)! - 1;
      if (count) edges.set(target, count);
      else edges.delete(target);
      if (!edges.size) this.cueWaits.delete(from);
    });
  }

  constructor() {
    this.connections.onConnectionChanged = (id) => this.readiness.onConnectionChanged(id);
    this.activity.onChange = (id) => this.stationChanged(id);
    this.cues.onChange = (id) => this.stationChanged(id);
    this.supervisor.onCueChange = ref => this.stationChanged(ref.station_id);
    this.supervisor.onCueBlocked = (ref, session_id, cue_ids, error_code) =>
      this.cues.event(ref, { session_id, cue_ids, wake: "blocked", error_code, at: Date.now() });
    this.supervisor.onCueWoken = (ref, session_id, cue_ids, woken_turn_id, steered_turn_id) =>
      this.cues.event(ref, { session_id, cue_ids, woken_turn_id, ...(steered_turn_id ? { steered_turn_id } : {}), at: Date.now() });
    this.supervisor.cueWakePaused = () => ["waiting_quiet", "handing_off", "maintenance"].includes(this.serviceInfo?.()?.runtime?.update?.state);
    this.supervisor.admitCueWake = (ref, agent, sessionId) => {
      this.activity.validateAdmittedStart(ref, agent);
      return this.activity.admit(ref, agent, sessionId);
    };
    this.supervisor.beforeMemberLaunch = (ref) => this.activity.launching(ref);
    this.supervisor.onStationStatus = (ref, before, after) => this.activity.statusChanged(ref, before, after);
    this.supervisor.recoverOnStartup();
    // Every finished turn and every blocking/failed transition is reported by the supervisor itself.
    this.supervisor.onCheckpointTurnEnd = (ref, sessionId, agent, status, outcome) =>
      this.publishSessionChange(ref, sessionId, agent, status, outcome, true);
    this.supervisor.onCheckpointStatus = (ref, sessionId, agent, status, outcome) =>
      this.publishSessionChange(ref, sessionId, agent, status, outcome);
  }

  // ---------- checkpoint feed (§16.13.2): station activity and external interventions ----------

  private stationFeed(stationId: string) {
    const key = `station:${stationId}`;
    let feed = this.checkpointFeeds.get(key);
    if (!feed) { feed = new CheckpointFeed(key); this.checkpointFeeds.set(key, feed); }
    return feed;
  }

  private sessionFeed(sessionId: string) {
    const key = `session:${sessionId}`;
    let feed = this.checkpointFeeds.get(key);
    if (!feed) { feed = new CheckpointFeed(key); this.checkpointFeeds.set(key, feed); }
    return feed;
  }

  /** Peer status transitions arrive from the supervisor, which already owns the status machine. */
  private publishSessionChange(ref: StationRef, sessionId: string, agent: string, status: string, outcome?: string, turnEnd = false) {
    this.stationFeed(ref.station_id).publish({ kind: "session_change", sessionId, agent, status,
      ...(outcome ? { last_turn_outcome: outcome } : {}), ...(turnEnd ? { turnEnd: true } : {}) });
  }

  /** The feed a wait observes: the session's Station, or the session itself when it belongs to none. */
  private checkpointFeedFor(sessionId: unknown) {
    if (typeof sessionId !== "string") return undefined;
    const meta = this.supervisor.sessions.get(sessionId)?.meta;
    if (!meta) return undefined;
    return meta.station ? this.stationFeed(meta.station.station_id) : this.sessionFeed(sessionId);
  }

  private publishBoardUpdate(stationId: string, owner: string, version: number, updatedBy: unknown,
    session?: { session_id: string; agent: string }) {
    this.stationFeed(stationId).publish({ kind: "board_update",
      ...(session ? { sessionId: session.session_id, agent: session.agent } : {}),
      board: { owner, version, updated_by: updatedBy } });
  }

  /** A delivered message or control action; `human` marks the console path, which outranks peer activity. */
  private publishIntervention(meta: any, human: boolean, preview?: string) {
    if (!meta) return;
    const feed = meta.station ? this.stationFeed(meta.station.station_id) : this.sessionFeed(meta.session_id);
    // Sanitised here so no caller can leak control characters or long text into a checkpoint payload.
    const line = preview ? previewLine(preview) : "";
    feed.publish({ kind: "external_intervention", sessionId: meta.session_id, agent: meta.agent, human,
      ...(line ? { preview: line } : {}) });
  }

  publicOperationMetadata() {
    return operationDefs.map(({ name, description, schema }) => ({ name, description, schema }));
  }

  private parse(name: string, params: unknown) {
    const def = operationDefs.find((d) => d.name === name);
    if (!def) return params;
    const parsed = operationSchema(def).safeParse(params);
    if (!parsed.success) fail(dispatchOperation(name) || parsed.error.issues.some(issue => issue.path[0] === "session_switch") ? "INVALID_ARGUMENT"
      : stationPublishing(name) ? "STATION_INVALID" : "INVALID_PARAMS",
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "), { issues: parsed.error.issues });
    return parsed.data;
  }

  private counted = <T>(read: () => T): T => {
    const done = this.begin("read");
    try { return read(); } finally { done(); }
  };

  /** Read-only console SSE view; index and Board bodies must come from the same state. */
  stationBoardSnapshot(station: string) {
    return this.counted(() => this.boards.snapshot(this.stations.resolve(station)));
  }

  /** The console starts with a bounded tail and uses the same cursor as MCP for live updates. */
  async consoleSessionRead(sessionId: string, after?: string, atLeaf?: string) {
    const { result } = await this.supervisor.readSession({ session_id: sessionId, after, at_leaf: atLeaf, include_inline_images: false, include_thinking: true }, { counted: this.counted }, true);
    return result;
  }

  consoleCueTurnLeaf(sessionId: string, turnId: string) {
    return this.counted(() => this.supervisor.cueTurnLeaf(sessionId, turnId));
  }

  consoleSessionHistoryBefore(sessionId: string, before: string, atLeaf?: string) {
    return this.counted(() => this.supervisor.consoleHistoryBefore(sessionId, before, atLeaf));
  }

  consoleAgentList() {
    return this.counted(() => store.listPresets().map((agent) => {
      const { dir } = store.current(agent.name, agent.revision);
      const settings = store.settingsOf(dir);
      return { ...agent, ...store.sessionSwitchFields(agent.name, dir), readiness: this.readiness.status(agent.name).readiness,
        model: typeof settings.defaultModel === "string" ? settings.defaultModel : "",
        provider: typeof settings.defaultProvider === "string" ? settings.defaultProvider : "" };
    }));
  }

  consoleUsage(bounds: UsageBounds | null) {
    return this.counted(() => this.supervisor.dashboardUsage(bounds));
  }

  private findStation(station: string) {
    try { return this.stations.resolve(station); }
    catch (error) { if (!(error instanceof OpError) || error.code !== "STATION_NOT_FOUND") throw error; }
  }

  private stationFor(name: string, params: any): StationRef | undefined {
    if (stationParamOps.has(name) && params.station !== undefined) return this.findStation(params.station);
    if (stationSessionOps.has(name)) {
      const id = this.supervisor.sessions.get(params.session_id ?? params.source)?.meta.station?.station_id;
      if (id) return this.findStation(id);
    }
  }

  private stationResult(name: string, result: any, front: Front, ref?: StationRef, cold?: ReturnType<StationActivity['cold']>, claimed?: RevisedDelivery) {
    // Decorate only after successful execution (including idempotency replay).
    // Legacy cached writes may carry an obsolete cold-start context.
    const { station_pending: _, station_context: originalContext, ...base } = result;
    const projection = ref && name === "station_get" ? this.activity.projection(ref) : undefined;
    const pending = ref && front === "master" && name !== "station_get" ? this.activity.pending(ref) : undefined;
    let context = name === "station_get" ? originalContext : undefined;
    if (front === "master" && ref) {
      const revised = (claimed ?? this.activity.claimRevised(ref))?.consume();
      if (revised) context = revised;
      else if (name === "station_get") this.activity.delivered(ref);
      else context = cold?.();
    }
    const status = ref && projection ? this.activity.status(ref, projection) : undefined;
    return { ...base, ...projection, ...status, ...(context ? { station_context: context } : {}),
      ...(pending ? { station_pending: pending } : {}) };
  }

  private async poll(name: "session_read" | "session_list", params: any, front: Front, options: WaitOptions) {
    const start = performance.now();
    const wait = { ...options, counted: this.counted,
      ...(name === "session_read" ? { checkpointFeed: this.checkpointFeedFor(params.session_id) } : {}) };
    try {
      const ref = this.counted(() => name === "session_list" && params.station !== undefined
        ? this.stations.resolve(params.station) : this.stationFor(name, params));
      const reply = name === "session_read" ? await this.supervisor.readSession(params, wait)
        : { result: await this.supervisor.listSessions(ref ? { ...params, station: ref.station_id } : params, wait), images: [] };
      if (ref && name === "session_read" && front === "master") this.activityGraph.recordReports(ref, params.session_id, reply.result);
      const outcome: any = reply.result;
      if (name === "session_read" && params.wait_ms !== undefined && "waited_ms" in outcome) console.log(JSON.stringify({ op: name, wait_ms: params.wait_ms,
        waited_ms: outcome.waited_ms, return_reason: outcome.return_reason }));
      if (!ref) return reply;
      return this.counted(() => {
        const current = this.findStation(ref.station_id);
        let result: any = reply.result;
        if (current && name === "session_list" && "sessions" in result) {
          const roster = new Set(this.activity.roster(current));
          result = { ...result, sessions: result.sessions.map((m: { agent: string }) => ({ ...m, in_roster: roster.has(m.agent) })) };
        }
        return { ...reply, result: this.stationResult(name, result, front, current) };
      });
    } catch (error) {
      if (params.wait_ms !== undefined) console.log(JSON.stringify({ op: name, wait_ms: params.wait_ms,
        waited_ms: Math.round(performance.now() - start), return_reason: options.signal?.aborted ? "canceled" : "error" }));
      throw error;
    }
  }

  /** MCP also returns inline images alongside the shared structured result. */
  async readSession(p: unknown, options: WaitOptions = {}) {
    return this.poll("session_read", this.parse("session_read", p), "master", options);
  }

  async execute(actor: Actor, name: string, params: any = {}, front: Front = actor === "human" ? "human" : "master",
    options: WaitOptions & { dispatchClient?: DispatchClient } = {}): Promise<any> {
    if (front === "human" && actor !== "human") fail("HUMAN_ONLY", name);
    if (front === "jaxon" && name.startsWith("board_")) fail("BOARD_FORBIDDEN", "JaXon cannot access boards", { owner: params?.owner });
    if (front === "jaxon" && !jaxonOps.has(name)) fail("JAXON_OP_FORBIDDEN", name);
    if (!operationNames.has(name)) fail("UNKNOWN_OPERATION", name);
    const humanOnly = new Set(["connection_create", "connection_relogin", "connection_test", "connection_delete", "connection_rename",
      "login_cancel", "agent_resources", "agent_resource_clone", "mcp_server_update", "mcp_auth_set", "login_flow_respond"]);
    if (actor !== "human" && humanOnly.has(name)) fail("HUMAN_ONLY", name);
    // `session_list` is a snapshot; waiting belongs to session_read (PLAN §16.13.1). Checked before the
    // schema strips unknown keys, and thrown as an OpError so the message is not prefixed.
    if (name === "session_list" && params && typeof params === "object")
      for (const retired of ["wait_ms", "wait_any"] as const)
        if (Object.hasOwn(params, retired))
          throw new OpError("INVALID_ARGUMENT",
            "`session_list` returns a snapshot and never waits; wait with `session_read(session_id, after, wait_ms)`",
            { parameter: retired });
    params = this.parse(name, params);
    if (name === "session_duplicate" && params.prompt === undefined &&
        (params.refs !== undefined || params.done_when !== undefined || params.limits !== undefined))
      fail("INVALID_ARGUMENT", "A dispatch envelope requires a prompt");
    if (name === "session_read" || name === "session_list") return (await this.poll(name, params, front, options)).result;
    if (front === "master" && name === "board_write" && params.owner !== undefined && params.owner !== "master")
      fail("BOARD_FORBIDDEN", params.owner, { owner: params.owner });
    if (name === "service_status") return this.dispatch(name, params, () => {}, front);
    const done = this.begin(name);
    let claimed: RevisedDelivery | undefined;
    const claim = front === "master" ? (ref: StationRef) => { claimed ??= this.activity.claimRevised(ref); } : undefined;
    try {
      const requestId = !nonIdempotent.has(name) ? params?.client_request_id : undefined;
      const ref = this.stationFor(name, params);
      const cold = ref && front === "master" && stationColdOps.has(name) ? this.activity.cold(ref) : undefined;
      const execute = async (rec: Rec) => {
        const send = (rendered?: string) => this.dispatch(name, params, rec, front, claim, rendered);
        if (front !== "master" || !dispatchOperation(name) || params.prompt === undefined) return send();
        let target: DispatchTarget;
        if (name === "session_start") {
          target = { agent: params.agent, workspace: params.workspace,
            station: params.station === undefined ? undefined : ref ?? this.stations.resolve(params.station) };
        } else {
          const meta = this.supervisor.sessions.get(params.session_id ?? params.source)?.meta;
          if (!meta || (name === "session_send" && meta.status === "closed")) return send();
          target = { agent: meta.agent, workspace: params.workspace ?? meta.workspace, station: ref ?? meta.station,
            sessionId: name === "session_send" ? params.session_id : undefined };
        }
        return this.dispatchChecks.apply(params, target, name, options.dispatchClient, send);
      };
      const result: any = requestId
        ? await this.idempotency.execute(name, params, execute, front, ref?.station_id)
        : await execute(() => {});
      if (ref && ["session_start", "session_send", "session_reply", "session_interrupt", "session_close"].includes(name)) {
        const meta = name === "session_start" ? undefined : this.supervisor.sessions.get(params.session_id)?.meta;
        const sessionId = name === "session_start" ? result.session_id : params.session_id;
        this.activityGraph.recordDispatch(ref, { op: name as any, agent: name === "session_start" ? params.agent : meta.agent,
          session_id: sessionId,
          turn_id: result.turn_id ?? meta?.active_turn_id ?? undefined, delivery: result.delivery ?? (name === "session_start" ? "started" : undefined),
          source: front === "human" ? "human" : "master" });
      }
      if (!stationParamOps.has(name) && !stationSessionOps.has(name)) return result;
      const id = (requestId ? this.idempotency.stationFor(requestId) : undefined)
        ?? result.station?.station_id ?? result.station_id ?? ref?.station_id;
      const current = id ? this.findStation(id) : undefined;
      return this.stationResult(name, result, front, current, id === ref?.station_id ? cold : undefined, claimed);
    } finally {
      try { claimed?.release(); } finally { done(); }
    }
  }

  async executeMember(credentials: MemberCredentials, name: string, params: any = {}) {
    const done = this.begin(name);
    try {
      const member = this.supervisor.memberIdentity(credentials);
      if (!memberOps.has(name)) fail("MEMBER_OP_FORBIDDEN", name, { op: name });
      const ref = member.station;
      if (name === "member_context") {
        const board = this.boards.own(ref, member.agent);
        this.memberBoardVersions.set(member.session_id, board.version);
        const station = this.activity.effective(ref);
        const master_board = this.boards.read(ref, "master").board!;
        const { cues, dropped } = this.supervisor.consumeCues(member.session_id);
        if (cues.length) {
          const now = Date.now();
          this.cues.event(ref, { session_id: member.session_id, cue_ids: cues.map(cue => cue.cue_id), at: now, delivered_at: now });
        }
        return { station, agent: member.agent, session_id: member.session_id,
          member_instructions: stationMemberInstructions(member.agent), master_board, board, cues, dropped_cues: dropped };
      }
      if (params?.station !== undefined || (name === "board_write" && params?.owner !== undefined && params.owner !== member.agent))
        fail("BOARD_FORBIDDEN", "The board is outside the member's scope", { owner: params?.owner });
      if (name === "cue") return this.sendCue(member, params);
      const parsed: any = this.parse(name, { ...params, station: ref.station_id });
      if (name === "board_read") {
        const result: any = this.boards.read(ref, parsed.owner);
        if (parsed.owner === member.agent) this.memberBoardVersions.set(member.session_id, result.board!.version);
        if (parsed.owner === undefined) result.pending_cues = this.supervisor.pendingCues(member.session_id);
        return result;
      }
      const run = async (rec?: Rec) => {
        const hasPeers = this.activity.members(ref.station_id).some((m) => m.agent === member.agent && m.session_id !== member.session_id);
        const expected = parsed.expected_version ?? (hasPeers ? this.memberBoardVersions.get(member.session_id) ?? -1 : undefined);
        const writer = { kind: "member" as const, session_id: member.session_id };
        const result = this.boards.write(ref, member.agent, parsed.content, writer, expected, rec);
        this.stationChanged(ref.station_id);
        this.supervisor.checkpointBoardWritten(member.session_id);
        this.publishBoardUpdate(ref.station_id, member.agent, result.version, writer, { session_id: member.session_id, agent: member.agent });
        return result;
      };
      const result: any = parsed.client_request_id
        ? await this.idempotency.execute(name, parsed, run, `member:${member.session_id}`) : await run();
      this.memberBoardVersions.set(member.session_id, result.version);
      return { ...result, content: parsed.content };
    } finally { done(); }
  }

  private async sendCue(member: { station: StationRef; session_id: string; agent: string }, params: any) {
    const ref = member.station;
    if (!Array.isArray(params?.to)) fail("CUE_INVALID_TARGET", "to must contain 1-8 targets");
    const targets = [...new Set(params.to)] as string[];
    if (!targets.length || targets.length > 8 || targets.some((target) => typeof target !== "string" || !target))
      fail("CUE_INVALID_TARGET", "to must contain 1-8 nonempty targets");
    if (targets.includes("master")) fail("CUE_INVALID_TARGET", "Write conclusions on the board; the master reads every board", { reason: "master_not_cue_target" });
    if (params.message !== undefined && typeof params.message !== "string") fail("CUE_MESSAGE_INVALID", "message must be a string");
    const raw = params.message as string | undefined;
    if (raw && /[\r\n\u2028\u2029]/.test(raw)) fail("CUE_MESSAGE_INVALID", "message must be one line");
    const message = raw?.replace(/[\p{Cc}\p{Cf}]/gu, "");
    if (message && [...message].length > 100) fail("CUE_MESSAGE_INVALID", "message exceeds 100 Unicode characters");

    const roster = new Set(this.activity.roster(ref));
    const pending = this.activity.pending(ref);
    const knownRoles = new Set([...roster, ...(pending?.join ?? []), ...(pending?.leave ?? [])]);
    const metadata = this.supervisor.allMetadata().filter(m => m.station?.station_id === ref.station_id && m.status !== "closed")
      .sort((a, b) => b.updated_at - a.updated_at || a.session_id.localeCompare(b.session_id));
    const plans: { target: string; sessions: string[] }[] = [];
    const skipped: { target: string; reason: CueSkipReason }[] = [];
    if (targets.every((target) => target === member.session_id)) fail("CUE_SELF", "A cue must reach another member session");
    for (const target of targets) {
      if (roster.has(target)) {
        const sessions = metadata.filter((m) => m.agent === target && m.session_id !== member.session_id).map((m) => m.session_id);
        if (sessions.length) plans.push({ target, sessions });
        else skipped.push({ target, reason: "no_session" });
        continue;
      }
      if (knownRoles.has(target)) { skipped.push({ target, reason: "not_in_roster" }); continue; }
      if (metadata.some((m) => m.session_id === target)) {
        if (target !== member.session_id) plans.push({ target, sessions: [target] });
        continue;
      }
      const existing = this.supervisor.sessions.get(target);
      if (existing ? existing.meta.station?.station_id !== ref.station_id : !target.startsWith("ses_"))
        fail("CUE_INVALID_TARGET", target, { target });
      skipped.push({ target, reason: "not_found" });
    }

    const board = this.boards.own(ref, member.agent);
    // A role nobody could reach is the signal peers need most; publish it before any delivery work
    // that may fail, including the zero-recipient path.
    const from = { agent: member.agent, session_id: member.session_id };
    for (const item of skipped)
      this.stationFeed(ref.station_id).publish({ kind: "cue", sessionId: member.session_id, agent: member.agent,
        cue: { from, to: { agent: item.target }, delivery: "undelivered", reason: item.reason, ...(message ? { message } : {}) } });
    const base = { hop: this.supervisor.cueHop(member.session_id),
      from: { agent: member.agent, session_id: member.session_id }, at: Date.now(),
      ...(message ? { message } : {}), board: { owner: member.agent, version: board.version } };
    for (const { target, reason } of skipped) this.cues.append(ref, { ...base, to: { target }, delivery: "undelivered", reason });
    const hint = skipped.some(({ reason }) => reason === "no_session")
      ? "Write the conclusion on your board so the master can open a session." : undefined;
    // The whole call reports one reason: the shared skip reason, or "mixed" (16.10.1, C16).
    if (!plans.length) {
      const reasons = [...new Set(skipped.map(({ reason }) => reason))];
      fail("CUE_NOT_DELIVERED", hint ?? "No target received the cue",
        { skipped, reason: reasons.length === 1 ? reasons[0] : "mixed" });
    }

    const cueId = `cue_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const cue: Cue = { cue_id: cueId, ...base };
    const recipients = new Set(plans.flatMap(plan => plan.sessions));
    const recipientIds = metadata.map(m => m.session_id).filter(id => recipients.has(id));
    for (const session_id of recipientIds) this.supervisor.enqueueCue(session_id, cue);
    const deliveries = new Map<string, Promise<CueDelivery>>();
    let reserved = 0;
    for (const session_id of recipientIds) {
      const sender = member.session_id;
      const delivery = this.supervisor.triggerCueWake(session_id, reserved < 4, this.cueWaitCycle(sender, session_id), base.hop);
      deliveries.set(session_id, delivery.reserved ? this.trackCueWait(sender, session_id, delivery.result) : delivery.result);
      const { wake, error_code } = this.supervisor.pendingCueSummary(this.supervisor.sessions.get(session_id)!.meta);
      for (const plan of plans) {
        if (!plan.sessions.includes(session_id)) continue;
        this.cues.append(ref, { ...cue, to: { target: plan.target, session_id },
          delivery: "pending",
          ...(wake ? { wake } : {}), ...(error_code ? { error_code } : {}) });
      }
      void delivery.result.then(status => {
        if (status.delivery === "pending" && status.wake && status.wake !== "blocked" && (status.wake !== wake || status.error_code !== error_code)) {
          this.cues.event(ref, { cue_ids: [cueId], session_id, at: Date.now(), wake: status.wake,
            ...(status.error_code ? { error_code: status.error_code } : {}) });
        }
      }).catch(error => console.error("Recording cue delivery", session_id, error));
      if (delivery.reserved) reserved++;
    }
    const delivered_to = await Promise.all(plans.map(async ({ target, sessions }) => ({
      target,
      sessions: await Promise.all(sessions.map(async session_id => ({ session_id, ...await deliveries.get(session_id)! }))),
    })));
    // Peers watching this Station see the cue with its real delivery state; undelivered cues are the
    // high-priority signal (a role nobody could reach), so they carry the reason.
    const cueFeed = this.stationFeed(ref.station_id);
    for (const item of delivered_to) for (const session of item.sessions)
      cueFeed.publish({ kind: "cue", sessionId: member.session_id, agent: member.agent,
        cue: { from, to: { agent: item.target, session_id: session.session_id }, delivery: session.delivery,
          ...("wake" in session && session.wake ? { reason: session.wake } : {}), ...(message ? { message } : {}) } });
    return { cue_ids: [cueId], delivered_to, skipped, ...(hint ? { hint } : {}) };
  }

  /** Selects the sessions of one preset and hands them to the supervisor (§16.14.3). */
  private validateApplySelection(name: string, selection: string[]) {
    const known = new Set([...this.supervisor.sessions.values()].filter((s) => s.meta.agent === name).map((s) => s.meta.session_id));
    const not_of_preset = selection.filter((id) => !known.has(id));
    if (not_of_preset.length)
      fail("INVALID_ARGUMENT", "Every session_id in apply_to_sessions must belong to this preset", { not_of_preset });
  }

  private async applySourceToSessions(name: string, target: SessionSource, selection: "all" | "none" | string[]) {
    const sessions = [...this.supervisor.sessions.values()].filter((s) => s.meta.agent === name);
    let selected: typeof sessions;
    if (selection === "all") selected = sessions.filter((s) => s.meta.status !== "closed");
    else if (selection === "none") selected = [];
    else {
      const byId = new Map(sessions.map((s) => [s.meta.session_id, s]));
      selected = [...new Set(selection)].map((id) => byId.get(id)!);
    }
    selected.sort((a, b) => (a.meta.created_at ?? 0) - (b.meta.created_at ?? 0) || a.meta.session_id.localeCompare(b.meta.session_id, "en"));
    const outcomes = selected.length ? await this.supervisor.applySources(selected.map((s) => s.meta.session_id), target) : [];
    const summary = { switched: 0, recorded: 0, pending: 0, rejected: 0, unchanged: 0 };
    for (const outcome of outcomes) summary[outcome.state]++;
    return { target: { preset_revision: target.preset_revision, provider: target.provider, model: target.model,
      thinking: target.thinking, connection: target.connection },
      results: outcomes.slice(0, 100), summary, ...(outcomes.length > 100 ? { truncated: true } : {}) };
  }

  private async dispatch(name: string, p: any, rec: Rec, front: Front, claimRevised?: (ref: StationRef) => void,
    renderedPrompt?: string): Promise<any> {
    switch (name) {
      case "session_start": {
        if (p.station === undefined) {
          const stations = this.stations.all().filter((s) => s.agents.includes(p.agent)).map(({ station_id, name }) => ({ station_id, name }));
          const result = await this.supervisor.startSession(p, rec, undefined, renderedPrompt);
          return stations.length ? { ...result, station_hint: { stations, advice: "Prefer running this agent in a matching Station." } } : result;
        }
        const ref = this.stations.resolve(p.station);
        const session_id = allocateSessionId();
        // One lock covers the per-role limit and creation; a full role fails before any session exists.
        const admission = this.activity.admitStart(ref, p.agent, session_id, { reportPending: front === "master" });
        try {
          return await this.supervisor.startSession(p, rec, { ref: stationRef(this.activity.frozen(ref) ?? ref), session_id,
            validate: () => this.activity.validateAdmittedStart(ref, p.agent), started: admission.release }, renderedPrompt);
        } catch (error) {
          const created = this.supervisor.sessions.get(session_id);
          if (created && created.meta.status !== "closed") {
            try { await this.supervisor.closeSession(session_id, claimRevised ? () => claimRevised(ref) : undefined); }
            catch (cleanupError) { console.error("Closing failed session start", session_id, cleanupError); }
          }
          this.memberBoardVersions.delete(session_id);
          throw error;
        } finally { admission.release(); }
      }
      case "session_duplicate": {
        const source = this.supervisor.sessions.get(p.source)?.meta;
        if (!source?.station) return this.supervisor.duplicateSession(p.source, p, rec, undefined, renderedPrompt);
        const ref = this.stations.resolve(source.station.station_id);
        const session_id = allocateSessionId();
        const admission = this.activity.admitStart(ref, source.agent, session_id, { reportPending: front === "master" });
        try {
          return await this.supervisor.duplicateSession(p.source, p, rec, {
            ref: stationRef(this.activity.frozen(ref) ?? ref), session_id,
            validate: () => this.activity.validateAdmittedStart(ref, source.agent), started: admission.release,
          }, renderedPrompt);
        } catch (error) {
          this.memberBoardVersions.delete(session_id);
          throw error;
        } finally { admission.release(); }
      }
      case "session_send": {
        const meta = this.supervisor.sessions.get(p.session_id)?.meta;
        const ref = meta?.station;
        const release = ref && meta.status !== "closed" ? this.activity.admit(ref, meta.agent, p.session_id) : undefined;
        // Publish on acceptance: a settle/status callback must not be able to publish first.
        const accepted = () => this.publishIntervention(meta, front === "human", previewLine(p.prompt));
        try { return await this.supervisor.sendToSession(p, rec, release, accepted, renderedPrompt); }
        finally { release?.(); }
      }
      case "session_reply": {
        const accepted = () => this.publishIntervention(this.supervisor.sessions.get(p.session_id)?.meta, front === "human", "session_reply");
        return this.supervisor.replyToSession(p, accepted);
      }
      case "session_interrupt": {
        const accepted = () => this.publishIntervention(this.supervisor.sessions.get(p.session_id)?.meta, front === "human", "session_interrupt");
        return this.supervisor.interruptSession(p, accepted);
      }
      case "session_close": {
        const closed = this.supervisor.sessions.get(p.session_id)?.meta;
        const ref = closed?.station;
        const result = await this.supervisor.closeSession(p.session_id, ref && claimRevised ? () => claimRevised(ref) : undefined);
        this.memberBoardVersions.delete(p.session_id);
        this.checkpointFeeds.delete(`session:${p.session_id}`);
        return result;
      }
      case "station_search": {
        const query = (p.query ?? "").trim().toLowerCase();
        return { stations: this.stations.all().filter((s) => [s.station_id, s.name, s.description, s.station_md].some((text) => text.toLowerCase().includes(query)))
          .map((version) => {
            const { station_id, name, description, agents, revision, duplicated_from } = version;
            const active_members = this.activity.activeMembers(station_id).map(({ agent, session_id, status }) => ({ agent, session_id, status }));
            const { station_pending, ...activation } = this.activity.projection(version, version);
            const status = this.activity.status(version, { ...activation, station_pending });
            return { station_id, name, description, agents, revision, ...(duplicated_from ? { duplicated_from } : {}),
              ...activation, ...status, active_members, has_pending: Boolean(station_pending) };
          }) };
      }
      case "station_get": {
        const ref = this.stations.resolve(p.station);
        const version = this.stations.version(ref, p.revision);
        const frozen = this.activity.frozen(ref);
        const snapshot = frozen && (p.revision === undefined || p.revision === frozen.revision) ? frozen : this.stations.snapshot(version);
        const roster = new Set(frozen?.agents ?? (p.revision === undefined ? version.agents : this.activity.roster(ref)));
        const members = this.activity.members(ref.station_id).map(({ session_id, agent, status }) => ({ session_id, agent, status, in_roster: roster.has(agent) }));
        return { ...version, agents: version.agents.map((agent) => {
          const policy = store.sessionSwitchFields(agent);
          try { return { name: agent, readiness: this.readiness.status(agent).readiness, ...policy }; }
          catch (e) { if (e instanceof OpError && e.code === "PRESET_NOT_FOUND") return { name: agent, readiness: "missing", ...policy }; throw e; }
        }), revisions: this.stations.revisions(ref), members, station_context: stationContext(snapshot, "requested"),
        lint: lint(version.station_md), ...(front === "human" ? { cue_log: this.cues.list(ref) } : {}) };
      }
      case "station_create": {
        const result = this.stations.create(p, (allocated) => rec({ ...allocated }));
        this.boards.ensure(result);
        this.stationChanged(result.station_id);
        return result;
      }
      case "station_duplicate": {
        const sourceRef = this.stations.resolve(p.source);
        const source = this.stations.version(sourceRef, p.from_revision);
        const mapping: Record<string, string> = p.agent_map ?? {};
        for (const role of Object.keys(mapping))
          if (!source.agents.includes(role)) fail("INVALID_ARGUMENT", `Unknown source role: ${role}`, { role });
        const agents = source.agents.map(agent => mapping[agent] ?? agent);
        const include = p.include_boards ?? "none";
        const copies = (include === "none" ? [] : include === "master" ? ["master"] : ["master", ...source.agents])
          .map(owner => ({ owner, target: owner === "master" ? owner : mapping[owner] ?? owner,
            content: this.boards.contentForDuplicate(sourceRef, owner) }));
        const created = this.stations.create({ name: p.name, description: p.description ?? source.description,
          station_md: p.station_md ?? source.station_md, agents,
          duplicated_from: { station_id: source.station_id, revision: source.revision } });
        try {
          this.boards.ensure(created);
          for (const copy of copies) this.boards.write(created, copy.target, copy.content, { kind: "duplicate" });
        } catch (error) {
          this.stations.delete(created);
          this.activity.remove(created);
          this.stationChanged(created.station_id);
          throw error;
        }
        this.stationChanged(created.station_id);
        const result = { ...created, agents, copied_boards: copies.map(copy => copy.target),
          left_in_source: ["sessions", "cues", "activity", "topics", "active_state", "revision_history"],
          duplicated_from: { station_id: source.station_id, revision: source.revision } };
        rec(result);
        return result;
      }
      case "station_update": {
        if (p.description === undefined && p.station_md === undefined && p.agents === undefined && p.from_revision === undefined)
          fail("INVALID_PARAMS", "Specify a description, station_md, agents, or from_revision");
        const ref = this.stations.resolve(p.station);
        this.activity.frozen(ref); // Materialize the old snapshot before publishing a new CURRENT.
        const result = this.stations.update(ref, p, (allocated) => rec({ ...allocated }));
        const takes_effect = this.activity.trySwitch(ref);
        if (takes_effect === "switched") claimRevised?.(ref);
        this.stationChanged(ref.station_id);
        return { ...result, takes_effect };
      }
      case "station_delete": {
        const ref = this.stations.resolve(p.station);
        this.stations.checkRevision(ref, p.expected_rev);
        const sessions = this.activity.inUse(ref.station_id).map(({ session_id, agent, status }) => ({ session_id, agent, status }));
        if (sessions.length) fail("STATION_IN_USE", ref.name, { sessions });
        const result = { deleted: true, station_id: ref.station_id };
        rec(result);
        this.checkpointFeeds.delete(`station:${ref.station_id}`);
        this.stations.delete(ref);
        this.activity.remove(ref);
        this.stationChanged(ref.station_id);
        return result;
      }
      case "board_read": case "board_write": case "board_clear": {
        if (front === "jaxon") fail("BOARD_FORBIDDEN", "JaXon cannot access boards");
        const ref = this.stations.resolve(p.station);
        const writer = { kind: front === "human" ? "human" as const : "master" as const };
        const owner = p.owner ?? "master";
        if (name === "board_read") return this.boards.read(ref, p.owner);
        if (name === "board_clear") {
          const cleared = this.boards.clear(ref, p.owners, writer, rec);
          this.stationChanged(ref.station_id);
          // A clear allocates a new version per board; publish each one so a waiter sees the reset.
          for (const target of cleared.cleared) this.publishBoardUpdate(ref.station_id, target, this.boards.own(ref, target).version, writer);
          return cleared;
        }
        const written = this.boards.write(ref, owner, p.content, writer, p.expected_version, rec);
        this.stationChanged(ref.station_id);
        this.publishBoardUpdate(ref.station_id, owner, written.version, writer);
        return written;
      }
      case "ask_jaxon": return this.supervisor.askJaXon(p, rec);
      case "agent_list": return { agents: store.listPresets().map(agent => {
        const policy = store.sessionSwitchFields(agent.name);
        try { return { ...agent, ...policy, readiness: this.readiness.status(agent.name).readiness }; }
        catch (error) {
          // A revision may disappear between enumeration and projection. A
          // removed preset must not break the list or expose a stale policy.
          if (error instanceof OpError && error.code === "PRESET_NOT_FOUND")
            return { ...agent, ...store.sessionSwitchFields(agent.name), readiness: "missing" };
          throw error;
        }
      }) };
      case "agent_get": return { ...store.getPresetRedacted(p.name), readiness: this.readiness.status(p.name),
        sessions: this.supervisor.sourceOverview(p.name) };
      case "agent_create": {
        const settings: any = {
          ...(p.provider ? { defaultProvider: p.provider } : {}), ...(p.model ? { defaultModel: p.model } : {}),
          defaultThinkingLevel: p.thinking ?? "medium", defaultTools: p.tools ?? ["read", "edit", "write", "bash", "grep", "find", "ls"], quietStartup: true,
        };
        const files: store.Patch = { "settings.json": json(settings), ...(p.files ?? {}) };
        if (p.instructions !== undefined) files["APPEND_SYSTEM.md"] = p.instructions + "\n";
        if (p.connection !== undefined) {
          files["harness.json"] = json({ connection: p.connection });
          const custom = store.revisionForConnection(JSON.parse(files["settings.json"]!), p.connection);
          files["settings.json"] = json(custom.settings);
          if (custom.modelsJson && !files["models.json"]) files["models.json"] = custom.modelsJson;
        }
        const result = await store.createPreset(p.name, files, p.description, p.session_switch);
        return { ...result, readiness: this.readiness.status(p.name).readiness };
      }
      case "agent_duplicate": {
        const result = await store.duplicatePreset(p.source, p.name, p);
        return { ...result, readiness: this.readiness.status(p.name).readiness };
      }
      case "agent_update": {
        const applyTo = p.apply_to_sessions as "all" | "none" | string[] | undefined;
        // Applying an existing revision's source does not publish anything (16.14.3).
        if (p.source_revision !== undefined) {
          if (p.patch !== undefined || p.description !== undefined || p.connection !== undefined ||
              p.from_revision !== undefined || p.session_switch !== undefined)
            fail("INVALID_ARGUMENT", "source_revision cannot be combined with patch, description, connection, from_revision or session_switch",
              { field: "source_revision" });
          const target = sourceOfRevision(p.name, p.source_revision);
          const info = store.getPresetRedacted(p.name, false);
          const switchResult = await this.applySourceToSessions(p.name, target, applyTo ?? "all");
          return { name: p.name, description: info.description, preset_id: info.preset_id, revision: info.revision,
            connection: info.connection, ...store.sessionSwitchFields(p.name), readiness: this.readiness.status(p.name).readiness,
            switch: switchResult };
        }
        // Whole-call validation happens before publishing, so a bad selection changes nothing.
        if (Array.isArray(applyTo)) this.validateApplySelection(p.name, applyTo);
        const files: store.Patch = { ...(p.patch ?? {}) };
        if (!Object.keys(files).length && p.description === undefined && p.connection === undefined && p.from_revision === undefined && p.session_switch === undefined)
          fail("INVALID_PARAMS", "Specify a nonempty patch, description, connection, from_revision, or session_switch");
        const before = sourceOfRevision(p.name);
        if (p.connection !== undefined) files["harness.json"] = json({ connection: p.connection });
        const bound = p.connection !== undefined ? p.connection : store.harnessOf(store.current(p.name).dir).connection;
        if (bound && (p.connection !== undefined || files["settings.json"] || p.patch?.["harness.json"])) {
          const baseSettings = files["settings.json"]
            ? JSON.parse(files["settings.json"]!)
            : store.settingsOf(store.current(p.name, p.from_revision).dir);
          // Policy-only JSON writes must not regenerate a custom provider's models.json.
          const policyOnly = p.connection === undefined && p.patch?.["harness.json"] === undefined && files["settings.json"] &&
            samePiSettings(baseSettings, store.settingsOf(store.current(p.name, p.from_revision).dir));
          if (!policyOnly) {
            const custom = store.revisionForConnection(baseSettings, bound);
            files["settings.json"] = json(custom.settings);
            if (custom.modelsJson && !files["models.json"]) files["models.json"] = custom.modelsJson;
          }
        }
        const result = await store.updatePresetRevision(p.name, files, p.expected_rev, p.description, p.from_revision, p.session_switch);
        const after = sourceOfRevision(p.name, result.revision);
        const selection = applyTo ?? (sameSourceFields(before, after) ? "none" : "all");
        const switchResult = selection === "none" ? undefined
          : await this.applySourceToSessions(p.name, after, selection);
        return { ...result, readiness: this.readiness.status(p.name).readiness, ...(switchResult ? { switch: switchResult } : {}) };
      }
      case "agent_delete": return store.deletePreset(p.name, p.expected_rev);
      case "agent_test": {
        const status = await this.readiness.test(p.name, p.wait_ms);
        // A finished test decides awaiting_ready switches now, not on the next background tick.
        await this.supervisor.settlePendingSourceSwitches(p.name);
        return status;
      }
      case "connection_list": return { connections: this.connections.list() };
      case "service_status": return { ...(this.serviceInfo?.() ?? { console_url: this.connections.consoleUrl, sessions: this.supervisor.sessionCounts() }),
        dispatch_gate: dispatchGate() };
      case "connection_create": return this.connections.startCreate(p);
      case "connection_relogin": return this.connections.startRelogin(p.connection_id, p);
      case "connection_test": return this.connections.checkConnection(p.connection_id);
      case "connection_delete": return this.connections.deleteConnection(p.connection_id);
      case "connection_rename": return this.connections.renameConnection(p.connection_id, p.label);
      case "login_cancel": return this.connections.cancelFlow(p.flow_id);
      case "login_flow_get": return this.connections.getFlow(p.flow_id);
      case "login_flow_respond": return this.connections.respond(p.flow_id, p.prompt_id, p.answer);
      case "agent_resources": return store.resourceInventory(p.name, p.source);
      case "agent_resource_clone": return store.cloneResource(p.name, p.source, p.kind, p.item, p.source_revision, p.expected_rev);
      case "mcp_server_update": return store.updateMcpServer(p);
      case "mcp_auth_set": return store.setMcpAuth(p.name, p.json);
      case "session_screen": return this.supervisor.screen(p.session_id);
      case "usage_summary": return this.usageSummary();
      default: throw new OpError("UNKNOWN_OPERATION", name);
    }
  }

  private usageSummary() {
    const sessions = this.supervisor.allMetadata().map((m) => ({ session_id: m.session_id, agent: m.agent, task_id: m.task_id,
      ...(m.station ? { station: { station_id: m.station.station_id, name: m.station.name, revision: m.station.revision } } : {}),
      status: m.status, ...this.supervisor.usageFor(m.session_id) }));
    const activityUsage = this.activityGraph.topicUsage();
    if (activityUsage.totalTokens > 0) sessions.push({ session_id: "activity-topic", agent: store.JAXON, task_id: "activity-topic", status: "closed", usage: activityUsage });
    const group = (key: (m: typeof sessions[number]) => string, rows = sessions) => {
      const out: Record<string, any> = Object.create(null);
      for (const s of rows) {
        const k = key(s);
        const u = s.usage;
        const item = (out[k] ??= { count: 0, input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0, total_tokens: 0, cost_usd: 0 });
        item.count++;
        item.input += u.input ?? 0;
        item.output += u.output ?? 0;
        item.reasoning += u.reasoning ?? 0;
        item.total_tokens += u.totalTokens ?? u.total_tokens ?? 0;
        item.cache_read += u.cacheRead ?? u.cache_read ?? 0;
        item.cache_write += u.cacheWrite ?? u.cache_write ?? 0;
        item.cost_usd += u.cost?.total ?? 0;
      }
      return Object.entries(out).map(([name, value]) => ({ name, ...value }));
    };
    const stationSessions = sessions.filter((s) => s.station);
    const stationNames = new Map(stationSessions.map((s) => [s.station!.station_id, s.station!.name]));
    const cueSessions = sessions.flatMap(s => s.usage_by_origin ? [{ ...s, usage: s.usage_by_origin.cue }] : []);
    const cueUsage = group(() => "cue", cueSessions).map(({ name: origin, ...stats }) => ({ origin, ...stats }));
    return { sessions, ...(cueUsage.length ? { origins: cueUsage } : {}), tasks: group((s) => s.task_id ?? "(unassigned)"), agents: group((s) => s.agent),
      stations: group((s) => s.station!.station_id, stationSessions).map(({ name, ...stats }) => ({
        station_id: name, name: stationNames.get(name), ...stats,
      })) };
  }
}
