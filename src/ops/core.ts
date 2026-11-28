import * as store from "../agents/directory-store.ts";
import { isDeepStrictEqual } from "node:util";
import { sessionSwitchKey } from "../agents/session-switch.ts";
import { ConnectionManager } from "../connections/manager.ts";
import { ReadinessService } from "../readiness/service.ts";
import { allocateSessionId, CUE_HOP_LIMIT, SessionSupervisor } from "../sessions/supervisor.ts";
import type { UsageBounds } from "../sessions/dashboard-usage.ts";
import { StationStore, lint, type StationRef } from "../stations/station-store.ts";
import { StationActivity, stationContext, stationRef, type MemberCredentials, type RevisedDelivery } from "../stations/activity.ts";
import { BoardStore } from "../stations/boards.ts";
import { stationMemberInstructions } from "../stations/member-instructions.ts";
import { StationCueStore, type Cue, type CueDelivery } from "../stations/cues.ts";
import type { WaitOptions } from "./wait.ts";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { operationDefs, operationNames, nonIdempotent, operationSchema, stationPublishing } from "./catalog.ts";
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
const stationSessionOps = new Set(["session_read", "session_send", "session_reply", "session_interrupt", "session_close"]);
const stationColdOps = new Set(["session_start", "session_send", "station_update", "board_read", "board_write", "board_clear"]);

/** Single implementation behind MCP, console and JaXon. */
export class OperationsCore {
  readonly admission = new ActivityRegistry();
  connections = new ConnectionManager(this.admission);
  readiness = new ReadinessService(this.connections, this.admission);
  supervisor = new SessionSupervisor(this.connections, this.readiness, this.admission);
  stations = new StationStore();
  activity = new StationActivity(this.stations, () => this.supervisor.allMetadata(), undefined, this.admission);
  boards = new BoardStore(this.activity);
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

  constructor() {
    this.connections.onConnectionChanged = (id) => this.readiness.onConnectionChanged(id);
    this.activity.onChange = (id) => this.stationChanged(id);
    this.cues.onChange = (id) => this.stationChanged(id);
    this.supervisor.onCueChange = ref => this.stationChanged(ref.station_id);
    this.supervisor.onCueBlocked = (ref, session_id, cue_ids, error_code) =>
      this.cues.event(ref, { session_id, cue_ids, wake: "blocked", error_code, at: Date.now() });
    this.supervisor.onCueWoken = (ref, session_id, cue_ids, woken_turn_id) =>
      this.cues.event(ref, { session_id, cue_ids, woken_turn_id, at: Date.now() });
    this.supervisor.cueWakePaused = () => ["waiting_quiet", "handing_off", "maintenance"].includes(this.serviceInfo?.()?.runtime?.update?.state);
    this.supervisor.admitCueWake = (ref, agent, sessionId) => {
      this.activity.validateAdmittedStart(ref, agent);
      return this.activity.admit(ref, agent, sessionId);
    };
    this.supervisor.beforeMemberLaunch = (ref) => this.activity.launching(ref);
    this.supervisor.onStationStatus = (ref, before, after) => this.activity.statusChanged(ref, before, after);
    this.supervisor.recoverOnStartup();
  }

  publicOperationMetadata() {
    return operationDefs.map(({ name, description, schema }) => ({ name, description, schema }));
  }

  private parse(name: string, params: unknown) {
    const def = operationDefs.find((d) => d.name === name);
    if (!def) return params;
    const parsed = operationSchema(def).safeParse(params);
    if (!parsed.success) fail(parsed.error.issues.some(issue => issue.path[0] === "session_switch") ? "INVALID_ARGUMENT"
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
      const id = this.supervisor.sessions.get(params.session_id)?.meta.station?.station_id;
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
    const wait = { ...options, counted: this.counted };
    try {
      const ref = this.counted(() => name === "session_list" && params.station !== undefined
        ? this.stations.resolve(params.station) : this.stationFor(name, params));
      const reply = name === "session_read" ? await this.supervisor.readSession(params, wait)
        : { result: await this.supervisor.listSessions(ref ? { ...params, station: ref.station_id } : params, wait), images: [] };
      if (ref && name === "session_read" && front === "master") this.activityGraph.recordReports(ref, params.session_id, reply.result);
      const outcome: any = reply.result;
      if (params.wait_ms !== undefined) {
        if (name === "session_list" && outcome.wait) console.log(JSON.stringify({ op: name, wait_ms: params.wait_ms,
          waited_ms: outcome.wait.waited_ms, return_reason: outcome.wait.result }));
        else if ("waited_ms" in outcome) console.log(JSON.stringify({ op: name, wait_ms: params.wait_ms,
          waited_ms: outcome.waited_ms, return_reason: outcome.return_reason }));
      }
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

  async execute(actor: Actor, name: string, params: any = {}, front: Front = actor === "human" ? "human" : "master", options: WaitOptions = {}): Promise<any> {
    if (front === "human" && actor !== "human") fail("HUMAN_ONLY", name);
    if (front === "jaxon" && name.startsWith("board_")) fail("BOARD_FORBIDDEN", "JaXon cannot access boards", { owner: params?.owner });
    if (front === "jaxon" && !jaxonOps.has(name)) fail("JAXON_OP_FORBIDDEN", name);
    if (!operationNames.has(name)) fail("UNKNOWN_OPERATION", name);
    const humanOnly = new Set(["connection_create", "connection_relogin", "connection_test", "connection_delete", "connection_rename",
      "login_cancel", "agent_resources", "agent_resource_clone", "mcp_server_update", "mcp_auth_set", "login_flow_respond"]);
    if (actor !== "human" && humanOnly.has(name)) fail("HUMAN_ONLY", name);
    params = this.parse(name, params);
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
      const result: any = requestId
        ? await this.idempotency.execute(name, params, (rec) => this.dispatch(name, params, rec, front, claim), front, ref?.station_id)
        : await this.dispatch(name, params, () => {}, front, claim);
      if (ref && ["session_start", "session_send", "session_reply", "session_interrupt", "session_close"].includes(name)) {
        const meta = name === "session_start" ? undefined : this.supervisor.sessions.get(params.session_id)?.meta;
        const sessionId = name === "session_start" ? result.session_id : params.session_id;
        this.activityGraph.recordDispatch(ref, { op: name as any, agent: name === "session_start" ? params.agent : meta.agent,
          session_id: sessionId, seat: name === "session_start" ? result.seat : meta.station.seat ?? true,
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
        return { station, agent: member.agent, session_id: member.session_id, seat: member.seat,
          member_instructions: stationMemberInstructions(member.agent, member.seat), master_board, board, cues, dropped_cues: dropped };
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
        const result = this.boards.write(ref, member.agent, parsed.content, { kind: "member", session_id: member.session_id }, expected, rec);
        this.stationChanged(ref.station_id);
        return result;
      };
      const result: any = parsed.client_request_id
        ? await this.idempotency.execute(name, parsed, run, `member:${member.session_id}`) : await run();
      this.memberBoardVersions.set(member.session_id, result.version);
      return { ...result, content: parsed.content };
    } finally { done(); }
  }

  // Per-role 2/h and per-Station 6/h caps for cue-spawned sessions (16.10.5 item 4).
  private cueSpawnLedger = new Map<string, { roles: Map<string, number[]>; station: number[] }>();
  private cueSpawnAllowed(ref: StationRef, role: string) {
    const now = Date.now();
    const entry = this.cueSpawnLedger.get(ref.station_id) ?? { roles: new Map<string, number[]>(), station: [] };
    for (const [key, times] of entry.roles) entry.roles.set(key, times.filter((at) => at > now - 3_600_000));
    entry.station = entry.station.filter((at) => at > now - 3_600_000);
    this.cueSpawnLedger.set(ref.station_id, entry);
    return (entry.roles.get(role)?.length ?? 0) < 2 && entry.station.length < 6;
  }
  private cueSpawnRecord(ref: StationRef, role: string) {
    const now = Date.now();
    const entry = this.cueSpawnLedger.get(ref.station_id) ?? { roles: new Map<string, number[]>(), station: [] };
    entry.roles.set(role, [...(entry.roles.get(role) ?? []), now]);
    entry.station.push(now);
    this.cueSpawnLedger.set(ref.station_id, entry);
  }
  private cueSpawnBlock(ref: StationRef, role: string, hop: number): { reason: string; error_code?: string } | null {
    if (!this.supervisor.cueConfigEnabled() || !this.supervisor.cueSpawnEnabled()) return { reason: "no_session" };
    if (hop >= CUE_HOP_LIMIT) return { reason: "hop_limit" };
    if (!this.cueSpawnAllowed(ref, role)) return { reason: "spawn_rate_limited" };
    return null;
  }

  private async sendCue(member: { station: StationRef; session_id: string; agent: string; seat: boolean }, params: any) {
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
    // Roles that are known but not effective (e.g. queued to leave) must not spawn.
    const knownRoles = new Set([...roster, ...(pending?.join ?? []), ...(pending?.leave ?? [])]);
    const metadata = this.supervisor.allMetadata().filter(m => m.station?.station_id === ref.station_id && m.status !== "closed")
      .sort((a, b) => Number(b.station.seat ?? true) - Number(a.station.seat ?? true) || b.updated_at - a.updated_at || a.session_id.localeCompare(b.session_id));
    const hop = this.supervisor.cueHop(member.session_id);
    const plans: { target: string; sessions: string[]; spawn: boolean }[] = [];
    const skipped: { target: string; reason: string; error_code?: string }[] = [];
    if (targets.every((target) => target === member.session_id)) fail("CUE_SELF", "A cue must reach another member session");
    for (const target of targets) {
      if (roster.has(target)) {
        const sessions = metadata.filter((m) => m.agent === target && m.session_id !== member.session_id).map((m) => m.session_id);
        if (sessions.length) { plans.push({ target, sessions, spawn: false }); continue; }
        // The sender's own role has no vacancy: it is itself a session of that role.
        if (target === member.agent) { skipped.push({ target, reason: "no_session" }); continue; }
        const blocked = this.cueSpawnBlock(ref, target, hop);
        if (blocked) { skipped.push({ target, ...blocked }); continue; }
        plans.push({ target, sessions: [], spawn: true });
        continue;
      }
      if (knownRoles.has(target)) { skipped.push({ target, reason: "not_in_roster" }); continue; }
      const session = metadata.find((m) => m.session_id === target);
      if (session) {
        if (target === member.session_id) continue;
        plans.push({ target, sessions: [target], spawn: false });
        continue;
      }
      const existing = this.supervisor.sessions.get(target);
      if (existing?.meta.station?.station_id === ref.station_id) { skipped.push({ target, reason: "session_closed" }); continue; }
      if (existing || !/^ses_/.test(target)) fail("CUE_INVALID_TARGET", target, { target });
      skipped.push({ target, reason: "not_found" });
    }

    const board = this.boards.own(ref, member.agent);
    const base = { hop, from: { agent: member.agent, session_id: member.session_id, seat: member.seat }, at: Date.now(),
      ...(message ? { message } : {}), board: { owner: member.agent, version: board.version } };
    const cueId = `cue_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const cue: Cue = { cue_id: cueId, ...base };

    // 16.10.5: a role with no open session gets a fresh seat session whose first turn is the cue wake.
    const spawnedIds = new Set<string>();
    const workspace = this.supervisor.sessions.get(member.session_id)?.meta.workspace;
    for (const plan of plans.filter((p) => p.spawn)) {
      const session_id = allocateSessionId();
      try {
        if (!workspace) throw new OpError("INVALID_WORKSPACE", "The cue sender has no workspace to spawn into");
        this.supervisor.gatePreset(plan.target, "session_start", { agent: plan.target, station: ref.station_id });
        const admission = this.activity.admitStart(ref, plan.target, session_id, { reportPending: false, seat: "claim" });
        try {
          await this.supervisor.createCueSession(plan.target, workspace, { ref, session_id, seat: true,
            validate: () => this.activity.validateAdmittedStart(ref, plan.target), started: () => {} });
        } finally { admission.release(); }
        this.cueSpawnRecord(ref, plan.target);
        plan.sessions = [session_id];
        spawnedIds.add(session_id);
        this.supervisor.enqueueCue(session_id, cue);
      } catch (error) {
        plan.sessions = [];
        skipped.push({ target: plan.target, reason: "spawn_blocked", error_code: (error as { code?: string })?.code ?? "START_FAILED" });
      }
    }

    const recipientIds = [...new Set(plans.flatMap((plan) => plan.sessions))];
    const recipients = metadata.filter((meta) => recipientIds.includes(meta.session_id));
    for (const { session_id } of recipients) this.supervisor.enqueueCue(session_id, cue);
    for (const item of skipped) this.cues.append(ref, { ...cue, to: { target: item.target }, skipped: item.reason,
      ...(item.error_code ? { error_code: item.error_code } : {}) });
    const deliveries = new Map<string, Promise<CueDelivery>>();
    let reserved = 0;
    for (const session_id of recipientIds) {
      const delivery = this.supervisor.triggerCueWake(session_id, reserved < 4);
      deliveries.set(session_id, delivery.result);
      const { wake, error_code } = this.supervisor.pendingCueSummary(this.supervisor.sessions.get(session_id)!.meta);
      for (const plan of plans) {
        if (!plan.sessions.includes(session_id)) continue;
        this.cues.append(ref, { ...cue, to: { target: plan.target, session_id },
          delivery: spawnedIds.has(session_id) ? "spawned" : "pending",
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
    const delivered_to = await Promise.all(plans.filter((plan) => plan.sessions.length).map(async ({ target, sessions }) => ({
      target,
      sessions: await Promise.all(sessions.map(async session_id => {
        const status = await deliveries.get(session_id)!;
        return { session_id, ...status, ...(spawnedIds.has(session_id) ? { delivery: "spawned" } : {}) };
      })),
    })));
    return { cue_ids: recipientIds.length ? [cueId] : [], delivered_to, skipped };
  }

  private async dispatch(name: string, p: any, rec: Rec, front: Front, claimRevised?: (ref: StationRef) => void): Promise<any> {
    switch (name) {
      case "session_start": {
        if (p.station === undefined) {
          if (p.seat !== undefined) fail("INVALID_ARGUMENT", "seat is only valid with station", { seat: p.seat });
          const stations = this.stations.all().filter((s) => s.agents.includes(p.agent)).map(({ station_id, name }) => ({ station_id, name }));
          const result = await this.supervisor.startSession(p, rec);
          return stations.length ? { ...result, station_hint: { stations, advice: "Prefer running this agent in a matching Station." } } : result;
        }
        const ref = this.stations.resolve(p.station);
        const mode = p.seat ?? "claim";
        const session_id = allocateSessionId();
        const seat = mode !== "none";
        const admission = this.activity.admitStart(ref, p.agent, session_id, { reportPending: front === "master", seat: mode });
        let renewedFrom: string | undefined;
        try {
          // Busy renewal fails during admission; every other start gate still precedes the close.
          if (mode === "renew") this.supervisor.prepareStart(p);
          if (admission.renewed) {
            await this.supervisor.closeSession(admission.renewed.session_id, claimRevised ? () => claimRevised(ref) : undefined);
            renewedFrom = admission.renewed.session_id;
            this.memberBoardVersions.delete(renewedFrom);
            rec({ renewed_from: renewedFrom });
          }
          return await this.supervisor.startSession(p, rec, { ref: stationRef(this.activity.frozen(ref) ?? ref), session_id, seat,
            renewedFrom, validate: () => this.activity.validateAdmittedStart(ref, p.agent), started: admission.release });
        } catch (error) {
          const created = this.supervisor.sessions.get(session_id);
          if (created && created.meta.status !== "closed") {
            try { await this.supervisor.closeSession(session_id, claimRevised ? () => claimRevised(ref) : undefined); }
            catch (cleanupError) { console.error("Closing failed session start", session_id, cleanupError); }
          }
          this.memberBoardVersions.delete(session_id);
          if (renewedFrom && error instanceof OpError) error.details.renewed_from ??= renewedFrom;
          else if (renewedFrom) throw new OpError("START_FAILED", error instanceof Error ? error.message : String(error), { renewed_from: renewedFrom });
          throw error;
        } finally { admission.release(); }
      }
      case "session_send": {
        const meta = this.supervisor.sessions.get(p.session_id)?.meta;
        const ref = meta?.station;
        const release = ref && meta.status !== "closed" ? this.activity.admit(ref, meta.agent, p.session_id) : undefined;
        try { return await this.supervisor.sendToSession(p, rec, release); }
        finally { release?.(); }
      }
      case "session_reply": return this.supervisor.replyToSession(p);
      case "session_interrupt": return this.supervisor.interruptSession(p);
      case "session_close": {
        const ref = this.supervisor.sessions.get(p.session_id)?.meta.station;
        const result = await this.supervisor.closeSession(p.session_id, ref && claimRevised ? () => claimRevised(ref) : undefined);
        this.memberBoardVersions.delete(p.session_id);
        return result;
      }
      case "station_search": {
        const query = (p.query ?? "").trim().toLowerCase();
        return { stations: this.stations.all().filter((s) => [s.station_id, s.name, s.description, s.station_md].some((text) => text.toLowerCase().includes(query)))
          .map((version) => {
            const { station_id, name, description, agents, revision } = version;
            const active_members = this.activity.activeMembers(station_id).map(({ agent, session_id, status }) => ({ agent, session_id, status }));
            const { station_pending, ...activation } = this.activity.projection(version, version);
            const status = this.activity.status(version, { ...activation, station_pending });
            return { station_id, name, description, agents, revision, ...activation, ...status, active_members, has_pending: Boolean(station_pending) };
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
        this.stations.delete(ref);
        this.activity.remove(ref);
        this.stationChanged(ref.station_id);
        return result;
      }
      case "board_read": case "board_write": case "board_clear": {
        if (front === "jaxon") fail("BOARD_FORBIDDEN", "JaXon cannot access boards");
        const ref = this.stations.resolve(p.station);
        const writer = { kind: front === "human" ? "human" as const : "master" as const };
        const result = name === "board_read" ? this.boards.read(ref, p.owner)
          : name === "board_clear" ? this.boards.clear(ref, p.owners, writer, rec)
          : this.boards.write(ref, p.owner ?? "master", p.content, writer, p.expected_version, rec);
        if (name !== "board_read") this.stationChanged(ref.station_id);
        return result;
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
      case "agent_get": return { ...store.getPresetRedacted(p.name), readiness: this.readiness.status(p.name) };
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
        const files: store.Patch = { ...(p.patch ?? {}) };
        if (!Object.keys(files).length && p.description === undefined && p.connection === undefined && p.from_revision === undefined && p.session_switch === undefined)
          fail("INVALID_PARAMS", "Specify a nonempty patch, description, connection, from_revision, or session_switch");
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
        return { ...result, readiness: this.readiness.status(p.name).readiness };
      }
      case "agent_delete": return store.deletePreset(p.name, p.expected_rev);
      case "agent_test": return this.readiness.test(p.name, p.wait_ms);
      case "connection_list": return { connections: this.connections.list() };
      case "service_status": return this.serviceInfo?.() ?? { console_url: this.connections.consoleUrl, sessions: this.supervisor.sessionCounts() };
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
