import { FREEZE_MEMBER_CONTEXT } from "../stations/context-blocks.ts";
import * as path from "node:path";
import { z } from "zod";
import { enforceReview, PromptReview, withReviewWarning, type ReviewCandidate } from "../clerk/prompt-review.ts";
import type { PromptReviewSettings } from "../stations/prompt-review-policy.ts";
import type { CoordinationReservation } from "../stations/coordination.ts";
import { attachmentPrincipal, attachmentRequestIdentity, forwardedHumanMedia } from "../sessions/attachments.ts";
import * as store from "../agents/directory-store.ts";
import { ExecutionDiagnostics } from "../latency/execution.ts";
import { isDeepStrictEqual } from "node:util";
import { sessionSwitchKey } from "../agents/session-switch.ts";
import { ConnectionManager } from "../connections/manager.ts";
import { nativeModelCatalog } from "../native-cli/model-catalog.ts";
import { ReadinessService } from "../readiness/service.ts";
import { allocateSessionId, SessionSupervisor } from "../sessions/supervisor.ts";
import { withArchiveReads } from "../sessions/archive.ts";
import { readSourceLayer, sameSourceFields, sourceOfRevision, type SessionSource } from "../sessions/source.ts";
import {
  allowedProceedCodes, continuityGate, continuityLedger, evaluateContinuity, loosened,
  readContinuityConfig, windowHighFor, boardObject, fileObject, sessionObject, urlObject,
} from "../sessions/continuity.ts";
import type { UsageBounds } from "../sessions/dashboard-usage.ts";
import { StationStore, lint, type StationRef, type StationVersion } from "../stations/station-store.ts";
import { StationActivity, stationContext, stationRef, type MemberCredentials, type RevisedDelivery } from "../stations/activity.ts";
import { BoardStore } from "../stations/boards.ts";
import { StationCueStore, cueContextExhausted, cueExhaustedDetail,
  type Cue, type CueDelivery, type CueExhaustion, type CueLog, type CueResult, type CueSkip } from "../stations/cues.ts";
import { canonicalCueWorkspace, cueNewKey, parseCueTarget, usableCueWorkspace, type ParsedCueTarget } from "../stations/cue-targets.ts";
import type { WaitOptions } from "./wait.ts";
import { CheckpointFeed, previewLine } from "./station-wait.ts";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { operationDefs, operationNames, nonIdempotent, operationSchema, stationPublishing, dispatchOperation, memberAbortSchema, type ReplacementMode } from "./catalog.ts";
import { DispatchGateService, type DispatchClient, type DispatchTarget } from "../dispatch/gate.ts";
import { checkReferences } from "../dispatch/references.ts";
import { getBlockedTerms } from "../dispatch/settings.ts";
import { blockedInputFields, checkedTextAttachments, rejectBlockedInput } from "../dispatch/blocked-input.ts";
import { blockedTermPolicy, normalizeBlockedTerms, uniqueBlockedWarnings, warnBlockedOutput } from "../dispatch/blocked-terms.ts";
import { ClerkRuntime } from "../clerk/runtime.ts";
import { mandateHumanMedia, mandateSourceInvalid, renderDispatch, verifiedMandateQuestions, type DispatchInput, type QuestionAuthor, type UserMandate } from "../dispatch/envelope.ts";
import { fail, OpError } from "./errors.ts";
import { IdempotencyStore } from "./idempotency.ts";
import { parseRetiredDispatch } from "./retired-dispatch.ts";
import { initJaXon } from "./init-jaxon.ts";
import type { Actor } from "../connections/types.ts";
import { ActivityRegistry } from "../daemon/activity.ts";
import { StationActivityGraph } from "../console/activity.ts";
import type { ObservationOp } from "../stations/observations.ts";
import { newObservationRequest } from "./observation-request.ts";

import { PromiseAuthority, promiseRequired, type JaXonCaller, type PromiseCommit, type PromiseIdentity, type PromiseSnapshot } from "./promise.ts";
import { changesPreset, requirePromiseScope, separatePromise } from "./promise-scope.ts";

interface PromisePolicy {
  snapshot: (identity: PromiseIdentity, scope: string) => PromiseSnapshot | undefined;
  canReadStation: (identity: PromiseIdentity, stationId: string) => boolean;
}
const promisedCommitOps = new Set(["station_create", "station_update", "station_delete", "station_duplicate", "board_write", "agent_create", "agent_duplicate", "agent_update", "session_close", "session_send", "agent_test", "session_abort_resolve", "agent_delete", "session_start", "session_duplicate", "session_interrupt", "board_clear", "session_reply"]);
type OperationOptions = WaitOptions & PromptFront & { dispatchClient?: DispatchClient; promiseCommit?: PromiseCommit; promiseScope?: string; promiseConnectionSignal?: AbortSignal; jaxonCaller?: JaXonCaller };

const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
const sameBlockedTerms = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((term, i) => term === b[i]);
const isLiveOnlyUpdate = (p: Record<string, unknown>) => (p.blocked_terms !== undefined || p.coordination !== undefined || p.prompt_review !== undefined) && p.description === undefined &&
  p.station_md === undefined && p.agents === undefined && p.local_prompts === undefined && p.from_revision === undefined;
function samePiSettings(next: any, previous: any) {
  if (!next || !previous || typeof next !== "object" || typeof previous !== "object" || Array.isArray(next) || Array.isArray(previous)) return false;
  if (!Object.hasOwn(next, sessionSwitchKey) && !Object.hasOwn(previous, sessionSwitchKey)) return false;
  const { [sessionSwitchKey]: _next, ...nextPi } = next;
  const { [sessionSwitchKey]: _previous, ...previousPi } = previous;
  return isDeepStrictEqual(nextPi, previousPi);
}
type Rec = (patch: Record<string, unknown>) => void;
type PendingCueNew = {
  key: string;
  ref: StationRef;
  agent: string;
  workspace: string;
  session_id: string;
  phase: "reserved" | "staged";
  prepare: Promise<unknown | null>;
  barrier: Promise<void>;
  settled: boolean;
  settle: () => void;
  release: () => void;
};
type PromptFront = { signal?: AbortSignal; consoleBrowser?: boolean };
type Front = "master" | "human" | "jaxon";
const jaxonOps = new Set([...operationDefs.filter(({ name }) => name.startsWith("agent_") || name.startsWith("station_")).map(({ name }) => name), "connection_list"]);
const memberOps = new Set(["board_read", "board_write", "cue", "abort"]);
const stationParamOps = new Set(["session_start", "station_get", "station_update", "board_read", "board_write", "board_clear", "session_list"]);
const stationSessionOps = new Set(["session_read", "session_send", "session_reply", "session_interrupt", "session_close", "session_duplicate"]);
const stationColdOps = new Set(["session_start", "session_duplicate", "session_send", "station_update", "board_read", "board_write", "board_clear"]);

/** Single implementation behind MCP, console and JaXon. */
export class OperationsCore {
  readonly admission = new ActivityRegistry();
  readonly executions = new ExecutionDiagnostics();
  connections = new ConnectionManager(this.admission);
  readiness = new ReadinessService(this.connections, this.admission);
  supervisor = new SessionSupervisor(this.connections, this.readiness, this.admission, this.executions);
  stations = new StationStore();
  activity = new StationActivity(this.stations, () => this.supervisor.allMetadata(), undefined, this.admission);
  boards = new BoardStore(this.activity);
  readonly clerk = new ClerkRuntime(this.executions);
  private readonly promptReview = new PromptReview(this.clerk, path.join(this.activity.root, "prompt-review"));
  private readonly dispatchChecks = new DispatchGateService(this.boards, this.supervisor.sessions, this.clerk);
  cues = new StationCueStore(this.activity.root);
  private stationListeners = new Set<(stationId: string) => void>();
  activityGraph = new StationActivityGraph(this);
  onStationChange(listener: (stationId: string) => void) {
    this.stationListeners.add(listener);
    return () => { this.stationListeners.delete(listener); };
  }
  private stationChanged(id: string) {
    for (const listener of this.stationListeners) listener(id);
  }

  serviceInfo: (() => any) | null = null;
  private opSequence = 0;
  private begin(name: string) { return this.admission.enter(`op:${name}:${++this.opSequence}`); }
  private idempotency = new IdempotencyStore((id) => this.supervisor.statusOf(id));
  private checkpointFeeds = new Map<string, CheckpointFeed>();
  private cueWaits = new Map<string, Map<string, number>>();
  private pendingCueNew = new Map<string, PendingCueNew>();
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
    this.supervisor.onActivityStateChanged = ref => this.activityGraph.notify(ref.station_id);
    this.supervisor.onActivityDispatch = (ref, agent, session_id, turn_id, delivery) => {
      this.activityGraph.recordDispatch(ref, { op: "session_send", agent, session_id, turn_id, delivery, source: "master" });
    };
    this.supervisor.onActivityStart = (...event) => this.activityGraph.recordDispatchStart(...event);
    this.supervisor.onCueWoken = (ref, session_id, commit) => {
      const session = this.supervisor.sessions.get(session_id)?.meta;
      const now = Date.now();
      if (commit.new_session && session) this.cues.ensureCreation(ref, {
        kind: "session_created", origin: "cue_new", session_id, agent: session.agent,
        workspace: session.workspace, at: now,
      });
      for (const row of commit.cues) this.cues.ensureDelivery(ref, { ...row,
        delivery: commit.delivery, woken_turn_id: commit.turn_id,
        ...(commit.steered_turn_id ? { steered_turn_id: commit.steered_turn_id } : {}) });
      const cue_ids = [...new Set(commit.cues.map(row => row.cue_id))];
      this.cues.event(ref, { session_id, cue_ids, woken_turn_id: commit.turn_id,
        ...(commit.steered_turn_id ? { steered_turn_id: commit.steered_turn_id } : {}), at: now });
      this.cues.event(ref, { session_id, cue_ids, delivered_at: now, at: now });
      if (commit.delivery === "woken") {
        for (const row of commit.cues) this.activityGraph.recordCueStart(ref, session_id, commit.turn_id, row.from.agent, row.to.agent, now);
      }
    };
    this.activity.advise = (sessionId) => {
      if (continuityGate() === "off") return undefined;
      const session = this.supervisor.sessions.get(sessionId);
      return session ? this.supervisor.adviceOf(session).advice : undefined;
    };
    this.supervisor.cueWakePaused = () => ["waiting_quiet", "handing_off", "maintenance"].includes(this.serviceInfo?.()?.runtime?.update?.state);
    this.supervisor.admitCueWake = async (ref, agent, sessionId, reopening, skipPendingBarrier) => {
      const pending = this.pendingCueNew.get(cueNewKey(ref.station_id, agent));
      if (pending?.session_id === sessionId) {
        this.activity.validateAdmittedStart(ref, agent);
        return () => {};
      }
      if (reopening && !skipPendingBarrier) await this.waitForPendingCueNew(ref, agent);
      if (reopening) return this.activity.admitStart(ref, agent, sessionId, { reportPending: true, exclude: [sessionId] }).release;
      this.activity.validateAdmittedStart(ref, agent);
      return this.activity.admit(ref, agent, sessionId);
    };
    this.supervisor.beforeMemberLaunch = (ref) => this.activity.launching(ref);
    this.supervisor.onStationStatus = (ref, before, after) => this.activity.statusChanged(ref, before, after);
    const descriptions = new Map<string, { current: string; revision: string; description: string; descriptionVersion: number; coordination: CoordinationReservation }>();
    this.supervisor.readContext = (ref, agent, sessionId) => {
      const selected = this.stations.resolve(ref.station_id);
      let previous = descriptions.get(ref.station_id);
      if (previous?.current !== selected.revision) {
        const version = this.stations.version(selected);
        const description = version.station_md;
        let descriptionVersion = Number(version.revision.slice(4));
        const revisions = this.stations.revisions(ref).filter(revision => Number(revision.slice(4)) < descriptionVersion);
        for (const revision of revisions) {
          if (this.stations.version(ref, revision).station_md !== description) break;
          descriptionVersion = Number(revision.slice(4));
        }
        previous = { current: selected.revision, revision: selected.revision, description, descriptionVersion,
          coordination: { version: version.coordination_version, settings: version.coordination } };
        descriptions.set(ref.station_id, previous);
      }
      return { ...previous, master: this.boards.own(ref, 'master'),
        own: this.boards.sessionEntry(ref, agent, sessionId) };
    };
    this.supervisor.readLocalPrompt = (ref, agent) => {
      const prompts = this.stations.version(ref).local_prompts;
      return Object.hasOwn(prompts, agent) ? prompts[agent]?.content : undefined;
    };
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
    if (!parsed.success) fail(name === "agent_create" || name === "agent_duplicate" || dispatchOperation(name) || name === "session_read" || parsed.error.issues.some(issue => ["session_switch", "turn_ids", "blocked_terms"].includes(String(issue.path[0]))) ? "INVALID_ARGUMENT"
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
    return this.counted(() => this.boards.snapshot(this.stations.resolve(station)).map(board => ({ ...board,
      sessions: board.sessions.map(session => ({ ...session,
        ...this.supervisor.consoleBoardSession(session.session_id), topic: this.activityGraph.boardTopic(session.session_id),
      })),
    })));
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

  private validateNativeBinding(id?: string | null) {
    if (!id) return;
    const native = this.connections.getNative(id);
    if (native && (!native.enabled || !native.terms_confirmed || native.native_cli.check_state !== "ready"))
      fail("BACKEND_UNAVAILABLE", "", { connection_id: id, reason_code: native.native_cli.reason_code ?? "connection_not_ready",
        console_url: `${this.connections.consoleUrl}/connections?connection=${encodeURIComponent(id)}#${encodeURIComponent(id)}` });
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

  private checkMandateQuestions(mandates: UserMandate[], trustedMaster: boolean, stationId?: string) {
    const invalid = () => fail("INVALID_ARGUMENT", "The question source could not be established",
      { reason: "mandate_question_source_invalid" });
    return mandates.map((item): QuestionAuthor | null => {
      if (typeof item === "string" || "text" in item) return null;
      if (item.source_ref.type === "caller_asserted") return trustedMaster ? null : invalid();
      return this.supervisor.resolveMandateQuestion(item.source_ref, item.question, stationId) ?? invalid();
    });
  }

  private checkBlockedInput(name: string, params: any, fields: ReturnType<typeof blockedInputFields>, ref?: StationRef) {
    const meta = this.supervisor.sessions.get(params.session_id ?? (name === "session_duplicate" ? params.source : undefined))?.meta;
    if (meta?.agent === store.JAXON) return;
    if (name === "station_duplicate") ref = this.stations.resolve(params.source);
    const list = params.blocked_terms === undefined ? undefined : normalizeBlockedTerms(params.blocked_terms);
    const station = name === "station_duplicate"
      ? [...this.currentBlockedTerms(ref!), ...(list ?? this.currentBlockedTerms(ref!, params.from_revision))]
      : list ?? (ref ? this.currentBlockedTerms(ref, name === "station_update" ? params.from_revision : undefined) : []);
    if (dispatchOperation(name)) {
      const workspace = name === "session_send" ? meta?.workspace : params.workspace ?? meta?.workspace;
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
        const targetRole = row.to.agent ?? this.supervisor.sessions.get(row.to.target)?.meta.agent ?? row.to.target;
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

  private recordObservations(name: ObservationOp, requestId: string, ids: readonly string[]) {
    const byStation = new Map<string, { agent: string; session_id: string }[]>();
    for (const id of new Set(ids)) {
      const meta = this.supervisor.sessions.get(id)?.meta;
      const stationId = meta?.station?.station_id;
      if (!stationId || meta.cue_new_pending || meta.agent === store.JAXON || meta.agent === "master") continue;
      const members = byStation.get(stationId) ?? [];
      members.push({ agent: meta.agent, session_id: id });
      byStation.set(stationId, members);
    }
    for (const [stationId, members] of byStation) this.activityGraph.recordObservations(stationId, requestId, name, members);
  }

  private async poll(name: ObservationOp, params: any, front: Front, options: WaitOptions) {
    const start = performance.now();
    const requestId = front === "master" ? options.observationRequestId ?? newObservationRequest() : undefined;
    try {
      const ref = this.counted(() => name === "session_list" && params.station !== undefined
        ? this.stations.resolve(params.station) : this.stationFor(name, params));
      const wait: WaitOptions = { ...options, counted: this.counted,
        ...(name === "session_read" ? {
          checkpointFeed: this.checkpointFeedFor(params.session_id, ref, front),
          hasPendingStationEvents: ref && front === "master" ? () => this.cues.hasUnreadExhaustions(ref) : undefined,
        } : {}) };
      const list = name === "session_list"
        ? await this.supervisor.listSessions(ref ? { ...params, station: ref.station_id } : params, wait) : undefined;
      const reply = list ? { result: list.result, images: [] } : await this.supervisor.readSession(params, wait);
      const outcome: any = reply.result;
      const ids: string[] = name === "session_read"
        ? (Array.isArray(outcome.history) && ["running", "idle", "closed"].includes(outcome.status) ? [params.session_id] : [])
        : (Array.isArray(outcome.sessions) ? outcome.sessions.flatMap((row: any) => typeof row?.session_id === "string" ? [row.session_id] : []) : []);
      const observed = ids.map(id => this.supervisor.sessions.get(id)?.meta).filter(Boolean);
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
          return name === "session_read" ? observer.read(author, window.branch, outcome, window.running, policy, params.include_thinking === true, params.before !== undefined)
            : observer.list(author, window.branch, window.active, window.running, window.preview, policy);
        });
        return warnings.length ? { ...result, blocked_term_warnings: warnings } : result;
      });
      if (name === "session_read" && params.wait_ms !== undefined && "waited_ms" in outcome) console.log(JSON.stringify({ op: name, wait_ms: params.wait_ms,
        waited_ms: outcome.waited_ms, return_reason: outcome.return_reason }));
      options.signal?.throwIfAborted();
      const response = this.counted(() => {
        if (!ref) return name === "session_list" && front === "master"
          ? { ...reply, result: { ...reply.result, ...this.stationEvents(this.stations.all()) } } : reply;
        const current = this.findStation(ref.station_id);
        let result: any = reply.result;
        if (current && name === "session_list" && "sessions" in result) {
          const roster = new Set(this.activity.roster(current));
          result = { ...result, sessions: result.sessions.map((m: { agent: string }) => ({ ...m, in_roster: roster.has(m.agent) })) };
        }
        return { ...reply, result: this.stationResult(name, result, front, current) };
      });
      options.signal?.throwIfAborted();
      if (requestId && ids.length && (name === "session_read" || list?.filtered))
        this.recordObservations(name, requestId, ids);
      return response;
    } catch (error) {
      if (params.wait_ms !== undefined) console.log(JSON.stringify({ op: name, wait_ms: params.wait_ms,
        waited_ms: Math.round(performance.now() - start), return_reason: options.signal?.aborted ? "canceled" : "error" }));
      throw error;
    }
  }

  promiseSurface(policy: PromisePolicy) {
    type Delegation = { callers: readonly JaXonCaller[]; current: () => boolean };
    const authority = new PromiseAuthority((identity, scope) =>
      scope === "global" || policy.canReadStation(identity, scope) ? policy.snapshot(identity, scope) : undefined);
    const execute = (identity: PromiseIdentity, name: string, args: Record<string, unknown>, front: "master" | "jaxon",
      options: OperationOptions = {}, delegation?: Delegation) =>
        withArchiveReads(async () => {
          const caller = { ...identity };
          const checkConnection = () => { if (options.promiseConnectionSignal?.aborted) fail("PROMISE_STALE"); };
          if (front === "jaxon" && (!delegation || !jaxonOps.has(name))) return fail("JAXON_OP_FORBIDDEN");
          if (delegation && (Object.hasOwn(args, "promise_key") || Object.hasOwn(args, "source_promise_key"))) return fail("INVALID_ARGUMENT");
          let { params, key, sourceKey } = separatePromise(name, args);
          args = {};
          const canRead = (scope: string) => delegation
            ? delegation.callers.every(({ identity }) => policy.canReadStation(identity, scope))
            : policy.canReadStation(caller, scope);
          const stationId = (value: unknown) => {
            if (typeof value !== "string" || !value.trim()) return fail("INVALID_ARGUMENT");
            return this.stations.resolve(value).station_id;
          };
          const delegatedSnapshot = (scope: string): PromiseSnapshot | undefined => {
            if (!delegation?.current() || !delegation.callers.length || (scope !== "global" && !canRead(scope))) return undefined;
            const snapshots = delegation.callers.map(({ identity }) => policy.snapshot(identity, scope));
            const first = snapshots[0];
            if (!first || snapshots.some(snapshot => !snapshot)) return undefined;
            return { ...first, permissions: JSON.stringify(snapshots.map(snapshot => snapshot!.permissions)) };
          };
          if (name === "promise") {
            checkConnection();
            if (Object.keys(params).some(field => field !== "station")) fail("INVALID_ARGUMENT");
            if (params.station !== undefined && (typeof params.station !== "string" || !params.station.trim())) fail("INVALID_ARGUMENT");
            const scope = typeof params.station === "string" ? this.stations.resolve(params.station).station_id : "global";
            if (scope !== "global" && !policy.canReadStation(caller, scope)) fail("STATION_NOT_FOUND");
            return authority.issue(caller, scope);
          }
          if (!promiseRequired.has(name)) {
            if (!delegation) return this.executeOperation("agent", name, params, front, options);
            const scope = name === "station_get" ? stationId(params.station) : "global";
            if (!delegatedSnapshot(scope)) return fail("PROMISE_SCOPE_MISMATCH");
            const result = await this.executeOperation("agent", name, params, front, options);
            if (!delegatedSnapshot(scope)) return fail("PROMISE_STALE");
            return name === "station_search" ? {
              ...result, stations: result.stations.filter((row: { station_id: string }) => canRead(row.station_id)),
            } : result;
          }
          if (!promisedCommitOps.has(name)) return fail("UNKNOWN_OPERATION", name);
          const requestAuthority = delegation ? new PromiseAuthority((_identity, scope) => delegatedSnapshot(scope)) : authority;
          if (delegation) {
            const { scope, source } = this.promiseTarget(name, params);
            key = requestAuthority.issueKey(caller, scope).key;
            if (source !== undefined) sourceKey = requestAuthority.issueKey(caller, source).key;
          }
          checkConnection();
          const grant = requestAuthority.check(caller, key);
          let sourceGrant: typeof grant | undefined;
          try {
            sourceGrant = name === "station_duplicate" ? requestAuthority.check(caller, sourceKey) : undefined;
            key = sourceKey = undefined;
            const validateScope = () => requirePromiseScope(name, params, grant.scope, {
              stationId: selector => this.stations.resolve(selector).station_id,
              sessionStation: sessionId => this.supervisor.sessions.get(sessionId)?.meta.station?.station_id,
              abortSession: id => this.supervisor.sessionForAbort(id),
              assertSourceReadable: selector => {
                const source = this.stations.resolve(selector);
                if (!canRead(source.station_id)) fail("STATION_NOT_FOUND");
                if (sourceGrant?.scope !== source.station_id) fail("PROMISE_SCOPE_MISMATCH");
              },
            });
            validateScope();
            let committed = false;
            const commit: PromiseCommit = effect => {
              checkConnection();
              const result = grant.commit(() => {
                validateScope();
                return effect();
              }, sourceGrant);
              committed = true;
              return result;
            };
            const result = await this.executeOperation("agent", name, params, front, { ...options, promiseCommit: commit, promiseScope: grant.scope });
            if (!committed) commit(() => undefined);
            return result;
          } finally {
            grant.release();
            sourceGrant?.release();
          }
        });
    return {
      execute,
      executeJaXon: (identity: PromiseIdentity & Delegation, name: string, args: Record<string, unknown>) =>
        execute({ connection: identity.connection, principal: identity.principal }, name, args, "jaxon", {}, identity),
    };
  }

  /** MCP also returns inline images alongside the shared structured result. */
  async readSession(p: unknown, options: WaitOptions = {}) {
    return this.poll("session_read", this.parse("session_read", p), "master", options);
  }

  execute(actor: Actor, name: string, params: any = {}, front: Front = actor === "human" ? "human" : "master",
    options: WaitOptions & PromptFront & { dispatchClient?: DispatchClient } = {}): Promise<any> {
    return withArchiveReads(() => this.executeOperation(actor, name, params, front, options));
  }

  private async executeOperation(actor: Actor, name: string, params: any, front: Front,
    options: OperationOptions): Promise<any> {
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
    const humanOnly = new Set(["connection_create", "connection_relogin", "connection_test", "connection_delete", "connection_rename", "connection_detect", "connection_update", "connection_confirm_terms",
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
    if (dispatchOperation(name) && params && Object.hasOwn(params, "done_when")) {
      const legacy = parseRetiredDispatch(name, params);
      const replay = this.idempotency.replayRetired(name, params.client_request_id, legacy, front);
      if (replay !== undefined) return replay;
      throw new OpError("INVALID_ARGUMENT", "done_when has been removed. Omit it and put any essential observable outcome in the dispatch goal.", { field: "done_when" });
    }
    // Continuity and dispatch checks have no bypass switch (0.3 I13): refuse them before parsing strips them.
    if (name === "session_send" || name === "session_start" || name === "session_duplicate")
      for (const forbidden of ["force", "bypass", "skip_check"])
        if (params && Object.hasOwn(params, forbidden)) fail("INVALID_ARGUMENT", `${forbidden} is not a dispatch parameter`, { field: forbidden });
    if (name === "session_send" && params && Object.hasOwn(params, "retry"))
      fail("TURN_RESUBMIT_UNAVAILABLE", "", { reason: "not_eligible" });
    if (dispatchOperation(name) && mandateSourceInvalid(params?.user_mandates))
      fail("INVALID_ARGUMENT", "The question source could not be established", { reason: "mandate_question_source_invalid" });
    let reviewSettings: { enabled: boolean } | undefined;
    if (name === "station_update" && params && Object.hasOwn(params, "prompt_review")) {
      if (front !== "human" || options.consoleBrowser !== true) fail("HUMAN_ONLY", "prompt_review");
      const { prompt_review, ...rest } = params;
      const patch = z.strictObject({ enabled: z.boolean() }).safeParse(prompt_review);
      if (!patch.success) fail("INVALID_PARAMS", "prompt_review");
      reviewSettings = patch.data;
      params = rest;
    }
    params = this.parse(name, params);
    if (reviewSettings) params = { ...params, prompt_review: reviewSettings };
    if (name === "session_start" && params.station !== undefined && params.agent.toLowerCase() === store.JAXON.toLowerCase())
      fail("INVALID_ARGUMENT", "jaxon_station_membership_forbidden", { reason: "jaxon_station_membership_forbidden" });
    if (name === "session_abort_resolve") params = { ...params, abort_ids: [...new Set<string>(params.abort_ids)] };
    const fields = front === "master" ? blockedInputFields(name, params) : [];
    // Keep supplied aliases in the request identity; dispatch uses only the canonical value.
    const mediaRequest = dispatchOperation(name) && (params.attachments?.some((a: any) => a.type !== "text_file") ||
      mandateHumanMedia(params).length > 0);
    const principal = front === "master" ? options.attachmentPrincipal : front === "human" ? "human" : undefined;
    const identityParams = dispatchOperation(name) && params.attachments
      ? { ...params, attachments: attachmentRequestIdentity(params.attachments) } : params;
    if (dispatchOperation(name) && params.text !== undefined) {
      const { text, ...rest } = params;
      params = { ...rest, prompt: rest.prompt ?? text };
    }
    if (name === "session_reply" && (params.text !== undefined || params.reply !== undefined)) {
      const { text, reply, ...rest } = params;
      params = { ...rest, answer: { ...rest.answer, text: rest.answer?.text ?? text ?? reply } };
    }
    if (dispatchOperation(name)) {
      if (params.user_mandates !== undefined && front !== "master") fail("INVALID_ARGUMENT", "", { reason: "mandate_source_forbidden" });
      const promoting = name === "session_send" && (params.promote_turn_id !== undefined || params.promote !== undefined);
      const goal = typeof params.prompt === "string" && /\S/.test(params.prompt);
      const hasAttachments = Boolean(params.attachments?.length);
      const envelope = params.refs !== undefined || params.limits !== undefined || params.user_mandates !== undefined;
      const absent = params.prompt === undefined;
      const lifecycle = absent && !envelope && (name === "session_duplicate" || (name === "session_start" && !hasAttachments));
      if (!promoting && !goal && !lifecycle) {
        if (front === "master") fail("INVALID_ARGUMENT", "", { reason: "dispatch_goal_required" });
        if (!hasAttachments || front !== "human" || envelope || name === "session_duplicate") fail("INVALID_ARGUMENT");
        params = { ...params, prompt: "" };
      }
      params = { ...params, [attachmentPrincipal]: principal };
    }
    if (name === "session_read" || name === "session_list") return (await this.poll(name, params, front, options)).result;
    if (front === "master" && name === "board_write" &&
      (params.session_id !== undefined || (params.owner !== undefined && params.owner !== "master")))
      fail("BOARD_FORBIDDEN", params.owner, { owner: params.owner });
    if (name === "service_status") return this.dispatch(name, params, () => {}, front);
    // Continuity option shape and mutual exclusion precede every dispatch/content gate.
    if (front === "master" && name === "session_send" && params.promote_turn_id === undefined && params.promote === undefined) {
      const session = this.supervisor.sessions.get(params.session_id);
      if (session) this.continuityOptions(session, params);
    }
    const done = this.begin(name);
    let claimed: RevisedDelivery | undefined;
    const claim = front === "master" ? (ref: StationRef) => { claimed ??= this.activity.claimRevised(ref); } : undefined;
    try {
      const requestId = !nonIdempotent.has(name) ? params?.client_request_id : undefined;
      const ref = this.stationFor(name, params);
      const mandates = dispatchOperation(name) ? params.user_mandates as UserMandate[] | undefined : undefined;
      const validateQuestions = mandates?.some(item => typeof item !== "string") ? () => {
        params[verifiedMandateQuestions] = this.checkMandateQuestions(mandates, options.trustedMaster === true, ref?.station_id);
      } : undefined;
      // Recorded question provenance must also hold when the delivery key has already succeeded.
      validateQuestions?.();
      const humanMedia = mandates ? mandateHumanMedia({ prompt: params.prompt ?? params.text ?? "", user_mandates: mandates }) : [];
      const hasTextAttachments = dispatchOperation(name) &&
        params.attachments?.some((a: any) => a.type === "text_file");
      const preflight = front === "master" && (fields.length || hasTextAttachments)
        ? () => this.checkBlockedInput(name, params, fields, ref) : undefined;
      const preserveDelivery = name === "station_update" && isLiveOnlyUpdate(params);
      const canDeliverCold = ref && front === "master" && stationColdOps.has(name) && !preserveDelivery;
      let cold: ReturnType<StationActivity["cold"]>;
      const execute = async (rec: Rec) => {
        if (canDeliverCold) cold = this.activity.cold(ref);
        const send = (rendered?: string) => {
          if (validateQuestions && rendered !== undefined) validateQuestions();
          if (humanMedia.length) params[forwardedHumanMedia] = this.supervisor.resolveMandateHumanMedia(humanMedia, ref?.station_id);
          return this.dispatch(name, params, rec, front, claim, rendered, options, preflight);
        };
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
            const station = target.station;
            if (station) target.boundary = () => this.stations.version(this.stations.resolve(station.station_id)).coordination.dispatch_boundary;
            const checked = target;
            target.preflight = () => {
              const meta = this.supervisor.sessions.get(params.session_id ?? params.source)?.meta;
              if (station) {
                if (name !== "session_send" || meta?.status === "closed") {
                  this.activity.checkStart(station, checked.agent, { reportPending: true, exclude: meta && name === "session_send" ? [meta.session_id] : [] });
                } else this.activity.validateAdmittedStart(station, checked.agent);
              }
              this.supervisor.checkDispatchTarget(name, params);
            };
            try { target.description = store.getPresetRedacted(target.agent, false).description; }
            catch (error) { if (!(error instanceof OpError) || error.code !== "PRESET_NOT_FOUND") throw error; }
          }
        }
        const result = await (target ? this.dispatchChecks.apply(params, target, name, options.dispatchClient, send, options.signal) : send());
        const sessionId = result.session_id ?? params.session_id;
        const submittedText = name === "ask_jaxon" && front === "human" ? params.text
          : !promoting && dispatchOperation(name) && !(options.promiseCommit && params.resolve_unknown_turn?.action === "retry") ? params.prompt : undefined;
        if (typeof sessionId === "string" && typeof submittedText === "string" &&
            typeof result.turn_id === "string" && result.delivery !== "not_delivered") {
          await this.supervisor.recordUserSegment(sessionId, {
            at: new Date().toISOString(), turn_id: result.turn_id, source: front === "human" ? "human" : "master",
            caller_id: options.callerId ?? front, text: submittedText,
          });
        }
        const meta = this.supervisor.sessions.get(sessionId)?.meta;
        if (ref && meta && result.delivery !== "not_delivered" &&
            (name === "session_duplicate" || name === "session_reply" || name === "session_interrupt" ||
             (front === "human" && name === "session_start") ||
             (name === "session_send" && front === "human"))) {
          this.activityGraph.recordDispatch(ref, { op: name, agent: meta.agent, session_id: sessionId,
            turn_id: result.turn_id ?? (name === "session_interrupt" && params.turn_ids ? undefined : meta.active_turn_id ?? undefined),
            delivery: result.delivery ?? (name === "session_duplicate" && result.turn_id ? "started" : undefined),
            source: front === "human" ? "human" : "master" });
        }
        return result;
      };
      let result: any = requestId
        ? await this.idempotency.execute(name, identityParams, execute, name === "ask_jaxon" && options.jaxonCaller ? `ask:${options.jaxonCaller.identity.principal}`
          : mediaRequest ? `${front}:${principal ?? "anonymous"}` : front, ref?.station_id, preflight)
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

  executeMember(credentials: MemberCredentials, name: string, params: any = {}) {
    return withArchiveReads(() => this.executeMemberOperation(credentials, name, params));
  }

  private async executeMemberOperation(credentials: MemberCredentials, name: string, params: any) {
    const done = this.begin(name);
    try {
      const member = this.supervisor.memberIdentity(credentials);
      if (name === FREEZE_MEMBER_CONTEXT) return this.supervisor.freezeMemberContext(member.session_id, params?.turn_id);
      if (!memberOps.has(name)) fail("MEMBER_OP_FORBIDDEN", name, { op: name });
      const ref = member.station;
      if (params?.station !== undefined || (name === "board_write" &&
        ((params?.session_id !== undefined && params.session_id !== member.session_id) || (params?.owner !== undefined && params.owner !== member.agent))))
        fail("BOARD_FORBIDDEN", "The board is outside the member's scope", { owner: params?.owner });
      if (name === "cue") return this.sendCue(member, params);
      if (name === "abort") {
        const parsed = memberAbortSchema.safeParse(params);
        if (!parsed.success) fail("INVALID_PARAMS", parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; "), { issues: parsed.error.issues });
        const result = await this.supervisor.abortMember(member.session_id, parsed.data!.reason, () => {
          this.supervisor.memberIdentity(credentials);
        });
        this.stationChanged(ref.station_id);
        return result;
      }
      const { tool_call_id: _, ...publicParams } = params;
      const parsed: any = this.parse(name, { ...publicParams, station: ref.station_id });
      if (name === "board_read") {
        const result = this.boards.read(ref, parsed.owner, parsed.session_id);
        const board: any = result.board;
        if (board?.session_id) this.supervisor.noteBoardRead(member.session_id, board.session_id, board.version);
        else if (Array.isArray(board?.sessions)) this.supervisor.noteBoardReads(member.session_id, board.sessions);
        return this.warnBoardRead(this.stations.resolve(ref.name), result);
      }
      const run = async (rec?: Rec) => {
        const current = this.stations.resolve(ref.station_id);
        const review = this.reviewBoard("member", {}, current, parsed.content, parsed.expected_version,
          { owner: member.agent, session_id: member.session_id });
        const checked = review ? await review : undefined;
        this.supervisor.memberIdentity(credentials);
        const decision = checked?.();
        const writer = { kind: "member" as const, session_id: member.session_id };
        const result = this.boards.writeSession(ref, member.agent, parsed.content, writer, parsed.expected_version, rec);
        this.stationChanged(ref.station_id);
        this.supervisor.checkpointBoardWritten(member.session_id);
        this.publishBoardUpdate(ref.station_id, member.agent, result.version, writer, { session_id: member.session_id, agent: member.agent });
        return withReviewWarning(result, decision);
      };
      const result: any = parsed.client_request_id
        ? await this.idempotency.execute(name, parsed, run, `member:${member.session_id}`) : await run();
      this.supervisor.noteBoardWrite(member.session_id);
      return { ...result, content: parsed.content };
    } finally { done(); }
  }

  private async waitForPendingCueNew(ref: StationRef, agent: string) {
    // Admission locks are synchronous host-lock sections, never held over this await. A competitor
    // therefore cannot deadlock the creator; after the barrier it re-reads and re-admits from disk.
    for (;;) {
      const pending = this.pendingCueNew.get(cueNewKey(ref.station_id, agent));
      if (!pending) return;
      await pending.barrier;
    }
  }

  private reserveCueNew(ref: StationRef, agent: string, workspace: string): PendingCueNew {
    const key = cueNewKey(ref.station_id, agent);
    const existing = this.pendingCueNew.get(key);
    if (existing) return existing;
    this.supervisor.prepareCueNew(agent, workspace);
    const session_id = allocateSessionId();
    const admission = this.activity.admitStart(ref, agent, session_id, { reportPending: false });
    let settle!: () => void;
    const barrier = new Promise<void>(resolve => { settle = resolve; });
    const pending = {
      key, ref, agent, workspace, session_id, phase: "reserved" as const,
      prepare: Promise.resolve(null), barrier, settled: false, settle, release: admission.release,
    };
    this.pendingCueNew.set(key, pending);
    pending.prepare = this.supervisor.createCueSession(agent, workspace, {
      ref: stationRef(this.activity.frozen(ref) ?? ref), session_id,
      validate: () => this.activity.validateAdmittedStart(ref, agent), started: () => {},
    }).then(() => null).catch(error => error);
    return pending;
  }

  private finishPendingCueNew(pending: PendingCueNew, committed: boolean) {
    if (pending.settled) return;
    pending.settled = true;
    if (this.pendingCueNew.get(pending.key) === pending) this.pendingCueNew.delete(pending.key);
    try { pending.release(); } finally { pending.settle(); }
    if (!committed) void this.supervisor.discardCueSession(pending.session_id).catch(error =>
      console.error("Rolling back uncommitted cue session", pending.session_id, error));
  }

  private async triggerPendingCueNew(pending: PendingCueNew, cue: Cue, cyclic: boolean,
    target: { target: string; agent: string; session_id: string }, creator: boolean, reservation: CoordinationReservation) {
    const prepared = await pending.prepare;
    if (prepared) {
      this.finishPendingCueNew(pending, false);
      return { reason: "blocked", error_code: (prepared as any)?.code ?? "START_FAILED" } as CueResult;
    }
    const { result, waits } = this.supervisor.triggerCueWake(pending.session_id, cue, cyclic, target, {
      reservation, newSession: creator, skipPendingBarrier: true, onStage: () => { pending.phase = "staged"; },
    });
    const status = await result;
    if ("delivery" in status) this.finishPendingCueNew(pending, true);
    // Every caller that actually joined the batch shares its pre-flush failure. Immediate refusals
    // (21st sender, hop/exhaustion, reentrant, cycles) never roll back other callers' reservation.
    else if (waits && ["blocked", "not_runnable"].includes(status.reason)) this.finishPendingCueNew(pending, false);
    return status;
  }

  private async sendCue(member: { station: StationRef; session_id: string; agent: string }, params: any) {
    const ref = member.station;
    if (!Array.isArray(params?.to)) fail("CUE_INVALID_TARGET", "to must contain 1-8 targets");
    const targets = [...new Set(params.to)] as string[];
    if (!targets.length || targets.length > 8 || targets.some(target => typeof target !== "string" || !target))
      fail("CUE_INVALID_TARGET", "to must contain 1-8 nonempty targets");
    if (params.message !== undefined && typeof params.message !== "string") fail("CUE_MESSAGE_INVALID", "message must be a string");
    const raw = params.message as string | undefined;
    if (raw && /[\r\n\u2028\u2029]/.test(raw)) fail("CUE_MESSAGE_INVALID", "message must be one line");
    const message = raw?.replace(/\p{Cc}/gu, "");
    if (message && [...message].length > 100) fail("CUE_MESSAGE_INVALID", "message exceeds 100 Unicode characters");

    const roster = new Set(this.activity.roster(ref));
    const sender = this.supervisor.sessions.get(member.session_id)!.meta;
    const hop = this.supervisor.cueHop(member.session_id);
    const current = this.stations.version(this.stations.resolve(ref.station_id));
    const reservation = { version: current.coordination_version, settings: current.coordination };
    const hopLimited = hop >= reservation.settings.cue_hop_limit;
    const canCreate = reservation.settings.cue_permission === "wake_or_create";
    const parsed = targets.map(target => {
      const item = parseCueTarget(target, roster, sender.workspace, !hopLimited && canCreate);
      if ("reason" in item) {
        const message = item.reason === "master_not_cue_target"
          ? "Write conclusions on the board; the master reads every board"
          : item.reason === "explicit_session_required"
            ? "Use board_read(owner=<role>) to choose an explicit session_id, or [NEW:<role>]<workdir> when its board is empty"
            : "A cue target must be ses_... or [NEW:<role>]<workdir>";
        fail("CUE_INVALID_TARGET", message, { target, reason: item.reason });
      }
      return item as ParsedCueTarget;
    });

    // Only committed metadata participates in public resolution. In particular, a guessed pending
    // session_id is indistinguishable from any other missing session.
    const metadata = this.supervisor.allMetadata().filter(meta => meta.station?.station_id === ref.station_id &&
      this.supervisor.hasHistory(meta.session_id));
    const byId = new Map(metadata.map(meta => [meta.session_id, meta]));
    type Resolved = {
      target: string; agent: string; session_id?: string; workspace?: string;
      create?: boolean; blocked?: boolean; pending?: PendingCueNew; detail?: any;
    };
    const resolved: Resolved[] = parsed.map(item => {
      if (item.kind === "session") {
        const meta = byId.get(item.session_id);
        return meta
          ? { target: item.target, agent: meta.agent, session_id: item.session_id }
          : { target: item.target, agent: "", session_id: item.session_id, blocked: false, detail: { not_found: true } };
      }
      if (!canCreate) return { target: item.target, agent: item.agent, blocked: true, detail: { permission: true } };
      const key = cueNewKey(ref.station_id, item.agent);
      const workspace = !hopLimited || item.agent === member.agent
        ? canonicalCueWorkspace(item.workspace, sender.workspace) : item.workspace;
      if (hopLimited && item.agent !== member.agent)
        return { target: item.target, agent: item.agent, workspace, create: true };
      const active = metadata.filter(meta => meta.agent === item.agent && ["running", "idle"].includes(meta.status));
      if (active.length) {
        const same = active.filter(meta => canonicalCueWorkspace(meta.workspace, sender.workspace) === workspace);
        const nonSelf = same.filter(meta => meta.session_id !== member.session_id);
        const candidates = nonSelf.length ? nonSelf : same;
        if (candidates.length) {
          candidates.sort((a, b) => {
            const score = (meta: any) => {
              const facts = this.supervisor.cueFacts(meta.session_id);
              return !cueContextExhausted(facts) && (meta.status === "idle" ||
                meta.status === "running" && !meta.waiting_input && meta.turn_origin !== "cue") ? 1 : 0;
            };
            return score(b) - score(a) || (b.last_activity_at ?? b.updated_at ?? 0) - (a.last_activity_at ?? a.updated_at ?? 0) ||
              a.session_id.localeCompare(b.session_id);
          });
          return { target: item.target, agent: item.agent, session_id: candidates[0]!.session_id, workspace };
        }
        return { target: item.target, agent: item.agent, workspace, blocked: true,
          detail: { intent: "new_blocked_active_sessions", existing_session_ids: active.map(meta => meta.session_id) } };
      }
      const pending = this.pendingCueNew.get(key);
      if (pending) {
        if (pending.workspace === workspace)
          return { target: item.target, agent: item.agent, session_id: pending.session_id, workspace, pending };
        return { target: item.target, agent: item.agent, workspace, blocked: true,
          detail: { intent: "new_blocked_pending_other_workspace" } };
      }
      return { target: item.target, agent: item.agent, workspace, create: true };
    });

    const seen = new Set<string>();
    const items = resolved.filter(item => {
      const key = item.session_id ? `session:${item.session_id}`
        : item.create ? `new:${item.agent}:${item.workspace}` : `target:${item.target}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (items.length && items.every(item => item.session_id === member.session_id))
      fail("CUE_SELF", "A cue must reach another member session");

    const board = this.boards.sessionEntry(ref, member.agent, member.session_id);
    const from = { agent: member.agent, session_id: member.session_id };
    const cueId = `cue_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const cue: Cue = { cue_id: cueId, from, at: Date.now(), hop,
      ...(message ? { message } : {}), board: { owner: member.agent, session_id: member.session_id, version: board.version } };
    const cueFeed = this.stationFeed(ref.station_id);
    const skipped: CueSkip[] = [];
    const delivered_to: { target: string; sessions: any[] }[] = [];
    const escalated = new Set<string>();

    const publishSkipped = (item: Resolved, status: Omit<CueSkip, "target">) => {
      const skip = { target: item.target, ...status } as CueSkip;
      skipped.push(skip);
      this.cues.append(ref, { ...cue, to: { target: item.target, ...(item.agent ? { agent: item.agent } : {}),
        ...(item.session_id ? { session_id: item.session_id } : {}) }, delivery: "undelivered", reason: status.reason,
        ...(status.error_code ? { error_code: status.error_code } : {}), ...(status.detail ? { detail: status.detail } : {}) });
      if (status.reason !== "context_exhausted") cueFeed.publish({ kind: "cue", sessionId: member.session_id, agent: member.agent,
        cue: { from, to: { ...(item.agent ? { agent: item.agent } : {}), ...(item.session_id ? { session_id: item.session_id } : {}) },
          delivery: "undelivered", reason: status.reason, ...(message ? { message } : {}) } });
    };
    const publishExhaustion = (item: Resolved, status: Omit<CueSkip, "target">) => {
      skipped.push({ target: item.target, ...status });
      if (escalated.has(item.target)) return;
      const detail = status.detail ?? cueExhaustedDetail(this.supervisor.cueFacts(item.session_id!));
      const row: CueExhaustion = { ...cue, kind: "cue_context_exhausted", station_id: ref.station_id,
        to: { target: item.target, agent: item.agent, session_id: item.session_id }, session_id: item.session_id,
        delivery: "undelivered", reason: "context_exhausted", detail, exhausted_sessions: [detail] };
      const journalEnd = this.cues.recordExhaustion(ref, row);
      escalated.add(item.target);
      cueFeed.publish({ kind: "cue_exhaustion", sessionId: member.session_id, agent: member.agent, journalEnd });
      this.stationChanged(ref.station_id);
    };

    const actionable: { item: Resolved; creator: boolean }[] = [];
    for (const item of items) {
      const notFound = item.detail?.not_found === true;
      if (item.session_id === member.session_id) { publishSkipped(item, { session_id: item.session_id, reason: "self" }); continue; }
      if (notFound) { publishSkipped(item, { session_id: item.session_id, reason: "not_found" }); continue; }
      if (item.session_id) {
        const closedFailure = this.supervisor.cueClosedFailure(item.session_id);
        if (closedFailure) { publishSkipped(item, { session_id: item.session_id, ...closedFailure }); continue; }
      }
      if (item.detail?.permission === true) { publishSkipped(item, { reason: "blocked" }); continue; }
      if (hopLimited) {
        publishSkipped(item, { ...(item.session_id ? { session_id: item.session_id } : {}), reason: "hop_limit" });
        continue;
      }
      if (item.blocked) {
        publishSkipped(item, { ...(item.session_id ? { session_id: item.session_id } : {}), reason: "blocked", detail: item.detail });
        continue;
      }
      actionable.push({ item, creator: Boolean(item.create) });
    }

    // Reserve every same-call [NEW] before adjudicating an explicit closed sibling. The explicit
    // sibling then sees the reservation in the same capacity check and never waits on its own call.
    actionable.sort((a, b) => Number(Boolean(b.item.create || b.item.pending)) - Number(Boolean(a.item.create || a.item.pending)));
    const owned = new Set<string>();
    for (const entry of actionable) {
      const { item } = entry;
      if (item.create) {
        try {
          if (this.admission.closed || this.supervisor.cueWakePaused?.() || !usableCueWorkspace(item.workspace!))
            fail("INVALID_WORKSPACE", "The cue workspace is missing or not writable");
          const competing = this.pendingCueNew.get(cueNewKey(ref.station_id, item.agent));
          if (competing && competing.workspace !== item.workspace) {
            publishSkipped(item, { reason: "blocked", detail: { intent: "new_blocked_pending_other_workspace" } });
            entry.creator = false;
            continue;
          }
          item.pending = this.reserveCueNew(ref, item.agent, item.workspace!);
          item.session_id = item.pending.session_id;
          owned.add(item.pending.key);
        } catch (error) {
          publishSkipped(item, { reason: "blocked", error_code: (error as any)?.code ?? "INVALID_WORKSPACE", detail: item.detail });
          entry.creator = false;
          continue;
        }
      }
    }

    const pendingResults = actionable.flatMap(({ item, creator }) => {
      if (!item.session_id || item.create && !item.pending) return [];
      const target = { target: item.target, agent: item.agent, session_id: item.session_id };
      let result: Promise<CueResult>;
      if (item.pending) {
        result = this.triggerPendingCueNew(item.pending, cue, this.cueWaitCycle(member.session_id, item.session_id), target, creator, reservation);
      } else {
        const triggered = this.supervisor.triggerCueWake(item.session_id, cue,
          this.cueWaitCycle(member.session_id, item.session_id), target,
          { reservation, skipPendingBarrier: owned.has(cueNewKey(ref.station_id, item.agent)) });
        result = triggered.result;
      }
      return [{ item: { ...item, session_id: item.session_id }, result: this.trackCueWait(member.session_id, item.session_id, result) }];
    });
    for (const { item, result } of pendingResults) {
      const status = await result;
      if ("delivery" in status) {
        delivered_to.push({ target: item.target, sessions: [{ session_id: item.session_id,
          delivery: status.delivery, turn_id: status.turn_id,
          ...("steered_turn_id" in status ? { steered_turn_id: status.steered_turn_id } : {}),
          ...(status.new_session !== undefined ? { new_session: status.new_session } : {}) }] });
        cueFeed.publish({ kind: "cue", sessionId: member.session_id, agent: member.agent,
          cue: { from, to: { agent: item.agent, session_id: item.session_id }, delivery: status.delivery,
            ...(message ? { message } : {}) } });
      } else if (status.reason === "context_exhausted") publishExhaustion(item, status);
      else publishSkipped(item, status);
    }

    const escalation = escalated.size ? { escalated_to_master: [...escalated] } : undefined;
    if (!delivered_to.length) {
      const reasons = [...new Set(skipped.map(({ reason }) => reason))];
      fail("CUE_NOT_DELIVERED", "No target received the cue", { skipped,
        reason: reasons.length === 1 ? reasons[0] : "mixed",
        ...(escalation ? { cue_ids: [cueId], ...escalation } : {}) });
    }
    return { cue_ids: [cueId], delivered_to, skipped, ...escalation };
  }

  /** Selects the sessions of one preset and hands them to the supervisor (§16.14.3). */
  private validateApplySelection(name: string, selection: string[]) {
    const known = new Set([...this.supervisor.sessions.values()].filter((s) => s.meta.agent === name).map((s) => s.meta.session_id));
    const not_of_preset = selection.filter((id) => !known.has(id));
    if (not_of_preset.length)
      fail("INVALID_ARGUMENT", "Every session_id in apply_to_sessions must belong to this preset", { not_of_preset });
  }

  private scopedSourceTargets(name: string, selection: "all" | "none" | string[], scope: string) {
    if (selection === "none") return [];
    if (selection === "all") {
      if (scope !== "global") return fail("PROMISE_SCOPE_MISMATCH");
      return [...this.supervisor.sessions.values()].filter(({ meta }) => meta.agent === name && !meta.station)
        .map(({ meta }) => meta.session_id as string);
    }
    this.validateApplySelection(name, selection);
    const ids = [...new Set(selection)];
    if (ids.some(id => (this.supervisor.sessions.get(id)?.meta.station?.station_id ?? "global") !== scope))
      fail("PROMISE_SCOPE_MISMATCH");
    return ids;
  }

  promiseTarget(name: string, args: Record<string, unknown>) {
    if (name === "station_duplicate" && typeof args.source === "string")
      return { scope: "global", source: this.stations.resolve(args.source).station_id };
    if ((name === "station_update" || name === "station_delete") && typeof args.station === "string")
      return { scope: this.stations.resolve(args.station).station_id };
    if (name === "agent_update" && !changesPreset(args) && Array.isArray(args.apply_to_sessions) && typeof args.name === "string") {
      if (args.apply_to_sessions.some(id => typeof id !== "string")) return fail("INVALID_ARGUMENT");
      this.validateApplySelection(args.name, args.apply_to_sessions);
      const scopes = new Set(args.apply_to_sessions.map(id => this.supervisor.sessions.get(id)?.meta.station?.station_id ?? "global"));
      if (scopes.size > 1) return fail("PROMISE_SCOPE_MISMATCH");
      return { scope: scopes.values().next().value ?? "global" };
    }
    return { scope: "global" };
  }

  async recoverPublishedSourceApplications() {
    for (const { name } of store.listPresets()) {
      await store.withCurrentPreset(name, undefined, current => store.finishPublishedSourceApplications(current,
        async (dir, revision, id) => { await this.supervisor.applySources([id], readSourceLayer(dir, revision)); }));
    }
  }

  private async applySourceToSessions(name: string, target: SessionSource, selection: "all" | "none" | string[], commit?: PromiseCommit) {
    const sessions = [...this.supervisor.sessions.values()].filter((s) => s.meta.agent === name);
    let selected: typeof sessions;
    if (selection === "all") selected = sessions;
    else if (selection === "none") selected = [];
    else {
      const byId = new Map(sessions.map((s) => [s.meta.session_id, s]));
      selected = [...new Set(selection)].map((id) => byId.get(id)!);
    }
    selected.sort((a, b) => (a.meta.created_at ?? 0) - (b.meta.created_at ?? 0) || a.meta.session_id.localeCompare(b.meta.session_id, "en"));
    const outcomes = selected.length || commit ? await this.supervisor.applySources(selected.map((s) => s.meta.session_id), target, commit) : [];
    return this.summarizeSourceApplication(target, outcomes);
  }

  private summarizeSourceApplication(target: SessionSource, outcomes: Awaited<ReturnType<SessionSupervisor["applySources"]>>) {
    const summary = { switched: 0, recorded: 0, pending: 0, rejected: 0, unchanged: 0 };
    for (const outcome of outcomes) summary[outcome.state]++;
    return { target: { preset_revision: target.preset_revision, provider: target.provider, model: target.model,
      thinking: target.thinking, connection: target.connection },
      results: outcomes.slice(0, 100), summary, ...(outcomes.length > 100 ? { truncated: true } : {}) };
  }

  // ---------- continuity checkpoint (§22.11) ----------

  /** Validate continuity-only responses before evaluating any advice or independent gate. */
  private continuityOptions(session: any, p: any) {
    const follows = p.follows as string | undefined;
    const proceed = (p.proceed ?? []) as string[];
    const onReplace = p.on_replace as ReplacementMode | undefined;
    const contextConfirmed = p.context_confirmed === true;
    if (p.context_confirmed !== undefined && !contextConfirmed)
      fail("INVALID_ARGUMENT", "context_confirmed accepts only true",
        { field: "context_confirmed", reason: "context_confirmation_false" });
    if (follows !== undefined) this.supervisor.validateFollows(session.meta.session_id, follows);
    if (proceed.some((code) => code === "exhausted" || code === "new_task"))
      fail("INVALID_ARGUMENT", "proceed accepts only unrelated_goal or many_versions",
        { field: "proceed", reason: "proceed_not_allowed" });
    if (onReplace !== undefined && (follows !== undefined || p.proceed !== undefined || p.context_confirmed !== undefined))
      fail("INVALID_ARGUMENT", "on_replace cannot be combined with follows, proceed or context_confirmed",
        { field: "on_replace", reason: "conflicting_continuity_options" });
    return { follows, proceed, onReplace, contextConfirmed };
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
        let board: any;
        if (meta.station) {
          try { board = this.boards.dispatchBoard(stationRef(meta.station), owner!); }
          catch { /* Reference validation owns unknown-board errors. */ }
        }
        if (owner === "master") {
          out.push({ object: boardObject("master"), ...(explicit || board?.version ? { version: explicit ?? String(board.version) } : {}) });
        } else if (owner!.includes("/") || owner!.startsWith("ses_")) {
          const observed = board?.session_id ?? owner!.split("/").at(-1)!;
          const version = explicit ?? (typeof board?.version === "number" && board.version > 0 ? String(board.version) : undefined);
          out.push({ object: boardObject(observed), ...(version ? { version } : {}) });
        } else {
          // Aggregate role references fan out to every visible peer session board.
          for (const entry of board?.sessions ?? []) if (entry.session_id !== meta.session_id)
            out.push({ object: boardObject(entry.session_id), ...(entry.version > 0 ? { version: String(entry.version) } : {}) });
        }
      } else if (typeof ref?.session === "string" && ref.session)
        out.push({ object: sessionObject(ref.session), ...(typeof ref.leaf === "string" ? { version: ref.leaf } : {}) });
      else if (typeof ref?.url === "string" && ref.url) out.push({ object: urlObject(ref.url) });
    }
    return out;
  }

  private async checkConsoleReferences(input: DispatchInput, workspace: string, station: StationRef | undefined) {
    if (!path.isAbsolute(workspace)) fail("WORKSPACE_MUST_BE_ABSOLUTE");
    await checkReferences(input, workspace, station, this.boards, this.supervisor.sessions, false);
  }

  /** Evaluate advice once at enqueue time; continuity never rejects or requires a release. */
  private async sendWithContinuity(p: any, rec: Rec, front: Front, claimRevised?: (ref: StationRef) => void,
    renderedPrompt?: string, commit?: PromiseCommit) {
    const session = this.supervisor.sessions.get(p.session_id);
    if (!session) return fail("SESSION_NOT_FOUND", p.session_id);
    const meta = session.meta;
    const ref = meta.station ? this.stations.resolve(meta.station.station_id) : undefined;
    const promoting = p.promote_turn_id !== undefined || p.promote !== undefined;
    if (front === "human" && p.refs?.length && !promoting && !meta.cue_new_pending)
      await this.checkConsoleReferences(p, meta.workspace, ref);
    if (promoting || front !== "master" || meta.agent === store.JAXON) {
      const release = ref && this.supervisor.statusOf(meta.session_id) !== "closed" ? this.activity.admit(ref, meta.agent, meta.session_id) : undefined;
      const accepted = () => this.publishIntervention(meta, front === "human", previewLine(p.prompt));
      try { return await this.supervisor.sendToSession(p, rec, release, { master: front === "master", accepted, renderedPrompt, commit }); }
      finally { release?.(); }
    }

    const options = this.continuityOptions(session, p);
    const config = readContinuityConfig();
    const work = this.dispatchRefs(p, meta);
    const tier = this.supervisor.sessionTier(meta.agent);
    if (config.gate === "off") {
      const record = () => continuityLedger.record({ kind: "advice_observed", station_id: meta.station?.station_id,
        agent: meta.agent, session_id: meta.session_id, tier, gate: "off", via: "off", actor: front });
      if (!commit) record();
      const result = await this.finishSend(session, p, rec, ref, { via: "off" }, [], work, renderedPrompt, commit);
      if (commit) record();
      return result;
    }

    const facts = this.supervisor.factsOf(session);
    const evaluation = evaluateContinuity({ tier, facts, config, dispatch: {
      follows: options.follows !== undefined, refs: work.map((item) => item.object),
      work: this.supervisor.workObjects(meta.session_id), windowHigh: windowHighFor(tier, facts.load, config),
    } });
    const signals = evaluation.signals.map(({ code, fact }) => ({ code, fact }));
    const summary = { station_id: meta.station?.station_id, agent: meta.agent, session_id: meta.session_id,
      tier, gate: config.gate, advice: evaluation.advice, signals, actor: front };
    const lingering = evaluation.advice === "replace" && meta.status === "idle" &&
      (facts.load.idle_ms ?? 0) > config.linger_ms;
    const observe = (via: string) => {
      continuityLedger.record({ kind: "advice_observed", ...summary, via,
        follow_chain: facts.load.follow_chain, lingering });
      if (evaluation.advice !== "replace") return;
      const recent = continuityLedger.read(Date.now() - 10 * 60 * 1000)
        .filter((event) => event.kind === "loosened_after_advice" && event.agent === meta.agent && event.loosened === true);
      if (recent.some((event) => event.loosened_after_advice === false) && !recent.some((event) => event.loosened_after_advice === true))
        continuityLedger.record({ kind: "loosened_after_advice", agent: meta.agent, tier,
          actor: front, loosened: true, loosened_after_advice: true });
    };

    if (options.onReplace && evaluation.advice === "replace") {
      if (!commit) observe("replace");
      const result = await this.replaceSession(session, p, options.onReplace, summary, rec, claimRevised, work, renderedPrompt, commit);
      if (commit) observe("replace");
      return result;
    }

    const quotas = this.supervisor.proceedQuotas(meta.session_id);
    const acknowledged = allowedProceedCodes(evaluation.signals.map((signal) => signal.code))
      .filter((code) => options.proceed.includes(code) && (quotas[code] ?? 0) < config.proceed_quota);
    const via = options.contextConfirmed && signals.length ? "context_confirmed"
      : acknowledged.length ? "proceed"
      : options.follows !== undefined && signals.length ? "follows"
      : signals.length ? "advisory" : "clear";
    const record = () => {
      observe(via);
      if (["context_confirmed", "proceed", "follows"].includes(via))
        continuityLedger.record({ kind: via as "context_confirmed" | "proceed" | "follows", ...summary, via });
    };
    if (!commit) record();
    const result = await this.finishSend(session, p, rec, ref,
      { advice: evaluation.advice, ...(signals.length ? { signals } : {}), via }, via === "proceed" ? acknowledged : [], work, renderedPrompt, commit);
    if (commit) record();
    return result;
  }

  private async finishSend(session: any, p: any, rec: Rec, ref: StationRef | undefined, continuity: any,
    proceed: readonly string[], work: readonly { object: string; version?: string }[], renderedPrompt?: string, commit?: PromiseCommit) {
    const release = ref && this.supervisor.statusOf(session.meta.session_id) !== "closed" ? this.activity.admit(ref, session.meta.agent, session.meta.session_id) : undefined;
    try {
      const accepted = () => this.publishIntervention(session.meta, false, previewLine(p.prompt));
      const result = await this.supervisor.sendToSession(p, rec, release, { master: true, accepted, renderedPrompt, commit });
      if (result.delivery !== "not_delivered") {
        if (proceed.length) this.supervisor.chargeProceed(session.meta.session_id, proceed);
        if (work.length) this.supervisor.noteDispatchWork(session.meta.session_id, work);
      }
      return { ...result, continuity };
    } finally { release?.(); }
  }

  /** `on_replace` (§22.11.5): the master authorised creating a new session of the same role. */
  private async replaceSession(session: any, p: any, mode: ReplacementMode, summary: any,
    rec: Rec, claimRevised?: (ref: StationRef) => void, work: readonly { object: string; version?: string }[] = [], renderedPrompt?: string, commit?: PromiseCommit) {
    const meta = session.meta;
    const ref = this.stations.resolve(meta.station.station_id);
    const closeOld = mode === "start_new";
    await this.waitForPendingCueNew(ref, meta.agent);
    return this.supervisor.withReplacementTarget(meta.session_id, async (closeTarget) => {
      const session_id = allocateSessionId();
      const admission = this.activity.admitStart(ref, meta.agent, session_id, { reportPending: false,
        exclude: closeOld ? [meta.session_id] : [] });
      let created: any;
      try {
        created = await this.supervisor.startSession({ agent: meta.agent, workspace: meta.workspace, prompt: p.prompt,
          refs: p.refs, limits: p.limits, user_mandates: p.user_mandates, attachments: p.attachments,
          [attachmentPrincipal]: p[attachmentPrincipal], [checkedTextAttachments]: p[checkedTextAttachments],
          [forwardedHumanMedia]: p[forwardedHumanMedia], [verifiedMandateQuestions]: p[verifiedMandateQuestions], task_id: meta.task_id ?? undefined }, rec, {
          ref: stationRef(this.activity.frozen(ref) ?? ref), session_id,
          validate: () => this.activity.validateAdmittedStart(ref, meta.agent), started: admission.release,
        }, { master: true, renderedPrompt, commit });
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
          await closeTarget(claimRevised ? () => claimRevised(ref) : undefined);
          old_closed = true;
          handoff = this.handoffFor(session);
        } catch (error) { console.error("Closing the replaced session", meta.session_id, error); }
      }
      continuityLedger.record({ kind: "replace", ...summary, via: "replace",
        switched_from: meta.session_id, old_closed });
      return {
        ...created, delivery: "started", continuity: { advice: summary.advice, signals: summary.signals, via: "replace" },
        switched_from: meta.session_id, old_closed,
        ...(handoff ? { handoff } : {}),
      };
    });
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
    if (continuityGate() === "off") return result;
    const advice = this.supervisor.adviceOf(copy);
    return { ...result, advice: advice.advice };
  }

  /** Remember a loosening; a later replace observation marks it within the ten-minute window. */
  private recordTierChange(agent: string, before: any, after: any, front: Front) {
    if (!before || !after || before === after) return;
    continuityLedger.record({ kind: "loosened_after_advice", agent, tier: after, previous_tier: before,
      actor: front, loosened: loosened(before, after), loosened_after_advice: false });
  }

  private stationPromptCandidates(draft: Pick<StationVersion, "station_md" | "local_prompts">, current?: StationVersion,
    input?: { station_md?: string; local_prompts?: Record<string, string | null> }): ReviewCandidate[] {
    const candidates: ReviewCandidate[] = [];
    if (!current || input?.station_md !== undefined || current.station_md !== draft.station_md)
      candidates.push({ target: { field: "station_md" }, candidate: draft.station_md });
    for (const owner of new Set([...Object.keys(draft.local_prompts), ...Object.keys(current?.local_prompts ?? {})])) {
      const candidate = Object.hasOwn(draft.local_prompts, owner) ? draft.local_prompts[owner]!.content : "";
      const previous = current && Object.hasOwn(current.local_prompts, owner) ? current.local_prompts[owner]!.content : "";
      if (Object.hasOwn(input?.local_prompts ?? {}, owner) || candidate !== previous)
        candidates.push({ target: { field: "local_prompt", owner }, candidate });
    }
    return candidates;
  }

  private excludeDirectConsoleEdits(front: Front, options: PromptFront, candidates: ReviewCandidate[],
    submitted: { station_md?: string; local_prompts?: Record<string, string | null> }) {
    if (front !== "human" || !options.consoleBrowser) return candidates;
    return candidates.filter(({ target }) => target.field === "station_md" ? submitted.station_md === undefined
      : target.field !== "local_prompt" || !target.owner || !Object.hasOwn(submitted.local_prompts ?? {}, target.owner));
  }

  private reviewPrompts(front: Front | "member", options: PromptFront,
    draft: Pick<StationVersion, "station_md" | "local_prompts" | "agents"> & { station_id: string; revision: string; prompt_review: PromptReviewSettings },
    candidates: ReviewCandidate[], context: { master?: string; contextVersion?: string; previous?: StationVersion; previousBoard?: string; boundLocal?: string } = {}) {
    if (!draft.prompt_review.enabled || !candidates.length) return;
    return this.promptReview.check({ station_id: draft.station_id, config_version: draft.revision,
      context_version: context.contextVersion ?? draft.revision, source: front === "human" ? options.consoleBrowser ? "console_browser" : "console_api" : front }, candidates, target => {
      const owner = target.owner;
      const local = target.field === "member_board" ? context.boundLocal
        : owner && Object.hasOwn(draft.local_prompts, owner) ? draft.local_prompts[owner]?.content : undefined;
      const previous = context.previous;
      return { agents: draft.agents,
        station_md: target.field === "station_md" ? undefined : draft.station_md,
        master_board: target.field === "master_board" ? undefined : context.master,
        local_prompt: target.field === "local_prompt" ? undefined : local,
        previous: target.field === "station_md" ? previous?.station_md : target.field === "local_prompt"
          ? owner && previous && Object.hasOwn(previous.local_prompts, owner) ? previous.local_prompts[owner]?.content : undefined
          : context.previousBoard };
    }, options.signal);
  }

  private checkPromptSnapshot(ref: StationRef, masterVersion: number) {
    const live = this.stations.resolve(ref.station_id);
    this.stations.checkRevision(live, ref.revision);
    this.boards.preflightMaster(live, "", masterVersion);
  }

  private reviewBoard(front: Front | "member", options: PromptFront, ref: StationRef, content: string,
    expected?: number, member?: { owner: string; session_id: string }) {
    const version = this.stations.version(ref);
    if (!version.prompt_review.enabled || (front === "human" && options.consoleBrowser)) return;
    const master = this.boards.preflightMaster(ref, member ? "" : content, member ? undefined : expected);
    const previous = member ? this.boards.preflightSession(ref, member.owner, member.session_id, content, expected).current : master;
    const target: ReviewCandidate["target"] = member ? { field: "member_board", ...member } : { field: "master_board" };
    const bound = member && this.supervisor.boundStationLocalPrompt(member.session_id, ref.station_id);
    return this.reviewPrompts(front, options, version, [{ target, candidate: content }], {
      master: master.content, contextVersion: `${ref.revision}:${master.version}:${previous.version}${bound ? `:${bound.prefix}` : ""}`,
      previousBoard: previous.content, boundLocal: bound?.content,
    })!.then(decision => () => {
      options.signal?.throwIfAborted();
      this.checkPromptSnapshot(ref, master.version);
      if (member) {
        this.boards.preflightSession(ref, member.owner, member.session_id, content, previous.version);
        if (this.supervisor.boundStationLocalPrompt(member.session_id, ref.station_id)?.prefix !== bound?.prefix)
          fail("REVISION_CONFLICT", ref.revision);
      }
      enforceReview(decision);
      return decision;
    });
  }

  private async dispatch(name: string, p: any, rec: Rec, front: Front, claimRevised?: (ref: StationRef) => void,
    renderedPrompt?: string, promptFront: OperationOptions = {}, preflight?: () => void): Promise<any> {
    const { promiseCommit, promiseScope, jaxonCaller } = promptFront;
    switch (name) {
      case "session_start": {
        const ref = p.station === undefined ? undefined : this.stations.resolve(p.station);
        if (front === "human" && p.refs?.length) await this.checkConsoleReferences(p, p.workspace, ref);
        if (!ref) {
          const stations = this.stations.all().filter((s) => s.agents.includes(p.agent)).map(({ station_id, name }) => ({ station_id, name }));
          const result = await this.supervisor.startSession(p, rec, undefined, { master: front === "master", renderedPrompt, commit: promiseCommit });
          return stations.length ? { ...result, station_hint: { stations, advice: "Prefer running this agent in a matching Station." } } : result;
        }
        await this.waitForPendingCueNew(ref, p.agent);
        const session_id = allocateSessionId();
        // One lock covers the per-role limit and creation; a full role fails before any session exists.
        const admission = this.activity.admitStart(ref, p.agent, session_id, { reportPending: front === "master" });
        try {
          const result = await this.supervisor.startSession(p, rec, { ref: stationRef(this.activity.frozen(ref) ?? ref), session_id,
            validate: () => this.activity.validateAdmittedStart(ref, p.agent), started: admission.release }, { master: front === "master", renderedPrompt, commit: promiseCommit });
          const refs = this.dispatchRefs(p, { workspace: p.workspace, station: stationRef(ref), session_id }).map((item) => item.object);
          const candidates = this.supervisor.reuseCandidates(session_id, refs);
          if (candidates.length) continuityLedger.record({ kind: "reuse_missed", station_id: ref.station_id,
            agent: p.agent, session_id, actor: front, candidates: candidates.map((candidate) => candidate.session_id) });
          return { ...result, ...(candidates.length ? { reuse_candidates: candidates } : {}) };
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
        const source = sourceSession?.meta;
        if (front === "human" && p.refs?.length && source && !source.cue_new_pending) {
          const ref = source.station ? this.stations.resolve(source.station.station_id) : undefined;
          await this.checkConsoleReferences(p, p.workspace ?? source.workspace, ref);
        }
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
        if (!source?.station) return this.withCopyAdvice(await this.supervisor.duplicateSession(p.source, p, rec, undefined, { master: front === "master", renderedPrompt, commit: promiseCommit }));
        const ref = this.stations.resolve(source.station.station_id);
        await this.waitForPendingCueNew(ref, source.agent);
        const session_id = allocateSessionId();
        const admission = this.activity.admitStart(ref, source.agent, session_id, { reportPending: front === "master" });
        try {
          return this.withCopyAdvice(await this.supervisor.duplicateSession(p.source, p, rec, {
            ref: stationRef(this.activity.frozen(ref) ?? ref), session_id,
            validate: () => this.activity.validateAdmittedStart(ref, source.agent), started: admission.release,
          }, { master: front === "master", renderedPrompt, commit: promiseCommit }));
        } finally { admission.release(); }
      }
      case "session_send": return this.sendWithContinuity(p, rec, front, claimRevised, renderedPrompt, promiseCommit);
      case "session_reply": {
        const accepted = () => this.publishIntervention(this.supervisor.sessions.get(p.session_id)?.meta, front === "human", "session_reply");
        return this.supervisor.replyToSession(p, accepted, promiseCommit);
      }
      case "session_interrupt": {
        const accepted = () => this.publishIntervention(this.supervisor.sessions.get(p.session_id)?.meta, front === "human", "session_interrupt");
        return this.supervisor.interruptSession(p, accepted, promiseCommit);
      }
      case "session_close": {
        const session = this.supervisor.sessions.get(p.session_id);
        const ref = session?.meta.station;
        const result = await this.supervisor.closeSession(p.session_id, ref && claimRevised ? () => claimRevised(ref) : undefined, promiseCommit);
        this.checkpointFeeds.delete(`session:${p.session_id}`);
        const handoff = this.handoffFor(session);
        return { ...result, ...(handoff ? { handoff } : {}) };
      }
      case "session_abort_resolve": {
        const stations = new Set<string>();
        const authorize = (sessionId: string) => {
          if (front !== "master") return false;
          const stationId = this.supervisor.sessions.get(sessionId)?.meta.station?.station_id;
          if (stationId) stations.add(stationId);
          return true;
        };
        const result = await this.supervisor.resolveAborts(p.abort_ids, "master", authorize, promiseCommit);
        for (const stationId of stations) this.stationChanged(stationId);
        return result;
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
        const { context_revision: _, promise_revision: _promiseRevision, ...publicVersion } = version;
        return { ...publicVersion, agents: version.agents.map((agent) => {
          const policy = store.sessionSwitchFields(agent);
          try { return { name: agent, readiness: this.readiness.status(agent).readiness, ...policy }; }
          catch (e) { if (e instanceof OpError && e.code === "PRESET_NOT_FOUND") return { name: agent, readiness: "missing", ...policy }; throw e; }
        }), revisions: this.stations.revisions(ref), members, station_context: stationContext(snapshot, "requested"),
        lint: lint(version.station_md), ...(front === "human" ? { cue_log: this.cues.list(ref),
          ...(promptFront.consoleBrowser ? { prompt_review_audit: this.promptReview.list(ref.station_id) } : {}) } : {}) };
      }
      case "station_create": {
        const draft = this.stations.prepareCreate(p);
        const review = this.reviewPrompts(front, promptFront, draft, this.excludeDirectConsoleEdits(front, promptFront, this.stationPromptCandidates(draft), p));
        const decision = review ? await review : undefined;
        if (review) promptFront.signal?.throwIfAborted();
        preflight?.();
        this.stations.prepareCreate(p, undefined, draft.station_id);
        enforceReview(decision);
        const result = this.stations.create(p, allocated => rec({ ...allocated }), undefined, promiseCommit, draft.station_id);
        this.boards.ensure(result);
        this.stationChanged(result.station_id);
        return withReviewWarning(result, decision);
      }
      case "station_duplicate": {
        const sourceRef = this.stations.resolve(p.source);
        const source = this.stations.version(sourceRef, p.from_revision);
        const mapping: Record<string, string> = p.agent_map ?? {};
        for (const role of Object.keys(mapping))
          if (!source.agents.includes(role)) fail("INVALID_ARGUMENT", `Unknown source role: ${role}`, { role });
        const targetRole = (agent: string) => Object.hasOwn(mapping, agent) ? mapping[agent]! : agent;
        const agents = source.agents.map(targetRole);
        const local_prompts = Object.fromEntries(Object.entries(source.local_prompts).map(([agent, prompt]) => [targetRole(agent), prompt.content]));
        const include = p.include_boards ?? "none";
        const copies = include === "none" ? [] : [{ owner: "master", content: this.boards.contentForDuplicate(sourceRef, "master") }];
        const creation = { name: p.name, description: p.description ?? source.description,
          station_md: p.station_md ?? source.station_md, agents, local_prompts,
          blocked_terms: p.blocked_terms ?? source.blocked_terms, mode: p.mode, coordination: p.coordination,
          duplicated_from: { station_id: source.station_id, revision: source.revision } };
        const draft = this.stations.prepareCreate(creation, source);
        const review = this.reviewPrompts(front, promptFront, draft, [
          ...this.excludeDirectConsoleEdits(front, promptFront, this.stationPromptCandidates(draft), { station_md: p.station_md }),
          ...copies.map(copy => ({ target: { field: "master_board" as const }, candidate: copy.content })),
        ], { master: copies[0]?.content });
        const decision = review ? await review : undefined;
        if (review) {
          promptFront.signal?.throwIfAborted();
          this.stations.checkRevision(this.stations.resolve(sourceRef.station_id), sourceRef.revision);
          if (copies.length && this.boards.contentForDuplicate(sourceRef, "master") !== copies[0]!.content)
            fail("REVISION_CONFLICT", sourceRef.revision);
        }
        preflight?.();
        this.stations.prepareCreate(creation, source, draft.station_id);
        enforceReview(decision);
        const created = this.stations.create(creation, undefined, source, promiseCommit, draft.station_id);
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
        return withReviewWarning(result, decision);
      }
      case "station_update": {
        if (p.description === undefined && p.station_md === undefined && p.agents === undefined && p.local_prompts === undefined && p.from_revision === undefined && p.blocked_terms === undefined && p.coordination === undefined && p.prompt_review === undefined)
          fail("INVALID_PARAMS", "", { fields: ["description", "station_md", "agents", "local_prompts", "blocked_terms", "coordination", "from_revision"] });
        const ref = this.stations.resolve(p.station);
        const draft = this.stations.prepareUpdate(ref, p);
        const candidates = this.excludeDirectConsoleEdits(front, promptFront, this.stationPromptCandidates(draft, draft.current, p), p);
        let decision: Awaited<ReturnType<PromptReview["check"]>> | undefined;
        if (candidates.length && draft.current.prompt_review.enabled) {
          const master = this.boards.preflightMaster(ref, "");
          decision = await this.reviewPrompts(front, promptFront, { ...draft, prompt_review: draft.current.prompt_review, station_id: ref.station_id, revision: ref.revision }, candidates,
            { master: master.content, contextVersion: `${ref.revision}:${master.version}`, previous: draft.current });
          promptFront.signal?.throwIfAborted();
          this.checkPromptSnapshot(ref, master.version);
          preflight?.();
          this.stations.prepareUpdate(ref, p);
          enforceReview(decision);
        }
        // A live-only edit must not consume a queued revision notice or close a pending change.
        const liveOnly = isLiveOnlyUpdate(p);
        this.activity.frozen(ref); // Materialize the old snapshot before publishing a new CURRENT.
        const previous = this.stations.version(ref).blocked_terms; // LIVE list before this update, not the from_revision base.
        const result = this.stations.update(ref, p, (allocated) => rec({ ...allocated }), promiseCommit);
        const switched = liveOnly ? "now" : this.activity.trySwitch(ref);
        const takes_effect = switched === "no_change" && (!sameBlockedTerms(previous, result.blocked_terms) || p.coordination !== undefined) ? "now" : switched;
        if (takes_effect === "switched") claimRevised?.(ref);
        this.stationChanged(ref.station_id);
        return withReviewWarning({ ...result, takes_effect }, decision);
      }
      case "station_delete": {
        const ref = this.stations.resolve(p.station);
        this.stations.checkRevision(ref, p.expected_rev);
        const sessions = this.activity.inUse(ref.station_id).map(({ session_id, agent, status }) => ({ session_id, agent, status }));
        if (sessions.length) fail("STATION_IN_USE", ref.name, { sessions });
        const result = { deleted: true, station_id: ref.station_id };
        if (!promiseCommit) rec(result);
        this.stations.delete(ref, promiseCommit);
        if (promiseCommit) rec(result);
        this.checkpointFeeds.delete(`station:${ref.station_id}`);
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
          const cleared = this.boards.clear(ref, p.owners, writer, rec, promiseCommit);
          this.stationChanged(ref.station_id);
          // A clear allocates a new version per board; publish each one so a waiter sees the reset.
          for (const target of cleared.cleared) this.publishBoardUpdate(ref.station_id, target, this.boards.own(ref, target).version, writer);
          return cleared;
        }
        if (front === "human" && p.session_id !== undefined) {
          const entry = this.boards.activeEntry(ref, p.session_id, p.owner);
          const updatedBy = { kind: "human" as const, session_id: entry.session_id };
          const review = this.reviewBoard(front, promptFront, ref, p.content, p.expected_version, entry);
          const checked = review ? await review : undefined;
          this.boards.activeEntry(ref, p.session_id, entry.owner);
          const decision = checked?.();
          const written = this.boards.writeSession(ref, entry.owner, p.content, updatedBy, p.expected_version, rec);
          this.stationChanged(ref.station_id);
          this.publishBoardUpdate(ref.station_id, entry.owner, written.version, updatedBy);
          return withReviewWarning(written, decision);
        }
        if (owner !== "master" || p.session_id !== undefined) fail("BOARD_FORBIDDEN", owner, { owner });
        const review = this.reviewBoard(front, promptFront, ref, p.content, p.expected_version);
        const checked = review ? await review : undefined;
        preflight?.();
        const decision = checked?.();
        const written = this.boards.write(ref, owner, p.content, writer, p.expected_version, rec, promiseCommit);
        this.stationChanged(ref.station_id);
        this.publishBoardUpdate(ref.station_id, owner, written.version, writer);
        return withReviewWarning(written, decision);
      }
      case "ask_jaxon": return this.supervisor.askJaXon(p, rec, jaxonCaller);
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
        this.validateNativeBinding(p.connection ?? (p.files?.["harness.json"] ? JSON.parse(p.files["harness.json"]).connection : undefined));
        const settings: any = {
          ...(p.provider ? { defaultProvider: p.provider } : {}), ...(p.model ? { defaultModel: p.model } : {}),
          ...(p.thinking !== undefined ? { defaultThinkingLevel: p.thinking } : this.connections.getNative(p.connection ?? "") ? {} : { defaultThinkingLevel: "medium" }), defaultTools: p.tools ?? ["read", "edit", "write", "bash", "grep", "find", "ls"], quietStartup: true,
        };
        const files: store.Patch = { "settings.json": json(settings), ...(p.files ?? {}) };
        if (p.instructions !== undefined) files["APPEND_SYSTEM.md"] = p.instructions + "\n";
        if (p.connection !== undefined) {
          files["harness.json"] = json({ connection: p.connection });
          const custom = store.revisionForConnection(JSON.parse(files["settings.json"]!), p.connection);
          files["settings.json"] = json(custom.settings);
          if (custom.modelsJson && !files["models.json"]) files["models.json"] = custom.modelsJson;
        }
        const result = await store.createPreset(p.name, files, p.description, p.session_switch, promiseCommit);
        return { ...result, readiness: this.readiness.status(p.name).readiness };
      }
      case "agent_duplicate": {
        this.validateNativeBinding(p.connection ?? (p.patch?.["harness.json"] ? JSON.parse(p.patch["harness.json"]).connection
          : store.harnessOf(store.current(p.source, p.from_revision).dir).connection));
        const result = await store.duplicatePreset(p.source, p.name, p, promiseCommit);
        return { ...result, readiness: this.readiness.status(p.name).readiness };
      }
      case "agent_update": {
        const applyTo = p.apply_to_sessions as "all" | "none" | string[] | undefined;
        const tierBefore = p.session_switch !== undefined ? store.sessionSwitchFields(p.name).session_switch : undefined;
        const edits = changesPreset(p);
        if (promiseCommit && !edits) {
          if (p.source_revision === undefined && applyTo === undefined) fail("INVALID_ARGUMENT");
          const scope = promiseScope!;
          const selected = this.scopedSourceTargets(p.name, applyTo ?? "all", scope);
          return store.withCurrentPreset(p.name, p.expected_rev, async current => {
            const target = p.source_revision === undefined ? readSourceLayer(current.dir, current.rev) : sourceOfRevision(p.name, p.source_revision);
            const info = store.getPresetRedacted(p.name, false);
            const commit: PromiseCommit = effect => {
              const live = store.current(p.name);
              if (p.expected_rev !== undefined && live.rev !== p.expected_rev)
                fail("REVISION_CONFLICT", `current is ${live.rev}`);
              this.scopedSourceTargets(p.name, selected, scope);
              return promiseCommit(effect);
            };
            const switchResult = await this.applySourceToSessions(p.name, target, selected, commit);
            return { name: p.name, description: info.description, preset_id: info.preset_id, revision: info.revision,
              connection: info.connection, ...store.sessionSwitchFields(p.name), readiness: this.readiness.status(p.name).readiness,
              switch: switchResult };
          });
        }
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
        if (!edits)
          fail("INVALID_PARAMS", "Specify a nonempty patch, description, connection, from_revision, or session_switch");
        const before = sourceOfRevision(p.name);
        const targetBinding = p.connection !== undefined ? p.connection : files["harness.json"]
          ? JSON.parse(files["harness.json"]).connection : p.from_revision ? store.harnessOf(store.current(p.name, p.from_revision).dir).connection : before.connection;
        if (targetBinding !== before.connection) this.validateNativeBinding(targetBinding);
        if (p.connection !== undefined) files["harness.json"] = json({ connection: p.connection });
        const bound = p.connection !== undefined ? p.connection : store.harnessOf(store.current(p.name).dir).connection;
        if (p.connection !== undefined || (bound && (files["settings.json"] || p.patch?.["harness.json"]))) {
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
        let publishedSwitch: Awaited<ReturnType<OperationsCore["applySourceToSessions"]>> | undefined;
        const checkDraft = promiseCommit ? (draft: string, revision: string, base: store.RevisionInfo) => {
          const selection = applyTo ?? (sameSourceFields(readSourceLayer(draft, revision), readSourceLayer(base.dir, base.rev)) ? "none" : "all");
          const targets = this.scopedSourceTargets(p.name, selection, promiseScope!);
          targets.sort((a, b) => (this.supervisor.sessions.get(a)?.meta.created_at ?? 0) -
            (this.supervisor.sessions.get(b)?.meta.created_at ?? 0) || a.localeCompare(b, "en"));
          store.stagePublishedSourceApplication(draft, targets);
        } : undefined;
        const finish = promiseCommit ? async (current: store.RevisionInfo) => {
          const outcomes: Awaited<ReturnType<SessionSupervisor["applySources"]>> = [];
          await store.finishPublishedSourceApplications(current, async (dir, revision, id) => {
            const result = await this.supervisor.applySources([id], readSourceLayer(dir, revision));
            if (revision === current.rev) outcomes.push(...result);
          });
          if (outcomes.length) publishedSwitch = this.summarizeSourceApplication(readSourceLayer(current.dir, current.rev), outcomes);
        } : undefined;
        const result = await store.updatePresetRevision(p.name, files, p.expected_rev, p.description, p.from_revision, p.session_switch,
          promiseCommit, checkDraft, Boolean(promiseCommit), finish);
        this.recordTierChange(p.name, tierBefore, store.sessionSwitchFields(p.name).session_switch, front);
        const after = sourceOfRevision(p.name, result.revision);
        const selection = applyTo ?? (sameSourceFields(before, after) ? "none" : "all");
        const switchResult = promiseCommit ? publishedSwitch : selection === "none" ? undefined
          : await this.applySourceToSessions(p.name, after, selection);
        return { ...result, readiness: this.readiness.status(p.name).readiness, ...(switchResult ? { switch: switchResult } : {}) };
      }
      case "agent_delete": {
        const result = await store.deletePreset(p.name, p.expected_rev, promiseCommit);
        return result;
      }
      case "agent_test": {
        const status = await this.readiness.test(p.name, p.wait_ms, promiseCommit);
        // A finished test decides awaiting_ready switches now, not on the next background tick.
        if (!promiseCommit) await this.supervisor.settlePendingSourceSwitches(p.name);
        return status;
      }
      case "connection_list": return { connections: this.connections.list() };
      case "service_status": return { ...(this.serviceInfo?.() ?? { console_url: this.connections.consoleUrl, sessions: this.supervisor.sessionCounts() }),
        dispatch_gate_clerk: this.clerk.status(), continuity_gate: continuityGate(), blocked_terms: getBlockedTerms(),
        native_model_catalog: nativeModelCatalog.status() };
      case "connection_create": return p && Object.hasOwn(p, "kind") ? this.connections.createNative(p) : this.connections.startCreate(p);
      case "connection_detect": return this.connections.detectNative(p);
      case "connection_update": {
        const { connection_id, ...patch } = p;
        return this.connections.updateNative(connection_id, patch);
      }
      case "connection_confirm_terms": {
        const { connection_id, terms_revision, ...unknown } = p;
        if (Object.keys(unknown).length) fail("INVALID_ARGUMENT");
        return this.connections.confirmNativeTerms(connection_id, terms_revision);
      }
      case "connection_relogin": return this.connections.startRelogin(p.connection_id, p);
      case "connection_test": return this.connections.getNative(p.connection_id) ? this.connections.checkNative(p.connection_id) : this.connections.checkConnection(p.connection_id);
      case "connection_delete": return this.connections.deleteConnection(p.connection_id);
      case "connection_rename": return this.connections.getNative(p.connection_id) ? this.connections.updateNative(p.connection_id, { label: p.label }) : this.connections.renameConnection(p.connection_id, p.label);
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
