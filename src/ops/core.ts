import * as store from "../agents/directory-store.ts";
import { isDeepStrictEqual } from "node:util";
import { sessionSwitchKey } from "../agents/session-switch.ts";
import { ConnectionManager } from "../connections/manager.ts";
import { ReadinessService } from "../readiness/service.ts";
import { allocateSessionId, SessionSupervisor } from "../sessions/supervisor.ts";
import { sameSourceFields, sourceOfRevision, type SessionSource } from "../sessions/source.ts";
import {
  allowedProceedCodes, continuityGate, continuityLedger, evaluateContinuity, healBlocking, loosened,
  readContinuityConfig, sessionReplaceRequired, windowHighFor, boardObject, fileObject, sessionObject, urlObject,
} from "../sessions/continuity.ts";
import type { UsageBounds } from "../sessions/dashboard-usage.ts";
import { StationStore, lint, type StationRef } from "../stations/station-store.ts";
import { StationActivity, stationContext, stationRef, type MemberCredentials, type RevisedDelivery } from "../stations/activity.ts";
import { BoardStore } from "../stations/boards.ts";
import { CUE_HOP_LIMIT, StationCueStore, cueContextExhausted, cueExhaustedDetail, selectCueSessions,
  type Cue, type CueDelivery, type CueExhaustion, type CueLog, type CueResult, type CueSkip } from "../stations/cues.ts";
import type { WaitOptions } from "./wait.ts";
import { CheckpointFeed, previewLine } from "./station-wait.ts";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { operationDefs, operationNames, nonIdempotent, operationSchema, stationPublishing, dispatchOperation } from "./catalog.ts";
import { DispatchGateService, type DispatchClient, type DispatchTarget } from "../dispatch/gate.ts";
import { dispatchGate, getBlockedTerms } from "../dispatch/settings.ts";
import { blockedInputFields, checkedTextAttachments, rejectBlockedInput } from "../dispatch/blocked-input.ts";
import { blockedTermPolicy, normalizeBlockedTerms, uniqueBlockedWarnings, warnBlockedOutput } from "../dispatch/blocked-terms.ts";
import { ClerkRuntime } from "../clerk/runtime.ts";
import { renderDispatch } from "../dispatch/envelope.ts";
import { fail, OpError } from "./errors.ts";
import { IdempotencyStore } from "./idempotency.ts";
import { initJaXon } from "./init-jaxon.ts";
import type { Actor } from "../connections/types.ts";
import { ActivityRegistry } from "../daemon/activity.ts";
import { StationActivityGraph } from "../console/activity.ts";

const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
const sameBlockedTerms = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((term, i) => term === b[i]);
const isTermsOnlyUpdate = (p: Record<string, unknown>) => p.blocked_terms !== undefined && p.description === undefined &&
  p.station_md === undefined && p.agents === undefined && p.from_revision === undefined;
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
const memberOps = new Set(["board_read", "board_write", "cue"]);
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
  readonly clerk = new ClerkRuntime();
  private readonly dispatchChecks = new DispatchGateService(this.boards, this.supervisor.sessions, this.clerk,
    reason => `${this.connections.consoleUrl}${reason === "auth_required" ? "/connections" : "/settings"}`);
  cues = new StationCueStore(this.activity.root);
  private stationListeners = new Set<(stationId: string) => void>();
  activityGraph = new StationActivityGraph(this);
  onStationChange(listener: (stationId: string) => void) {
    this.stationListeners.add(listener);
    return () => { this.stationListeners.delete(listener); };
  }
  private stationChanged(id: string) {
    this.supervisor.contextChanged(id);
    for (const listener of this.stationListeners) listener(id);
  }

  serviceInfo: (() => any) | null = null;
  private opSequence = 0;
  private begin(name: string) { return this.admission.enter(`op:${name}:${++this.opSequence}`); }
  private idempotency = new IdempotencyStore((id) => this.supervisor.statusOf(id));
  private checkpointFeeds = new Map<string, CheckpointFeed>();
  private cueWaits = new Map<string, Map<string, number>>();
  private activityWatermarks = new Map<string, number>();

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

  private trackCueWait(from: string, target: string, result: Promise<CueResult>) {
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
    this.supervisor.onCueWoken = (ref, session_id, cue_ids, woken_turn_id, steered_turn_id) => {
      const at = Date.now();
      this.cues.event(ref, { session_id, cue_ids, woken_turn_id, ...(steered_turn_id ? { steered_turn_id } : {}), at });
      this.cues.event(ref, { session_id, cue_ids, at, delivered_at: at });
    };
    this.activity.advise = (sessionId) => {
      const session = this.supervisor.sessions.get(sessionId);
      return session ? this.supervisor.adviceOf(session).advice : undefined;
    };
    this.supervisor.cueWakePaused = () => ["waiting_quiet", "handing_off", "maintenance"].includes(this.serviceInfo?.()?.runtime?.update?.state);
    this.supervisor.admitCueWake = (ref, agent, sessionId, reopening) => {
      if (reopening) return this.activity.admitStart(ref, agent, sessionId, { reportPending: true, exclude: [sessionId] }).release;
      this.activity.validateAdmittedStart(ref, agent);
      return this.activity.admit(ref, agent, sessionId);
    };
    this.supervisor.beforeMemberLaunch = (ref) => this.activity.launching(ref);
    this.supervisor.onStationStatus = (ref, before, after) => this.activity.statusChanged(ref, before, after);
    const descriptions = new Map<string, { revision: string; description: string; descriptionVersion: number }>();
    this.supervisor.readContext = (ref, agent, sessionId) => {
      const selected = this.stations.resolve(ref.station_id);
      let previous = descriptions.get(ref.station_id);
      if (previous?.revision !== selected.revision) {
        const version = this.stations.version(selected);
        const description = version.station_md;
        let descriptionVersion = Number(version.revision.slice(4));
        const revisions = this.stations.revisions(ref).filter(revision => Number(revision.slice(4)) < descriptionVersion);
        for (const revision of revisions) {
          if (this.stations.version(ref, revision).station_md !== description) break;
          descriptionVersion = Number(revision.slice(4));
        }
        previous = { revision: selected.revision, description, descriptionVersion };
        descriptions.set(ref.station_id, previous);
      }
      return { ...previous, master: this.boards.own(ref, 'master'),
        own: this.boards.sessionEntry(ref, agent, sessionId) };
    };
    this.supervisor.readContextAck = (...args) => this.boards.selfWriteAck(...args);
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
  private checkpointFeedFor(sessionId: string, ref: StationRef | undefined, front: Front): WaitOptions["checkpointFeed"] {
    if (!this.supervisor.sessions.has(sessionId)) return undefined;
    if (!ref) return this.sessionFeed(sessionId);
    const feed = this.stationFeed(ref.station_id);
    return {
      cursor: () => feed.cursor(),
      subscribe: notify => feed.subscribe(notify),
      since: cursor => {
        let consumed: number | undefined;
        return feed.since(cursor).filter(event => event.kind !== "cue_exhaustion" ||
          (front === "master" && event.journalEnd > (consumed ??= this.cues.masterOffset(ref))));
      },
    };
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
    if (!parsed.success) fail(dispatchOperation(name) || parsed.error.issues.some(issue => ["session_switch", "turn_ids", "blocked_terms"].includes(String(issue.path[0]))) ? "INVALID_ARGUMENT"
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

  private stationEvents(refs: readonly StationRef[]) {
    const station_events = this.cues.takeExhaustions(refs);
    return station_events.length ? { station_events } : {};
  }

  private currentBlockedTerms(ref: StationRef, revision?: string) {
    return this.stations.version(ref, revision).blocked_terms;
  }

  private checkBlockedInput(name: string, params: any, fields: ReturnType<typeof blockedInputFields>, ref?: StationRef) {
    const meta = this.supervisor.sessions.get(params.session_id ?? (name === "session_duplicate" ? params.source : undefined))?.meta;
    if (meta?.agent === store.JAXON) return;
    if (name === "station_duplicate") ref = this.stations.resolve(params.source);
    const list = params.blocked_terms === undefined ? undefined : normalizeBlockedTerms(params.blocked_terms);
    const station = name === "station_duplicate"
      ? [...this.currentBlockedTerms(ref!), ...(list ?? this.currentBlockedTerms(ref!, params.from_revision))]
      : list ?? (ref ? this.currentBlockedTerms(ref, name === "station_update" ? params.from_revision : undefined) : []);
    if (name === "session_start" || name === "session_send") {
      const workspace = name === "session_start" ? params.workspace : meta?.workspace;
      if (workspace && params.attachments?.some((a: any) => a.type === "text_file")) {
        const snapshots = this.supervisor.snapshotTextAttachments(params.attachments, workspace);
        params[checkedTextAttachments] = snapshots;
        for (const [i, { value }] of snapshots) {
          const field = `attachments[${i}]`;
          fields.push([field, value]);
          for (const inline of [params.attachments[i].text, params.attachments[i].content])
            if (typeof inline === "string") fields.push([field, inline]);
        }
      }
    }
    const stationId = ref?.station_id ?? meta?.station?.station_id ?? null;
    rejectBlockedInput(name, stationId, fields, blockedTermPolicy(getBlockedTerms(), stationId, station));
  }

  private warnBoardRead(ref: StationRef, result: { board?: { owner: string; content: string; session_id?: string; sessions?: { session_id: string; content: string }[] }; boards?: { owner: string }[] }) {
    if (result.board?.owner === "master" || result.board?.owner === store.JAXON) return result;
    const terms = blockedTermPolicy(getBlockedTerms(), ref.station_id, this.currentBlockedTerms(ref));
    if (!terms.length) return result;
    const boards: NonNullable<typeof result.board>[] = result.board ? [result.board] : (result.boards ?? []).flatMap(({ owner }) =>
      owner === "master" ? [] : [this.boards.read(ref, owner).board!]);
    const warnings = uniqueBlockedWarnings(boards.flatMap(({ owner, content, session_id, sessions }) =>
      owner === "master" || owner === store.JAXON ? [] :
        (sessions ?? [{ session_id: session_id ?? null, content }]).flatMap(({ session_id, content }) => warnBlockedOutput(
          { session_id, turn_id: null, station_id: ref.station_id, agent: owner }, "board_content", content, terms))));
    return warnings.length ? { ...result, blocked_term_warnings: warnings } : result;
  }

  private stationResult(name: string, result: any, front: Front, ref?: StationRef, cold?: ReturnType<StationActivity['cold']>,
    claimed?: RevisedDelivery, preserveDelivery = false) {
    // Decorate only after successful execution (including idempotency replay).
    // Legacy cached writes may carry an obsolete cold-start context.
    const { station_pending: _, station_context: originalContext, ...base } = result;
    const projection = ref && name === "station_get" ? this.activity.projection(ref) : undefined;
    const pending = ref && front === "master" && name !== "station_get" ? this.activity.pending(ref) : undefined;
    let context = name === "station_get" ? originalContext : undefined;
    if (front === "master" && ref && !preserveDelivery) {
      const revised = (claimed ?? this.activity.claimRevised(ref))?.consume();
      if (revised) context = revised;
      else if (name === "station_get") this.activity.delivered(ref);
      else context = cold?.();
    }
    const status = ref && projection ? this.activity.status(ref, projection) : undefined;
    const events = front === "master" && ref && ["station_get", "board_read", "session_read", "session_list"].includes(name)
      ? this.stationEvents([ref]) : undefined;
    return { ...base, ...projection, ...status, ...events, ...(context ? { station_context: context } : {}),
      ...(pending ? { station_pending: pending } : {}) };
  }

  private activitySummary(meta: any, callerId: string, until: number, cueRows: readonly CueLog[]) {
    const key = `${callerId}\0${meta.session_id}`;
    const previous = this.activityWatermarks.get(key);
    const created = typeof meta.created_at === "number" ? meta.created_at : Date.parse(meta.created_at) || 0;
    const since = previous ?? created;
    const sent = new Map<string, number>();
    const received = new Map<string, number>();
    const sentCues = new Set<string>();
    const inWindow = (at: number) => (previous === undefined ? at >= since : at > since) && at <= until;
    const increment = (counts: Map<string, number>, role: string) => counts.set(role, (counts.get(role) ?? 0) + 1);
    for (const row of cueRows) {
      if (row.delivery === "undelivered" || !inWindow(row.at)) continue;
      if (row.from.session_id === meta.session_id) {
        const targetRole = this.supervisor.sessions.get(row.to.target)?.meta.agent ?? row.to.target;
        const cueKey = `${row.cue_id}\0${targetRole}`;
        if (!sentCues.has(cueKey)) {
          sentCues.add(cueKey);
          increment(sent, targetRole);
        }
      }
      if (row.to.session_id === meta.session_id) increment(received, row.from.agent);
    }
    const segments = this.supervisor.userSegments(meta.session_id).filter(row => {
      const at = Date.parse(row.at);
      if (!inWindow(at)) return false;
      return row.source === "human" ||
        row.source === "master" && typeof row.caller_id === "string" && row.caller_id !== callerId;
    });
    this.activityWatermarks.set(key, until);
    return {
      since: new Date(since).toISOString(), since_kind: previous === undefined ? "start" : "last_poll",
      until: new Date(until).toISOString(),
      cues: {
        sent: [...sent].map(([to, count]) => ({ to, count })),
        received: [...received].map(([from, count]) => ({ from, count })),
      },
      user_segments: {
        count: segments.length, omitted: Math.max(0, segments.length - 20),
        items: segments.slice(-20).map(row => {
          const points = Array.from(row.text);
          return { at: row.at, turn_id: row.turn_id, source: row.source === "human" ? "human" : "other_master",
            text: points.length > 100 ? points.slice(0, 100).join("") + " (truncated to 100)" : row.text };
        }),
      },
    };
  }

  private withActivitySummary(result: any, sessions: any[], callerId: string, until: number) {
    const cueCache = new Map<string, readonly CueLog[]>();
    const summary = (meta: any) => {
      const stationId = meta.station?.station_id;
      if (stationId && !cueCache.has(stationId))
        cueCache.set(stationId, this.cues.list(stationRef(meta.station), Number.MAX_SAFE_INTEGER));
      return this.activitySummary(meta, callerId, until, stationId ? cueCache.get(stationId)! : []);
    };
    if (!Array.isArray(result.sessions)) {
      const meta = sessions[0];
      return meta ? { ...result, activity_summary: summary(meta) } : result;
    }
    const byId = new Map(sessions.map(meta => [meta.session_id, meta]));
    return { ...result, sessions: result.sessions.map((row: any) => {
      const meta = byId.get(row.session_id);
      return meta ? { ...row, activity_summary: summary(meta) } : row;
    }) };
  }

  private async poll(name: "session_read" | "session_list", params: any, front: Front, options: WaitOptions) {
    const start = performance.now();
    try {
      const ref = this.counted(() => name === "session_list" && params.station !== undefined
        ? this.stations.resolve(params.station) : this.stationFor(name, params));
      const wait: WaitOptions = { ...options, counted: this.counted,
        ...(name === "session_read" ? {
          checkpointFeed: this.checkpointFeedFor(params.session_id, ref, front),
          hasPendingStationEvents: ref && front === "master" ? () => this.cues.hasUnreadExhaustions(ref) : undefined,
        } : {}) };
      const reply = name === "session_read" ? await this.supervisor.readSession(params, wait)
        : { result: await this.supervisor.listSessions(ref ? { ...params, station: ref.station_id } : params, wait), images: [] };
      const outcome: any = reply.result;
      const observed = name === "session_read"
        ? [this.supervisor.sessions.get(params.session_id)?.meta].filter(Boolean)
        : outcome.sessions.map((row: any) => this.supervisor.sessions.get(row.session_id)?.meta).filter(Boolean);
      reply.result = this.counted(() => {
        const result = this.withActivitySummary(outcome, observed, options.callerId ?? front,
          name === "session_list" ? outcome.snapshot_at : Date.now());
        const observer = front === "master" ? options.blockedWarningObserver : undefined;
        if (!observer) return result;
        if (!observed.some((meta: any) => meta.agent !== store.JAXON)) return result;
        const global = getBlockedTerms();
        const policies = new Map<string | null, ReturnType<typeof blockedTermPolicy>>();
        const warnings = observed.flatMap((meta: any) => {
          if (meta.agent === store.JAXON) return [];
          const station_id = meta.station?.station_id ?? null;
          let policy = policies.get(station_id);
          if (!policy) {
            const current = station_id ? this.findStation(meta.station.name) : undefined;
            policy = blockedTermPolicy(global, station_id, current?.station_id === station_id && current
              ? this.currentBlockedTerms(current) : []);
            policies.set(station_id, policy);
          }
          const author = { session_id: meta.session_id, agent: meta.agent, station_id };
          const window = this.supervisor.blockedOutputWindow(meta.session_id, name === "session_read" ? outcome.view_leaf_id : undefined);
          return name === "session_read" ? observer.read(author, window.branch, outcome, window.running, policy, params.include_thinking === true)
            : observer.list(author, window.branch, window.active, window.running, window.preview, policy);
        });
        return warnings.length ? { ...result, blocked_term_warnings: warnings } : result;
      });
      if (ref && name === "session_read" && front === "master") this.activityGraph.recordReports(ref, params.session_id, reply.result);
      if (name === "session_read" && params.wait_ms !== undefined && "waited_ms" in outcome) console.log(JSON.stringify({ op: name, wait_ms: params.wait_ms,
        waited_ms: outcome.waited_ms, return_reason: outcome.return_reason }));
      options.signal?.throwIfAborted();
      if (!ref) {
        if (name === "session_list" && front === "master")
          reply.result = this.counted(() => ({ ...reply.result, ...this.stationEvents(this.stations.all()) }));
        return reply;
      }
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
    if (name === "init_jaxon") {
      if (front !== "master" || actor !== "agent") fail("UNKNOWN_OPERATION", name);
      const done = this.begin(name);
      try { return await initJaXon(params, this.connections, this.readiness, this.idempotency); }
      finally { done(); }
    }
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
    if (name === "session_interrupt" && Array.isArray(params?.turn_ids) && params.turn_ids.length === 0)
      fail("INVALID_ARGUMENT", "turn_ids must contain at least one turn_id", { field: "turn_ids" });
    // Continuity and dispatch checks have no bypass switch (0.3 I13): refuse them before parsing strips them.
    if (name === "session_send" || name === "session_start" || name === "session_duplicate")
      for (const forbidden of ["force", "bypass", "skip_check"])
        if (params && Object.hasOwn(params, forbidden)) fail("INVALID_ARGUMENT", `${forbidden} is not a dispatch parameter`, { field: forbidden });
    params = this.parse(name, params);
    const fields = front === "master" ? blockedInputFields(name, params) : [];
    // Keep supplied aliases in the request identity; dispatch uses only the canonical value.
    const identityParams = params;
    if (dispatchOperation(name) && params.text !== undefined) {
      const { text, ...rest } = params;
      params = { ...rest, prompt: rest.prompt ?? text };
    }
    if (name === "session_reply" && (params.text !== undefined || params.reply !== undefined)) {
      const { text, reply, ...rest } = params;
      params = { ...rest, answer: { ...rest.answer, text: rest.answer?.text ?? text ?? reply } };
    }
    if (name === "session_duplicate" && params.prompt === undefined &&
        (params.refs !== undefined || params.done_when !== undefined || params.limits !== undefined || params.user_mandates !== undefined))
      fail("INVALID_ARGUMENT", "A dispatch envelope requires a prompt");
    if (name === "session_send" && params.prompt === undefined &&
        params.promote_turn_id === undefined && params.promote === undefined)
      fail("INVALID_ARGUMENT", "session_send requires prompt unless promote_turn_id is provided");
    if (name === "session_read" || name === "session_list") return (await this.poll(name, params, front, options)).result;
    if (front === "master" && name === "board_write" &&
      (params.session_id !== undefined || (params.owner !== undefined && params.owner !== "master")))
      fail("BOARD_FORBIDDEN", params.owner, { owner: params.owner });
    if (name === "service_status") return this.dispatch(name, params, () => {}, front);
    const done = this.begin(name);
    let claimed: RevisedDelivery | undefined;
    const claim = front === "master" ? (ref: StationRef) => { claimed ??= this.activity.claimRevised(ref); } : undefined;
    try {
      const requestId = !nonIdempotent.has(name) ? params?.client_request_id : undefined;
      const ref = this.stationFor(name, params);
      const hasTextAttachments = (name === "session_start" || name === "session_send") &&
        params.attachments?.some((a: any) => a.type === "text_file");
      const preflight = front === "master" && (fields.length || hasTextAttachments)
        ? () => this.checkBlockedInput(name, params, fields, ref) : undefined;
      const preserveDelivery = name === "station_update" && isTermsOnlyUpdate(params);
      const canDeliverCold = ref && front === "master" && stationColdOps.has(name) && !preserveDelivery;
      let cold: ReturnType<StationActivity["cold"]>;
      const execute = async (rec: Rec) => {
        if (canDeliverCold) cold = this.activity.cold(ref);
        const send = (rendered?: string) => this.dispatch(name, params, rec, front, claim, rendered);
        let target: DispatchTarget | undefined;
        const promoting = name === "session_send" && (params.promote_turn_id !== undefined || params.promote !== undefined);
        if (front === "master" && dispatchOperation(name) && params.prompt !== undefined && !promoting) {
          if (name === "session_start") {
            target = { agent: params.agent, description: "", workspace: params.workspace,
              station: params.station === undefined ? undefined : ref ?? this.stations.resolve(params.station) };
          } else {
            const meta = this.supervisor.sessions.get(params.session_id ?? params.source)?.meta;
            if (meta) {
              target = { agent: meta.agent, description: "", workspace: params.workspace ?? meta.workspace, station: ref ?? meta.station,
                sessionId: name === "session_send" ? params.session_id : undefined };
            }
          }
          if (target) {
            try { target.description = store.getPresetRedacted(target.agent, false).description; }
            catch (error) { if (!(error instanceof OpError) || error.code !== "PRESET_NOT_FOUND") throw error; }
          }
        }
        const result = await (target ? this.dispatchChecks.apply(params, target, name, options.dispatchClient, send) : send());
        const sessionId = result.session_id ?? params.session_id;
        const submittedText = name === "ask_jaxon" && front === "human" ? params.text
          : !promoting && dispatchOperation(name) ? params.prompt : undefined;
        if (typeof sessionId === "string" && typeof submittedText === "string" &&
            typeof result.turn_id === "string" && result.delivery !== "not_delivered") {
          this.supervisor.recordUserSegment(sessionId, {
            at: new Date().toISOString(), turn_id: result.turn_id, source: front === "human" ? "human" : "master",
            caller_id: options.callerId ?? front, text: submittedText,
          });
        }
        const meta = this.supervisor.sessions.get(sessionId)?.meta;
        if (ref && meta && result.delivery !== "not_delivered" &&
            ["session_start", "session_duplicate", "session_send", "session_reply", "session_interrupt", "session_close"].includes(name)) {
          this.activityGraph.recordDispatch(ref, { op: name as any, agent: meta.agent, session_id: sessionId,
            turn_id: result.turn_id ?? (name === "session_interrupt" && params.turn_ids ? undefined : meta.active_turn_id ?? undefined),
            delivery: result.delivery ?? (name === "session_start" || name === "session_duplicate" ? "started" : undefined),
            source: front === "human" ? "human" : "master" });
        }
        return result;
      };
      let result: any = requestId
        ? await this.idempotency.execute(name, identityParams, execute, front, ref?.station_id, preflight)
        : (preflight?.(), await execute(() => {}));
      // A replay may come from an older daemon that attached a dispatch advisory.
      if (dispatchOperation(name) && Object.hasOwn(result, "advisory")) {
        const { advisory: _, ...current } = result;
        result = current;
      }
      if (front === "master" && name === "station_search") {
        options.signal?.throwIfAborted();
        return { ...result, ...this.stationEvents(result.stations) };
      }
      if (!stationParamOps.has(name) && !stationSessionOps.has(name)) return result;
      if (front === "master" && (name === "board_read" || name === "station_get")) options.signal?.throwIfAborted();
      const id = (requestId ? this.idempotency.stationFor(requestId) : undefined)
        ?? result.station?.station_id ?? result.station_id ?? ref?.station_id;
      const current = id ? this.findStation(id) : undefined;
      return this.stationResult(name, result, front, current, id === ref?.station_id ? cold : undefined, claimed, preserveDelivery);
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
      if (params?.station !== undefined || (name === "board_write" &&
        ((params?.session_id !== undefined && params.session_id !== member.session_id) || (params?.owner !== undefined && params.owner !== member.agent))))
        fail("BOARD_FORBIDDEN", "The board is outside the member's scope", { owner: params?.owner });
      if (name === "cue") return this.sendCue(member, params);
      const { tool_call_id, ...publicParams } = params;
      const parsed: any = this.parse(name, { ...publicParams, station: ref.station_id });
      if (name === "board_read") {
        const result = this.boards.read(ref, parsed.owner, parsed.session_id);
        if (result.board) this.supervisor.noteBoardRead(member.session_id, parsed.owner ?? result.board.owner, result.board.version);
        return this.warnBoardRead(this.stations.resolve(ref.name), result);
      }
      const run = async (rec?: Rec) => {
        const writer = { kind: "member" as const, session_id: member.session_id };
        const self = this.supervisor.contextSelfWrite(member.session_id, tool_call_id);
        const result = this.boards.writeSession(ref, member.agent, parsed.content, writer, parsed.expected_version, rec, self);
        this.stationChanged(ref.station_id);
        this.supervisor.checkpointBoardWritten(member.session_id);
        this.publishBoardUpdate(ref.station_id, member.agent, result.version, writer, { session_id: member.session_id, agent: member.agent });
        return result;
      };
      const result: any = parsed.client_request_id
        ? await this.idempotency.execute(name, parsed, run, `member:${member.session_id}`) : await run();
      this.supervisor.noteBoardWrite(member.session_id);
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
    const metadata = this.supervisor.allMetadata().filter(m => m.station?.station_id === ref.station_id && this.supervisor.hasHistory(m.session_id))
      .sort((a, b) => b.updated_at - a.updated_at || a.session_id.localeCompare(b.session_id));
    const plans: { target: string; sessions: string[] }[] = [];
    const skipped: CueSkip[] = [];
    if (targets.every((target) => target === member.session_id)) fail("CUE_SELF", "A cue must reach another member session");
    for (const target of targets) {
      if (roster.has(target)) {
        const siblings = metadata.filter((m) => m.agent === target && m.session_id !== member.session_id).map((m) => m.session_id);
        if (!siblings.length) { skipped.push({ target, reason: "no_session" }); continue; }
        // §16.10.1: the recency gate runs first, then the upper bound inside the surviving candidate set.
        const selection = selectCueSessions(siblings.map((session_id) => this.supervisor.cueFacts(session_id)));
        if (selection.deliverable.length) {
          // §16.10.5: a target that was skipped for a peer in the same phase was not "undelivered".
          const online = selection.deliverable.filter(facts => facts.status !== "closed");
          plans.push({ target, sessions: (online.length ? online : selection.deliverable).map(facts => facts.session_id) });
          continue;
        }
        if (selection.exhausted.length) {
          for (const facts of selection.exhausted)
            skipped.push({ target, session_id: facts.session_id, reason: "context_exhausted", detail: cueExhaustedDetail(facts) });
          continue;
        }
        // Every unclosed session of this role is stale history; a spent context never falls back to it.
        const recent = [...selection.stale].sort((a, b) => b.created_at - a.created_at)[0]!;
        skipped.push({ target, session_id: recent.session_id, reason: "context_exhausted",
          detail: { stale_only: true, session_id: recent.session_id, idle_ms: recent.idle_ms } });
        continue;
      }
      if (knownRoles.has(target)) { skipped.push({ target, reason: "not_in_roster" }); continue; }
      if (metadata.some((m) => m.session_id === target)) {
        if (target !== member.session_id) {
          const facts = this.supervisor.cueFacts(target);
          if (cueContextExhausted(facts))
            skipped.push({ target, session_id: target, reason: "context_exhausted", detail: cueExhaustedDetail(facts) });
          else plans.push({ target, sessions: [target] });
        }
        continue;
      }
      const existing = this.supervisor.sessions.get(target);
      if (existing ? existing.meta.station?.station_id !== ref.station_id : !target.startsWith("ses_"))
        fail("CUE_INVALID_TARGET", target, { target });
      skipped.push({ target, reason: "not_found" });
    }

    const board = this.boards.sessionEntry(ref, member.agent, member.session_id);
    const from = { agent: member.agent, session_id: member.session_id };
    const base = { from, at: Date.now(), hop: this.supervisor.cueHop(member.session_id),
      ...(message ? { message } : {}), board: { owner: member.agent, session_id: member.session_id, version: board.version } };
    const cueId = `cue_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const cue: Cue = { cue_id: cueId, ...base };
    if (base.hop >= CUE_HOP_LIMIT) {
      for (const { target, sessions } of plans.splice(0))
        for (const session_id of sessions) skipped.push({ target, session_id, reason: "hop_limit" });
      for (const [i, item] of skipped.entries())
        if (item.reason === "context_exhausted") skipped[i] = { target: item.target, session_id: item.session_id, reason: "hop_limit" };
    }
    const cueFeed = this.stationFeed(ref.station_id);
    const publishSkipped = ({ target, session_id, reason, error_code, detail }: CueSkip) => {
      const to = { target, ...(session_id ? { session_id } : {}) };
      this.cues.append(ref, { ...base, to, delivery: "undelivered", reason, ...(error_code ? { error_code } : {}),
        ...(detail ? { detail } : {}) });
      if (reason !== "context_exhausted")
        cueFeed.publish({ kind: "cue", sessionId: member.session_id, agent: member.agent,
          cue: { from, to: { agent: target, ...(session_id ? { session_id } : {}) }, ...(session_id ? { session_id } : {}),
            delivery: "undelivered", reason, ...(message ? { message } : {}) } });
    };
    const escalated = new Set<string>();
    const publishExhaustion = (target: string, failures: readonly CueSkip[]) => {
      if (escalated.has(target)) return;
      const { session_id } = failures[0]!;
      const exhausted_sessions = failures.map(item => item.detail ?? { session_id: item.session_id });
      const row: CueExhaustion = { ...cue, kind: "cue_context_exhausted", station_id: ref.station_id,
        to: { target, agent: roster.has(target) ? target : metadata.find(m => m.session_id === target)!.agent,
          ...(session_id ? { session_id } : {}) }, ...(session_id ? { session_id } : {}),
        delivery: "undelivered", reason: "context_exhausted", detail: exhausted_sessions[0]!, exhausted_sessions };
      const journalEnd = this.cues.recordExhaustion(ref, row);
      escalated.add(target);
      cueFeed.publish({ kind: "cue_exhaustion", sessionId: member.session_id, agent: member.agent, journalEnd });
      this.stationChanged(ref.station_id);
    };
    const exhausted = new Map<string, CueSkip[]>();
    for (const item of skipped) {
      if (item.reason !== "context_exhausted") { publishSkipped(item); continue; }
      const failures = exhausted.get(item.target) ?? [];
      failures.push(item);
      exhausted.set(item.target, failures);
    }
    for (const [target, failures] of exhausted) publishExhaustion(target, failures);

    const recipients = new Set(plans.flatMap(plan => plan.sessions));
    const deliveries = new Map<string, Promise<CueResult>>();
    const failed: CueSkip[] = [];
    for (const { session_id } of metadata) {
      if (!recipients.has(session_id)) continue;
      const sender = member.session_id;
      const { waits, result } = this.supervisor.triggerCueWake(session_id, cue, this.cueWaitCycle(sender, session_id));
      const tracked = waits ? this.trackCueWait(sender, session_id, result) : result;
      deliveries.set(session_id, tracked.then(status => {
        for (const { target, sessions } of plans) {
          if (!sessions.includes(session_id)) continue;
          if (!("delivery" in status)) {
            if (status.reason !== "context_exhausted") publishSkipped({ target, session_id, ...status });
            continue;
          }
          this.cues.append(ref, { ...cue, to: { target, session_id }, delivery: status.delivery,
            woken_turn_id: status.turn_id,
            ...("steered_turn_id" in status ? { steered_turn_id: status.steered_turn_id } : {}) });
          cueFeed.publish({ kind: "cue", sessionId: member.session_id, agent: member.agent,
            cue: { from, to: { agent: target, session_id }, delivery: status.delivery, ...(message ? { message } : {}) } });
        }
        return status;
      }));
    }

    const delivered_to = (await Promise.all(plans.map(async ({ target, sessions }) => {
      const resolved = await Promise.all(sessions.map(async session_id => ({ session_id, ...await deliveries.get(session_id)! })));
      const spent = resolved.flatMap(status => !("delivery" in status) && status.reason === "context_exhausted" ? [{ target, ...status }] : []);
      if (spent.length === resolved.length) publishExhaustion(target, spent);
      else for (const item of spent) publishSkipped(item);
      return { target, sessions: resolved };
    }))).flatMap(({ target, sessions }) => {
      const accepted: ({ session_id: string } & CueDelivery)[] = [];
      for (const session of sessions) {
        if ("delivery" in session) accepted.push(session);
        else failed.push({ target, ...session });
      }
      return accepted.length ? [{ target, sessions: accepted }] : [];
    });
    skipped.push(...failed);
    const hint = !escalated.size && skipped.some(({ reason }) => reason === "no_session")
      ? "Write the conclusion on your board so the master can open a session." : undefined;
    const escalation = escalated.size ? { escalated_to_master: [...escalated] } : undefined;
    if (!delivered_to.length) {
      const reasons = [...new Set(skipped.map(({ reason }) => reason))];
      fail("CUE_NOT_DELIVERED", hint ?? "No target received the cue",
        { skipped, reason: reasons.length === 1 ? reasons[0] : "mixed",
          ...(escalation ? { cue_ids: [cueId], ...escalation } : {}), ...(hint ? { hint } : {}) });
    }
    return { cue_ids: [cueId], delivered_to, skipped, ...escalation, ...(hint ? { hint } : {}) };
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
    if (selection === "all") selected = sessions;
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

  // ---------- continuity checkpoint (§22.11) ----------

  /** Validate the three continuity-only parameters; invalid combinations never reach the gate. */
  private continuityOptions(session: any, p: any) {
    const follows = p.follows as string | undefined;
    const proceed = (p.proceed ?? []) as string[];
    const onReplace = p.on_replace as "start_new" | "start_new_close_old" | undefined;
    if (follows !== undefined) this.supervisor.validateFollows(session.meta.session_id, follows);
    if (proceed.some((code) => code === "exhausted" || code === "new_task"))
      fail("INVALID_ARGUMENT", "proceed accepts only unrelated_goal or many_versions",
        { field: "proceed", reason: "proceed_not_allowed" });
    if (onReplace !== undefined && (follows !== undefined || proceed.length))
      fail("INVALID_ARGUMENT", "on_replace cannot be combined with follows or proceed",
        { field: "on_replace", reason: "conflicting_continuity_options" });
    return { follows, proceed, onReplace };
  }

  /** Refs of the accepted dispatch envelope (§25). */
  private dispatchRefs(p: any, meta: any) {
    const refs = Array.isArray(p.refs) ? p.refs : [];
    const out: { object: string; version?: string }[] = [];
    for (const ref of refs) {
      if (typeof ref?.file === "string" && ref.file)
        out.push({ object: fileObject(meta.workspace ?? "/", ref.file), ...(typeof ref.sha256 === "string" ? { version: ref.sha256 } : {}) });
      else if (typeof ref?.board === "string" && ref.board) {
        const [owner, explicit] = String(ref.board).split("@");
        // §22.9.4: an explicit version wins; otherwise the version at dispatch time is recorded.
        let current: unknown;
        if (!explicit && meta.station) {
          try { current = this.boards.own(stationRef(meta.station), owner!)?.version; }
          catch { /* an unknown board is a reference problem, not a continuity one */ }
        }
        const version = explicit ?? (typeof current === "number" && current > 0 ? String(current) : undefined);
        out.push({ object: boardObject(owner!), ...(version ? { version } : {}) });
      } else if (typeof ref?.session === "string" && ref.session)
        out.push({ object: sessionObject(ref.session), ...(typeof ref.leaf === "string" ? { version: ref.leaf } : {}) });
      else if (typeof ref?.url === "string" && ref.url) out.push({ object: urlObject(ref.url) });
    }
    return out;
  }

  /**
   * `session_send` from the master: evaluate the checkpoint, heal or reject (§22.11.3), replace
   * (§22.11.5), then deliver with the `continuity` block of §22.10.
   */
  private async sendWithContinuity(p: any, rec: Rec, front: Front, claimRevised?: (ref: StationRef) => void,
    renderedPrompt?: string) {
    const session = this.supervisor.sessions.get(p.session_id);
    if (!session) return fail("SESSION_NOT_FOUND", p.session_id);
    const meta = session.meta;
    const ref = meta.station ? this.stations.resolve(meta.station.station_id) : undefined;
    if (p.promote_turn_id !== undefined || p.promote !== undefined || front !== "master" || meta.agent === store.JAXON) {
      const release = ref && this.supervisor.statusOf(meta.session_id) !== "closed" ? this.activity.admit(ref, meta.agent, meta.session_id) : undefined;
      const accepted = () => this.publishIntervention(meta, front === "human", previewLine(p.prompt));
      try { return await this.supervisor.sendToSession(p, rec, release, { master: front === "master", accepted, renderedPrompt }); }
      finally { release?.(); }
    }

    const options = this.continuityOptions(session, p);
    const config = readContinuityConfig();
    const tier = this.supervisor.sessionTier(meta.agent);
    const facts = this.supervisor.factsOf(session);
    const work = this.dispatchRefs(p, meta);
    const evaluation = evaluateContinuity({ tier, facts, config, dispatch: {
      follows: options.follows !== undefined, refs: work.map((item) => item.object),
      work: this.supervisor.workObjects(meta.session_id), windowHigh: windowHighFor(tier, facts.load, config),
    } });
    const signals = evaluation.signals.map(({ code, fact }) => ({ code, fact }));
    const summary = { station_id: meta.station?.station_id, agent: meta.agent, session_id: meta.session_id,
      tier, gate: config.gate, advice: evaluation.advice, signals };
    const blocking = meta.station ? evaluation.blocking : [];
    const healing = healBlocking({ blocking, follows: options.follows !== undefined, proceed: options.proceed,
      quotas: this.supervisor.proceedQuotas(meta.session_id), quota: config.proceed_quota });
    const lingering = evaluation.advice === "replace" && meta.status === "idle" &&
      (facts.load.idle_ms ?? 0) > config.linger_ms;
    const check = (via: string) => continuityLedger.record({ kind: "check", ...summary, via,
      follow_chain: facts.load.follow_chain, lingering });

    if (blocking.length && healing.unresolved.length) {
      if (options.onReplace) { check("replace"); return this.replaceSession(session, p, options.onReplace, summary, rec, claimRevised, work, renderedPrompt); }
      if (config.gate === "enforce") {
        check("blocked");
        continuityLedger.record({ kind: "blocked", ...summary, original: { ...p, session_id: meta.session_id } });
        const quotas = this.supervisor.proceedQuotas(meta.session_id);
        const eligible = allowedProceedCodes(blocking.map((signal) => signal.code))
          .filter((code) => (quotas[code] ?? 0) < config.proceed_quota);
        fail("SESSION_REPLACE_REQUIRED", sessionReplaceRequired({ signals: blocking, proceedCodes: eligible }), {
          signals, blocking: blocking.map(({ code, fact }) => ({ code, fact })),
          options: { follows: !blocking.some((signal) => signal.code === "exhausted"), proceed: eligible,
            on_replace: ["start_new", "start_new_close_old"] },
        });
      }
      check("advisory");
      continuityLedger.record({ kind: "healed", ...summary, via: "advisory" });
      return this.finishSend(session, p, rec, ref, { advice: evaluation.advice, signals, via: "advisory" }, [], work, renderedPrompt);
    }

    const via = config.gate === "off" ? "off"
      : config.gate === "advisory" ? "advisory"
      : blocking.length ? (healing.proceed.length ? "proceed" : "follows")
      : (!meta.station && evaluation.advice !== "continue" ? "advisory" : "clear");
    check(via);
    if (blocking.length) continuityLedger.record({ kind: "healed", ...summary, via });
    return this.finishSend(session, p, rec, ref,
      { advice: evaluation.advice, ...(evaluation.advice !== "continue" ? { signals } : {}), via }, healing.proceed, work, renderedPrompt);
  }

  private async finishSend(session: any, p: any, rec: Rec, ref: StationRef | undefined, continuity: any,
    proceed: readonly string[], work: readonly { object: string; version?: string }[], renderedPrompt?: string, human = false) {
    const release = ref && this.supervisor.statusOf(session.meta.session_id) !== "closed" ? this.activity.admit(ref, session.meta.agent, session.meta.session_id) : undefined;
    try {
      const accepted = () => this.publishIntervention(session.meta, human, previewLine(p.prompt));
      const result = await this.supervisor.sendToSession(p, rec, release, { master: true, accepted, renderedPrompt });
      if (result.delivery !== "not_delivered") {
        if (proceed.length) this.supervisor.chargeProceed(session.meta.session_id, proceed);
        if (work.length) this.supervisor.noteDispatchWork(session.meta.session_id, work);
      }
      return { ...result, continuity };
    } finally { release?.(); }
  }

  /** `on_replace` (§22.11.5): the master authorised creating a new session of the same role. */
  private async replaceSession(session: any, p: any, mode: "start_new" | "start_new_close_old", summary: any,
    rec: Rec, claimRevised?: (ref: StationRef) => void, work: readonly { object: string; version?: string }[] = [], renderedPrompt?: string) {
    const meta = session.meta;
    const ref = this.stations.resolve(meta.station.station_id);
    const closeOld = mode === "start_new_close_old" && ["idle", "closed", "failed"].includes(meta.status) && !(meta.queue ?? []).length;
    const session_id = allocateSessionId();
    const admission = this.activity.admitStart(ref, meta.agent, session_id, { reportPending: false,
      exclude: closeOld ? [meta.session_id] : [] });
    let created: any;
    try {
      created = await this.supervisor.startSession({ agent: meta.agent, workspace: meta.workspace, prompt: p.prompt,
        attachments: p.attachments, [checkedTextAttachments]: p[checkedTextAttachments], task_id: meta.task_id ?? undefined }, rec, {
        ref: stationRef(this.activity.frozen(ref) ?? ref), session_id,
        validate: () => this.activity.validateAdmittedStart(ref, meta.agent), started: admission.release,
      }, { master: true, renderedPrompt });
    } catch (error) {
      const partial = this.supervisor.sessions.get(session_id);
      if (partial && partial.meta.status !== "closed") {
        try { await this.supervisor.closeSession(session_id, claimRevised ? () => claimRevised(ref) : undefined); }
        catch (cleanupError) { console.error("Closing failed replacement session", session_id, cleanupError); }
      }
      throw error;
    } finally { admission.release(); }

    if (work.length) this.supervisor.noteDispatchWork(session_id, work);
    let old_closed = false;
    let handoff: any;
    if (closeOld) {
      try {
        await this.supervisor.closeSession(meta.session_id, claimRevised ? () => claimRevised(ref) : undefined);
        old_closed = true;
        handoff = this.handoffFor(session);
      } catch (error) { console.error("Closing the replaced session", meta.session_id, error); }
    }
    continuityLedger.record({ kind: "replaced", ...summary, via: "replace",
      switched_from: meta.session_id, old_closed });
    return {
      ...created, delivery: "started", continuity: { advice: summary.advice, signals: summary.signals, via: "replace" },
      switched_from: meta.session_id, old_closed,
      ...(!old_closed && mode === "start_new_close_old" ? { old_left_open: "busy" } : {}),
      ...(handoff ? { handoff } : {}),
    };
  }

  /** §22.10 `session_close.handoff`: facts only, never a blocker. */
  private handoffFor(session: any) {
    if (!session?.meta) return undefined;
    const facts = this.supervisor.handoffOf(session.meta.session_id);
    let board_version: number | undefined;
    if (session.meta.station) {
      try { board_version = this.boards.sessionEntry(this.stations.resolve(session.meta.station.station_id), session.meta.agent, session.meta.session_id).version; }
      catch { /* board vanished with the Station */ }
    }
    const warning = !facts.board_written_by_session && facts.dispatches >= 1 ? "no_board_write_by_session" : undefined;
    return { board_written_by_session: facts.board_written_by_session,
      ...(board_version !== undefined ? { board_version } : {}), ...(warning ? { warning } : {}) };
  }

  /** The fork's own advice (§22.11.7); the fork's `load` comes from the copied history. */
  private withCopyAdvice(result: any) {
    const copy = this.supervisor.sessions.get(result?.session_id);
    if (!copy) return result;
    const advice = this.supervisor.adviceOf(copy);
    return { ...result, advice: advice.advice };
  }

  /** Record a `session_switch` change; a loosening right after a block is flagged (§22.11.8). */
  private recordTierChange(agent: string, before: any, after: any, front: Front) {
    if (!before || !after || before === after) return;
    const blockedRecently = continuityLedger.read(Date.now() - 10 * 60 * 1000)
      .some((event) => event.kind === "blocked" && event.agent === agent);
    continuityLedger.record({ kind: "tier_change", agent, tier: after, previous_tier: before, actor: front,
      loosened_after_block: loosened(before, after) && blockedRecently });
  }

  /** Console only: deliver a dispatch the continuity gate blocked, recorded as released_by_human (§22.11.8). */
  async releaseContinuityBlock(p: any) {
    const session = this.supervisor.sessions.get(p.session_id);
    if (!session) return fail("SESSION_NOT_FOUND", p.session_id);
    const config = readContinuityConfig();
    const facts = this.supervisor.factsOf(session);
    const tier = this.supervisor.sessionTier(session.meta.agent);
    const evaluation = evaluateContinuity({ tier, facts, config });
    if (evaluation.signals.some((signal) => signal.code === "exhausted"))
      fail("SESSION_REPLACE_REQUIRED", "An exhausted session cannot be released by hand.",
        { session_id: p.session_id, signals: evaluation.signals.filter((signal) => signal.code === "exhausted"),
          options: { on_replace: ["start_new", "start_new_close_old"] } });
    const signals = evaluation.signals.map(({ code, fact }) => ({ code, fact }));
    const ref = session.meta.station ? this.stations.resolve(session.meta.station.station_id) : undefined;
    continuityLedger.record({ kind: "healed", via: "released_by_human", station_id: session.meta.station?.station_id,
      agent: session.meta.agent, session_id: session.meta.session_id, tier, gate: config.gate,
      advice: evaluation.advice, signals, ...(p.blocked_at !== undefined ? { blocked_at: p.blocked_at } : {}) });
    return this.finishSend(session, p, () => {}, ref,
      { advice: evaluation.advice, signals, via: "released_by_human" }, [], this.dispatchRefs(p, session.meta),
      ref ? renderDispatch(p) : undefined, true);
  }

  private async dispatch(name: string, p: any, rec: Rec, front: Front, claimRevised?: (ref: StationRef) => void,
    renderedPrompt?: string): Promise<any> {
    switch (name) {
      case "session_start": {
        if (p.station === undefined) {
          const stations = this.stations.all().filter((s) => s.agents.includes(p.agent)).map(({ station_id, name }) => ({ station_id, name }));
          const result = await this.supervisor.startSession(p, rec, undefined, { master: front === "master", renderedPrompt });
          return stations.length ? { ...result, station_hint: { stations, advice: "Prefer running this agent in a matching Station." } } : result;
        }
        const ref = this.stations.resolve(p.station);
        const session_id = allocateSessionId();
        // One lock covers the per-role limit and creation; a full role fails before any session exists.
        const admission = this.activity.admitStart(ref, p.agent, session_id, { reportPending: front === "master" });
        try {
          return await this.supervisor.startSession(p, rec, { ref: stationRef(this.activity.frozen(ref) ?? ref), session_id,
            validate: () => this.activity.validateAdmittedStart(ref, p.agent), started: admission.release }, { master: front === "master", renderedPrompt });
        } catch (error) {
          const created = this.supervisor.sessions.get(session_id);
          if (created && created.meta.status !== "closed") {
            try { await this.supervisor.closeSession(session_id, claimRevised ? () => claimRevised(ref) : undefined); }
            catch (cleanupError) { console.error("Closing failed session start", session_id, cleanupError); }
          }
          throw error;
        } finally { admission.release(); }
      }
      case "session_duplicate": {
        const sourceSession = this.supervisor.sessions.get(p.source);
        if (sourceSession) {
          // §22.11.7: judge the bytes that are actually copied, so an earlier at_leaf can pass.
          const facts = this.supervisor.forkFacts(sourceSession, p.at_leaf);
          const fork = evaluateContinuity({ tier: this.supervisor.sessionTier(sourceSession.meta.agent), facts });
          const exhausted = fork.signals.find((signal) => signal.code === "exhausted");
          if (exhausted)
            fail("SESSION_REPLACE_REQUIRED", `The forked history is already exhausted: ${exhausted.fact}`, {
              session_id: p.source, signals: [{ code: exhausted.code, fact: exhausted.fact }],
              ...(facts.load.window_pct !== undefined ? { window_pct: Math.round(facts.load.window_pct) } : {}),
              hint: "use an earlier at_leaf",
            });
        }
        const source = this.supervisor.sessions.get(p.source)?.meta;
        if (!source?.station) return this.withCopyAdvice(await this.supervisor.duplicateSession(p.source, p, rec, undefined, { master: front === "master", renderedPrompt }));
        const ref = this.stations.resolve(source.station.station_id);
        const session_id = allocateSessionId();
        const admission = this.activity.admitStart(ref, source.agent, session_id, { reportPending: front === "master" });
        try {
          return this.withCopyAdvice(await this.supervisor.duplicateSession(p.source, p, rec, {
            ref: stationRef(this.activity.frozen(ref) ?? ref), session_id,
            validate: () => this.activity.validateAdmittedStart(ref, source.agent), started: admission.release,
          }, { master: front === "master", renderedPrompt }));
        } finally { admission.release(); }
      }
      case "session_send": return this.sendWithContinuity(p, rec, front, claimRevised, renderedPrompt);
      case "session_reply": {
        const accepted = () => this.publishIntervention(this.supervisor.sessions.get(p.session_id)?.meta, front === "human", "session_reply");
        return this.supervisor.replyToSession(p, accepted);
      }
      case "session_interrupt": {
        const accepted = () => this.publishIntervention(this.supervisor.sessions.get(p.session_id)?.meta, front === "human", "session_interrupt");
        return this.supervisor.interruptSession(p, accepted);
      }
      case "session_close": {
        const session = this.supervisor.sessions.get(p.session_id);
        const ref = session?.meta.station;
        const result = await this.supervisor.closeSession(p.session_id, ref && claimRevised ? () => claimRevised(ref) : undefined);
        this.checkpointFeeds.delete(`session:${p.session_id}`);
        const handoff = this.handoffFor(session);
        return { ...result, ...(handoff ? { handoff } : {}) };
      }
      case "station_search": {
        const query = (p.query ?? "").trim().toLowerCase();
        const matches = this.stations.all().filter((s) => [s.station_id, s.name, s.description, s.station_md].some((text) => text.toLowerCase().includes(query)));
        return { stations: matches.map((version) => {
          const { station_id, name, description, agents, revision, duplicated_from } = version;
          const active_members = this.activity.activeMembers(station_id).map(({ agent, session_id, status }) => ({ agent, session_id, status }));
          const { station_pending, ...activation } = this.activity.projection(version, version);
          const status = this.activity.status(version, { ...activation, station_pending });
          return { station_id, name, description, agents, revision, blocked_terms: version.blocked_terms, ...(duplicated_from ? { duplicated_from } : {}),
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
        const copies = include === "none" ? [] : [{ owner: "master", content: this.boards.contentForDuplicate(sourceRef, "master") }];
        const created = this.stations.create({ name: p.name, description: p.description ?? source.description,
          station_md: p.station_md ?? source.station_md, agents,
          blocked_terms: p.blocked_terms ?? source.blocked_terms,
          duplicated_from: { station_id: source.station_id, revision: source.revision } });
        try {
          this.boards.ensure(created);
          for (const copy of copies) this.boards.write(created, copy.owner, copy.content, { kind: "duplicate" });
        } catch (error) {
          this.stations.delete(created);
          this.activity.remove(created);
          this.stationChanged(created.station_id);
          throw error;
        }
        this.stationChanged(created.station_id);
        const result = { ...created, agents, copied_boards: copies.map(copy => copy.owner),
          left_in_source: ["sessions", "session_boards", "cues", "activity", "topics", "active_state", "revision_history"],
          duplicated_from: { station_id: source.station_id, revision: source.revision } };
        rec(result);
        return result;
      }
      case "station_update": {
        if (p.description === undefined && p.station_md === undefined && p.agents === undefined && p.from_revision === undefined && p.blocked_terms === undefined)
          fail("INVALID_PARAMS", "Specify a description, station_md, agents, blocked_terms, or from_revision");
        const ref = this.stations.resolve(p.station);
        // A pure blocked_terms edit is live on the next call. It must not run the Station
        // switch, which would consume a queued revision notice or close a pending change.
        const termsOnly = isTermsOnlyUpdate(p);
        this.activity.frozen(ref); // Materialize the old snapshot before publishing a new CURRENT.
        const previous = this.stations.version(ref).blocked_terms; // LIVE list before this update, not the from_revision base.
        const result = this.stations.update(ref, p, (allocated) => rec({ ...allocated }));
        const switched = termsOnly ? "now" : this.activity.trySwitch(ref);
        const takes_effect = switched === "no_change" && !sameBlockedTerms(previous, result.blocked_terms) ? "now" : switched;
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
        if (name === "board_read") {
          const result = this.boards.read(ref, p.owner, p.session_id);
          return front === "master" ? this.warnBoardRead(ref, result) : result;
        }
        if (name === "board_clear") {
          const cleared = this.boards.clear(ref, p.owners, writer, rec);
          this.stationChanged(ref.station_id);
          // A clear allocates a new version per board; publish each one so a waiter sees the reset.
          for (const target of cleared.cleared) this.publishBoardUpdate(ref.station_id, target, this.boards.own(ref, target).version, writer);
          return cleared;
        }
        if (front === "human" && p.session_id !== undefined) {
          const entry = this.boards.activeEntry(ref, p.session_id, p.owner);
          const updatedBy = { kind: "human" as const, session_id: entry.session_id };
          const written = this.boards.writeSession(ref, entry.owner, p.content, updatedBy, p.expected_version, rec);
          this.stationChanged(ref.station_id);
          this.publishBoardUpdate(ref.station_id, entry.owner, written.version, updatedBy);
          return written;
        }
        if (owner !== "master" || p.session_id !== undefined) fail("BOARD_FORBIDDEN", owner, { owner });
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
        const tierBefore = p.session_switch !== undefined ? store.sessionSwitchFields(p.name).session_switch : undefined;
        // Applying an existing revision's source does not publish anything (16.14.3).
        if (p.source_revision !== undefined) {
          if (p.patch !== undefined || p.description !== undefined || p.instructions !== undefined || p.connection !== undefined ||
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
        if (p.instructions !== undefined) files["APPEND_SYSTEM.md"] = p.instructions + "\n";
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
        this.recordTierChange(p.name, tierBefore, store.sessionSwitchFields(p.name).session_switch, front);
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
        dispatch_gate: dispatchGate(), dispatch_gate_clerk: this.clerk.status(), continuity_gate: continuityGate(), blocked_terms: getBlockedTerms() };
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
    const gateUsage = this.dispatchChecks.usage();
    if (gateUsage.totalTokens > 0) sessions.push({ session_id: "dispatch-gate", agent: store.JAXON, task_id: "dispatch-gate", status: "closed", usage: gateUsage });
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
