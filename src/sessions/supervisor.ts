import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { performance } from "node:perf_hooks";
import { waitForChange, type WaitOptions } from "../ops/wait.ts";
import { stationRef, type MemberCredentials } from "../stations/activity.ts";
import type { StationRef } from "../stations/station-store.ts";
import * as store from "../agents/directory-store.ts";
import { JAXON, STATE } from "../agents/directory-store.ts";
import { ConnectionManager } from "../connections/manager.ts";
import { ReadinessService } from "../readiness/service.ts";
import { fail } from "../ops/errors.ts";
import { buildLaunchSpec } from "../environment/pi-launch-spec.ts";
import { RELEASE } from "../root.ts";
import type { ActivityRegistry } from "../daemon/activity.ts";
import { hasLocalModelEndpoint } from "../environment/local-model-endpoint.ts";
import { PiTerminalHost } from "../pi-host/interactive-client.ts";
import { readFromByteOffset, truncatePartialTail } from "../pi-host/event-tailer.ts";
import { branch, findPersistedUser, readEntries, type Content } from "../pi-host/history-reader.ts";
import { sumUsage } from "./usage-ledger.ts";
import { AssistantUsageLog, type UsageBounds, type UsageRecord, type UsageSession } from "./dashboard-usage.ts";

const SESSIONS = path.join(STATE, "sessions");
const IDLE_MS = 5 * 60_000;
const INPUT_TIMEOUT_MS = 72 * 60 * 60_000;
const TICK_MS = 500;
const START_TIMEOUT_MS = 60_000;
const ACK_TIMEOUT_MS = 10_000;
const REPLY_TIMEOUT_MS = 3_000;
const STOP_TIMEOUT_MS = 20_000;
const CONSOLE_HISTORY_SIZE = 30;
const STEER_TIMEOUT_MS = 15_000;
const MAX_QUEUED_TURNS = 8;
const MAX_PENDING_CUES = 20;
const BUSY = ["starting", "running", "stopping", "waiting_input"];
const LIVE = [...BUSY, "idle"];
const pollBusy = (status: string) => status === "starting" || status === "running" || status === "stopping";
const endReason = (status: string) => status === "waiting_input" ? "waiting_input" as const : "turn_end" as const;
const noCount = <T>(fn: () => T) => fn();
const historyEntries = (entries: any[]) => entries.filter((e) => ["message", "compaction", "branch_summary"].includes(e.type));
const milliseconds = (time: unknown) => typeof time === "number" ? time : typeof time === "string" ? Date.parse(time) : NaN;
const tokenHash = (token: string) => createHash("sha256").update(token).digest();
export const allocateSessionId = () => `ses_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
const EXT = Object.fromEntries(Object.entries(MIME).map(([e, m]) => [m, e]));
const ANSWER_FOR_KIND: Record<string, string> = { select: "select_index", confirm: "confirm", input: "text", editor: "text" };
const MB = 1024 * 1024;
const missingFile = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException)?.code ?? "");
const within = (root: string, file: string) => {
  const rel = path.relative(root, file);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
};

type Rec = (patch: Record<string, unknown>) => void;
type MemberStart = { ref: StationRef; session_id: string; seat: boolean; renewedFrom?: string; validate: () => void; started: () => void };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const writeJson = (file: string, data: unknown) => {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
  fs.renameSync(`${file}.tmp`, file);
};
const readJson = (file: string) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null);

/** Kills a recorded PID only if that process really belongs to the given instance (PIDs get reused). */
function killOwned(pid: number, instanceId: string) {
  try {
    if (fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`MCP_INSTANCE_ID=${instanceId}`)) process.kill(pid, "SIGKILL");
  } catch {}
}

class ManagedSession {
  dir: string;
  meta: any;
  host?: PiTerminalHost;
  ready = false;
  ticking = false;
  drainScheduled = false;
  lastStop: string | null = null;
  lastScreen?: string;
  watcher?: fs.FSWatcher;
  listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private savedStatus: string;
  private onSave: (s: ManagedSession, before: string) => void;

  constructor(dir: string, meta: any, onSave: (s: ManagedSession, before: string) => void) {
    this.onSave = onSave;
    this.dir = dir;
    this.meta = meta;
    this.savedStatus = meta.status;
  }
  notify() { for (const listener of this.listeners) listener(); }
  /** Serializes every state-changing step of one session. */
  run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => {});
    return p;
  }
  file = (name: string) => path.join(this.dir, name);
  turnState = (turnId: string) => path.join(this.dir, "inbox", `${turnId}.state.json`);
  entries = () => readEntries(this.file("session.jsonl"), this.meta.session_id);
  private assistantUsageLog = new AssistantUsageLog();
  assistantUsage = () => this.assistantUsageLog.read(this.file("session.jsonl"));
  save() {
    this.meta.updated_at = Date.now();
    writeJson(this.file("meta.json"), this.meta);
    const before = this.savedStatus;
    this.savedStatus = this.meta.status;
    this.onSave(this, before);
    this.notify();
  }
  set(patch: Record<string, unknown>) {
    Object.assign(this.meta, patch);
    this.save();
  }
}

export class SessionSupervisor {
  sessions = new Map<string, ManagedSession>();
  verifying = new Set<string>();
  onStationStatus?: (ref: StationRef, before: string, after: string) => void;
  beforeMemberLaunch?: (ref: StationRef) => StationRef;
  private readonly admission: ActivityRegistry;
  private readonly activeLeases = new Map<string, () => void>();
  private onSave = (s: ManagedSession, before: string) => {
    const after = s.meta.status;
    if (before !== after) this.syncSessionLease(s);
    if (s.meta.station && before !== after) this.onStationStatus?.(s.meta.station, before, after);
    this.scheduleDrain(s);
  };

  /** Only one host may own state/: the lock is kernel-held and vanishes with its process. */
  private connections: ConnectionManager;
  private readiness: ReadinessService;
  constructor(connections: ConnectionManager, readiness: ReadinessService, admission: ActivityRegistry) {
    this.admission = admission;
    this.connections = connections;
    this.readiness = readiness;
    fs.mkdirSync(SESSIONS, { recursive: true });
    for (const id of fs.readdirSync(SESSIONS)) {
      const meta = readJson(path.join(SESSIONS, id, "meta.json"));
      if (!meta) continue;
      const s = new ManagedSession(path.join(SESSIONS, id), meta, this.onSave);
      this.sessions.set(id, s);
      this.syncSessionLease(s);
    }
    setInterval(() => this.tick(), TICK_MS).unref();
  }

  private syncSessionLease(s: ManagedSession) {
    const id = s.meta.session_id;
    this.activeLeases.get(id)?.();
    this.activeLeases.delete(id);
    if (BUSY.includes(s.meta.status)) this.activeLeases.set(id, this.admission.enter(`session:${id}:${s.meta.status}`));
  }

  /** Start only once the Station hooks are wired and the full roster of sessions is loaded. */
  recoverOnStartup() {
    for (const s of this.sessions.values()) {
      if (!LIVE.includes(s.meta.status)) {
        if (s.meta.status === "dormant" && (s.meta.queue ?? []).length) this.scheduleDrain(s);
        continue;
      }
      for (const pid of s.meta.pids ?? []) killOwned(pid, s.meta.instance_id);
      const done = this.admission.enter(`session_recovery:${s.meta.session_id}`);
      s.run(() => {
        this.pump(s);
        return this.recover(s, "HOST_RESTARTED");
      }).catch((error) => console.error("Recovering session", s.meta.session_id, error)).finally(done);
    }
  }

  async hibernateIdle() {
    for (const s of this.sessions.values()) {
      if (s.meta.status !== "idle" || (s.meta.queue ?? []).length) continue;
      await s.run(async () => {
        if (s.meta.status !== "idle" || (s.meta.queue ?? []).length) return;
        await this.stopProcess(s);
        s.set({ status: "dormant" });
      });
    }
  }

  sessionCounts() {
    const counts: Record<string, number> = {};
    for (const s of this.sessions.values()) counts[s.meta.status] = (counts[s.meta.status] ?? 0) + 1;
    return counts;
  }

  allMetadata() {
    return [...this.sessions.values()].map((s) => s.meta);
  }

  usageFor(sessionId: string) {
    return sumUsage(this.get(sessionId).entries());
  }

  dashboardUsage(bounds: UsageBounds | null): UsageRecord[] {
    const records: UsageRecord[] = [];
    for (const s of this.sessions.values()) {
      const { session_id, agent, task_id, status, station } = s.meta;
      const session: UsageSession = { session_id, agent, task_id, status,
        station: station ? { station_id: station.station_id, name: station.name } : undefined };
      for (const entry of s.assistantUsage()) {
        if (bounds && (entry.ts === null || entry.ts < bounds.start || entry.ts >= bounds.end)) continue;
        records.push({ ...entry, session });
      }
    }
    return records;
  }

  async screen(sessionId: string) {
    const s = this.get(sessionId);
    if (!s.host) return { screen: "", alive: false };
    const result = await s.host.screen();
    return { screen: result.screen, alive: result.alive };
  }

  private credentialBlock(agent: string, connection: string | null, operation: string, args: unknown): never {
    const cur = connection ? null : store.current(agent);
    const provider = connection ? this.connections.get(connection).provider : store.settingsOf(cur!.dir).defaultProvider ?? null;
    const base = this.connections.consoleUrl;
    const action = connection
      ? `Re-login connection ${connection} for agent ${agent} (${provider}).`
      : `Create or select a ${provider} connection and bind it to agent ${agent}.`;
    const user_action = `${action} Open ${base}/connections, then check ${base}/agents/${encodeURIComponent(agent)}. After the connection is active and the agent is ready, retry the original operation with the same arguments.`;
    return fail("NEEDS_HUMAN_AUTH", user_action, {
      blocked: true, agent, provider, connection_id: connection,
      console_url: `${base}/agents/${encodeURIComponent(agent)}`, connections_url: `${base}/connections`,
      user_action, message_for_user: user_action,
      resume: { operation, arguments: args },
    });
  }

  private gateSnapshot(s: ManagedSession, operation: string, args: unknown) {
    const connection = store.snapshotConnection(path.join(s.dir, "preset-snapshot"));
    if (connection && this.connections.getStatus(connection) !== "active") this.credentialBlock(s.meta.agent, connection, operation, args);
  }

  private gatePreset(agent: string, operation: string, args: unknown) {
    const status = this.readiness.status(agent);
    if (status.readiness === "ready") return;
    const cur = store.current(agent);
    const settings = store.settingsOf(cur.dir);
    if (!settings.defaultProvider || !settings.defaultModel)
      fail("AGENT_NOT_READY", status.reason ?? agent, { readiness: status.readiness, reason: status.reason ?? null, hint: "agent_update" });
    const connection = store.harnessOf(cur.dir).connection;
    if (connection && this.connections.getStatus(connection) !== "active") this.credentialBlock(agent, connection, operation, args);
    if (!connection && !hasLocalModelEndpoint(cur.dir, settings.defaultProvider, settings.defaultModel))
      this.credentialBlock(agent, null, operation, args);
    fail("AGENT_NOT_READY", status.reason ?? agent, { readiness: status.readiness, reason: status.reason ?? null, hint: "agent_test" });
  }

  // ---------- public operations ----------
  prepareStart(p: any) {
    if (p.agent === JAXON) fail("JAXON_USE_ASK_JAXON");
    this.gatePreset(p.agent, "session_start", p);
    if (!path.isAbsolute(p.workspace)) fail("WORKSPACE_MUST_BE_ABSOLUTE");
    if (!fs.statSync(p.workspace, { throwIfNoEntry: false })?.isDirectory()) fail("INVALID_WORKSPACE");
    return this.buildContent(p.prompt, p.attachments, p.workspace);
  }

  async startSession(p: any, rec: Rec, membership?: MemberStart) {
    const content = this.prepareStart(p);
    const s = await this.createSession(p.agent, p.workspace, p.task_id ?? null, rec, membership);
    const turnId = await s.run(() => this.deliver(s, content, undefined, rec, "session_start", p, membership?.started, membership?.validate));
    return { session_id: s.meta.session_id, turn_id: turnId, task_id: s.meta.task_id, workspace: s.meta.workspace,
      preset_revision: s.meta.preset_revision, status: s.meta.status, leaf_id: s.meta.leaf_id,
      ...(s.meta.station ? { station: stationRef(s.meta.station), seat: s.meta.station.seat ?? true,
        ...(membership?.renewedFrom ? { renewed_from: membership.renewedFrom } : {}) } : {}) };
  }

  async askJaXon(p: any, rec: Rec) {
    const content = this.buildContent(p.text, p.attachments, null);
    let s: ManagedSession;
    if (p.session_id) {
      s = this.get(p.session_id);
      if (s.meta.agent !== JAXON) fail("SESSION_AGENT_MISMATCH");
    } else {
      this.gatePreset(JAXON, "ask_jaxon", p);
      s = await this.createSession(JAXON, store.AGENTS, null, rec);
    }
    const turnId = await s.run(() => this.deliver(s, content, p.resolve_unknown_turn, rec, "ask_jaxon", p));
    return { session_id: s.meta.session_id, turn_id: turnId, status: s.meta.status, leaf_id: s.meta.leaf_id };
  }

  async sendToSession(p: any, rec: Rec, started?: () => void) {
    const s = this.get(p.session_id);
    if (s.meta.agent === JAXON) fail("JAXON_USE_ASK_JAXON");
    const content = this.buildContent(p.prompt, p.attachments, s.meta.workspace);
    return s.run(async () => {
      await this.refresh(s);
      const mode = p.delivery ?? "queued";
      if (BUSY.includes(s.meta.status)) {
        if (mode === "steer") return this.steer(s, p, content, rec);
        const queued = this.enqueueTurn(s, p, content, false);
        rec({ turn_id: queued.turn_id });
        return { turn_id: queued.turn_id, status: s.meta.status, leaf_id: s.meta.leaf_id,
          delivery: "queued", queued: true, queue_position: queued.position };
      }
      const turnId = await this.deliver(s, content, p.resolve_unknown_turn, rec, "session_send", p, started);
      return { turn_id: turnId, status: s.meta.status, leaf_id: s.meta.leaf_id, delivery: "started" };
    });
  }

  replyToSession(p: any) {
    const s = this.get(p.session_id);
    return s.run(async () => {
      await this.refresh(s);
      const req = s.meta.pending_request;
      if (s.meta.status !== "waiting_input" || req?.request_id !== p.request_id) fail("REQUEST_NOT_PENDING");
      const a = p.answer ?? {};
      const given = ["confirm", "select_index", "text"].filter((k) => a[k] !== undefined);
      const want = ANSWER_FOR_KIND[req.kind];
      if (given.length !== 1 || (want && given[0] !== want)) fail("INVALID_ANSWER", `${req.kind} prompt expects ${want ?? "exactly one of confirm, select_index, text"}`);
      if (a.text !== undefined) await s.host!.type(a.text);
      else if (a.select_index !== undefined) await s.host!.keys([...Array(a.select_index).fill("down"), "enter"]);
      else await s.host!.keys([a.confirm ? "enter" : "escape"]);
      // Accepted only once Pi reports the prompt closed.
      const accepted = await this.waitFor(s, () => s.meta.pending_request?.request_id !== p.request_id, REPLY_TIMEOUT_MS);
      return { accepted, status: s.meta.status };
    });
  }

  interruptSession(p: any) {
    const s = this.get(p.session_id);
    return s.run(async () => {
      await this.refresh(s);
      if (s.meta.active_turn_id !== p.turn_id)
        return { status: s.meta.status, last_turn_outcome: s.meta.last_turn_outcome, abort_reason: s.meta.abort_reason ?? null };
      this.cancelQueued(s);
      await this.requestInterrupt(s, p.turn_id, "interrupt");
      return { status: s.meta.status, last_turn_outcome: s.meta.last_turn_outcome, abort_reason: s.meta.abort_reason ?? null };
    });
  }

  closeSession(sessionId: string, onClosed?: () => void) {
    const s = this.get(sessionId);
    return s.run(async () => {
      if (s.meta.status !== "closed") {
        this.cancelQueued(s);
        this.pump(s);
        await this.stopProcess(s);
        this.pump(s); // events written while the process was shutting down
        this.syncDisk(s);
        s.set({ status: "closed", pending_request: null, pending_cues: [], dropped_cues: 0 });
        store.releaseOrphanCredentials(s.meta.preset_id);
      }
      const result = { status: "closed", leaf_id: s.meta.leaf_id, total_usage: sumUsage(s.entries()) };
      // Claim a Station revision from this close before notified readers resume.
      onClosed?.();
      return result;
    });
  }

  sessionAgentNames(): string[] {
    return [...new Set<string>(Array.from(this.sessions.values(), session => session.meta.agent))];
  }

  private effectiveStatus(meta: any) {
    return meta.status === "idle" && (meta.queue?.length ?? 0) ? "running" : meta.status;
  }

  private matching(p: any) {
    return [...this.sessions.values()].filter(({ meta: m }) =>
      (!p.agent || m.agent === p.agent) && (!p.status || this.effectiveStatus(m) === p.status) &&
      (!p.task_id || m.task_id === p.task_id) && (p.station === undefined || m.station?.station_id === p.station) &&
      (p.seat === undefined || (m.station && (m.station.seat ?? true) === p.seat)));
  }

  private sessionSummary(s: ManagedSession) {
    const m = s.meta;
    return { session_id: m.session_id, agent: m.agent, workspace: m.workspace, task_id: m.task_id, status: this.effectiveStatus(m),
      leaf_id: m.leaf_id, has_pending_request: Boolean(m.pending_request), updated_at: m.updated_at,
      queue: (m.queue ?? []).map((item: any, index: number) => ({ turn_id: item.turn_id, position: index + 1 })),
      queued_turns: m.queue?.length ?? 0, pending_cues: m.pending_cues?.length ?? 0,
      last_turn_outcome: m.last_turn_outcome ?? null, abort_reason: m.abort_reason ?? null,
      ...(m.station ? { station: { ...stationRef(m.station), seat: m.station.seat ?? true } } : {}),
      turn_progress: this.turnProgress(s) };
  }

  private subscribe(sessions: ManagedSession[], notify: () => void) {
    for (const s of sessions) s.listeners.add(notify);
    return () => { for (const s of sessions) s.listeners.delete(notify); };
  }

  async listSessions(p: any, options: WaitOptions = {}) {
    const counted = options.counted ?? noCount;
    const start = performance.now();
    const initial = counted(() => this.matching(p).filter((s) => pollBusy(this.effectiveStatus(s.meta))));
    const created = (m: any) => milliseconds(m.created_at) || 0;
    const updated = (m: any) => milliseconds(m.updated_at) || created(m);
    const summary = () => ({ sessions: this.matching(p).sort(({ meta: a }, { meta: b }) =>
      updated(b) - updated(a) || created(b) - created(a) || a.session_id.localeCompare(b.session_id, "en")
    ).map((s) => this.sessionSummary(s)) });
    if (p.wait_ms === undefined) return counted(summary);
    let return_reason: string = initial.length ? "timeout" : "not_busy";
    const left = () => initial.filter((s) => !pollBusy(this.effectiveStatus(s.meta))).map(({ meta: m }) => ({ session_id: m.session_id, status: this.effectiveStatus(m) }));
    const changed = initial.length && p.wait_ms > 0 ? await waitForChange(p.wait_ms,
      (notify) => this.subscribe(initial, notify), () => counted(() => { const items = left(); return items.length ? items : undefined; }),
      () => counted(() => initial.map((s) => ({ session_id: s.meta.session_id, status: s.meta.status, turn_progress: this.turnProgress(s) }))), options) : undefined;
    if (changed) return_reason = changed.some((m) => m.status === "waiting_input") ? "waiting_input" : "turn_end";
    return counted(() => ({ ...summary(), return_reason, waited_ms: Math.round(performance.now() - start), changed: changed ?? [] }));
  }

  private turnProgress(s: ManagedSession, entries?: any[]) {
    if (!pollBusy(this.effectiveStatus(s.meta))) return null;
    const all = entries ?? s.entries();
    const anchor = all.findLastIndex((e) => e.customType === "mcp_turn_intent" && e.data?.turn_id === s.meta.active_turn_id);
    const now = Date.now();
    const started_at = (anchor >= 0 ? milliseconds(all[anchor].timestamp) : NaN) || s.meta.turn_started_at || s.meta.created_at || now;
    let activity = Math.max(started_at, s.meta.turn_event_at ?? 0);
    let assistant_messages = 0, tool_calls = 0;
    let last_tool: string | null = null;
    if (anchor >= 0) for (const e of all.slice(anchor + 1)) {
      if (e.message?.role === "assistant" && Array.isArray(e.message.content)) {
        const visible = e.message.content.filter((c: any) => c.type === "text" || c.type === "toolCall");
        if (!visible.length) continue;
        assistant_messages++;
        for (const c of visible) if (c.type === "toolCall") { tool_calls++; last_tool = c.name; }
      } else if (!["user", "toolResult"].includes(e.message?.role)) continue;
      activity = Math.max(activity, milliseconds(e.timestamp) || 0);
    }
    return { started_at, elapsed_ms: Math.max(0, now - started_at), assistant_messages, tool_calls, last_tool,
      last_activity_ago_ms: Math.max(0, now - activity), queued_turns: s.meta.queue?.length ?? 0 };
  }

  consoleHistoryBefore(sessionId: string, before: string) {
    const s = this.get(sessionId);
    const entries = s.entries();
    const history = historyEntries(branch(entries, entries.at(-1)?.id ?? null));
    const end = history.findIndex((e) => e.id === before);
    if (end < 0) return { history: [], history_before: null, history_reset: true };
    const start = Math.max(0, end - CONSOLE_HISTORY_SIZE);
    return {
      history: history.slice(start, end).map((e) => this.toHistory(s, e, false, [])),
      history_before: start > 0 ? history[start].id : null,
      history_reset: false,
    };
  }

  async readSession(p: any, options: WaitOptions = {}, consoleHistory = false) {
    const counted = options.counted ?? noCount;
    const start = performance.now();
    const s = this.get(p.session_id);
    const view = () => {
      const entries = s.entries();
      const leaf = entries.at(-1)?.id ?? null;
      const viewLeaf = p.at_leaf ?? leaf;
      return { entries, leaf, viewLeaf, br: branch(entries, viewLeaf) };
    };
    let cur: any = null;
    if (p.after) {
      try {
        cur = JSON.parse(Buffer.from(p.after, "base64url").toString());
        if (!cur || !(cur.last_entry_id === null || typeof cur.last_entry_id === "string") || !Number.isSafeInteger(cur.last_event_seq)) throw new Error();
      } catch { fail("INVALID_PARAMS", "Invalid session cursor"); }
    }
    const busy = pollBusy(this.effectiveStatus(s.meta));
    const queuedTurnAtEntry = s.meta.status === "idle" && (s.meta.queue ?? []).length ? s.meta.queue[0].turn_id : null;
    const trackChanges = p.wait_until === "change";
    const initialLeaf = trackChanges && busy ? counted(() => view().br.at(-1)?.id ?? null) : null;
    const base = cur ?? { last_entry_id: initialLeaf, last_event_seq: s.meta.event_seq ?? 0 };
    const check = (leaf: string | null) => {
      if (queuedTurnAtEntry && s.meta.turn_outcomes?.[queuedTurnAtEntry]) return "turn_end" as const;
      if (!queuedTurnAtEntry && !pollBusy(s.meta.status)) return endReason(s.meta.status);
      if (trackChanges && ((s.meta.event_seq ?? 0) > base.last_event_seq || leaf !== base.last_entry_id))
        return "change" as const;
      return undefined;
    };
    const return_reason = !busy ? "not_busy" : counted(() => check(initialLeaf)) ?? ((p.wait_ms ?? 0) > 0 ? await waitForChange(p.wait_ms,
      (notify) => this.subscribe([s], notify), () => counted(() => {
        // A bridge event may reach disk before its native entry. Compare against
        // the actual branch only on a suspected leaf change, not on every wakeup.
        const suspect = trackChanges && p.at_leaf === undefined && (s.meta.leaf_id ?? null) !== base.last_entry_id;
        return check(suspect && pollBusy(s.meta.status) ? view().br.at(-1)?.id ?? null : initialLeaf);
      }),
      () => counted(() => ({ status: this.effectiveStatus(s.meta), turn_progress: this.turnProgress(s) })), options) : undefined) ?? "timeout";
    const waited_ms = Math.round(performance.now() - start);
    return counted(() => {
      const v = view();
      const idx = cur ? v.br.findIndex((e) => e.id === cur.last_entry_id) : -1;
      const historyReset = Boolean(cur?.last_entry_id) && idx < 0;
      const start = idx >= 0 ? idx + 1 : !cur && !consoleHistory ? -20 : 0;
      const entries = historyEntries(v.br.slice(start));
      // Limit snapshots, not deltas: a cursor for an empty branch is still a valid baseline.
      const bounded = consoleHistory && (!cur || historyReset);
      const window = bounded ? entries.slice(-CONSOLE_HISTORY_SIZE) : entries;
      const images: any[] = [];
      const history = window.map((e) => this.toHistory(s, e, p.include_inline_images !== false, images));
      const intent = v.entries.findIndex((e) => e.customType === "mcp_turn_intent" && e.data?.turn_id === s.meta.active_turn_id);
      const task = s.meta.task_id ? [...this.sessions.values()].filter((o) => o.meta.task_id === s.meta.task_id).flatMap((o) => o.entries()) : v.entries;
      const result = {
        status: this.effectiveStatus(s.meta), turn_id: s.meta.active_turn_id, turn_delivery: s.meta.delivery?.stage ?? null,
        last_turn_outcome: s.meta.last_turn_outcome, abort_reason: s.meta.abort_reason ?? null,
        last_error: s.meta.last_error ?? null, error_code: s.meta.error_code ?? null,
        queue: (s.meta.queue ?? []).map((item: any, index: number) => ({ turn_id: item.turn_id, position: index + 1 })),
        queued_turns: s.meta.queue?.length ?? 0, turn_outcomes: this.visibleTurnOutcomes(s), pending_cues: s.meta.pending_cues?.length ?? 0,
        unknown_turn: s.meta.unknown_turn ?? null, leaf_id: v.leaf, view_leaf_id: v.viewLeaf, pending_request: s.meta.pending_request ?? null,
        history, ...(consoleHistory ? { history_before: bounded && entries.length > window.length ? window[0].id : null } : {}),
        history_reset: historyReset,
        return_reason, waited_ms, turn_progress: this.turnProgress(s, v.entries),
        usage: { current_turn: sumUsage(intent >= 0 ? v.entries.slice(intent) : []), session_total: sumUsage(v.entries), task_total: sumUsage(task) },
        // Do not delay an event-driven result with a round-trip to the PTY.
        screen: ["waiting_input", "failed"].includes(s.meta.status) ? s.lastScreen : undefined,
        cursor: Buffer.from(JSON.stringify({ view_leaf_id: v.viewLeaf, last_entry_id: v.br.at(-1)?.id ?? null, last_event_seq: s.meta.event_seq ?? 0 })).toString("base64url"),
      };
      return { result, images };
    });
  }

  memberIdentity(credentials: MemberCredentials) {
    const s = typeof credentials.session_id === "string" ? this.sessions.get(credentials.session_id) : undefined;
    const m = s?.meta;
    if (!m?.station || !/^[a-f0-9]{64}$/.test(m.station.member_token_sha256) || typeof credentials.member_token !== "string" ||
        typeof credentials.instance_id !== "string" || credentials.instance_id !== m.instance_id ||
        !["starting", "running", "waiting_input"].includes(m.status) ||
        !timingSafeEqual(tokenHash(credentials.member_token), Buffer.from(m.station.member_token_sha256, "hex")))
      return fail("MEMBER_NOT_ACTIVE", "Member identity is invalid or not active", { session_id: credentials.session_id });
    return { station: stationRef(m.station), session_id: m.session_id as string, agent: m.agent as string,
      seat: m.station.seat ?? true };
  }

  /** Background: consume events without waiting for callers, then put long-idle sessions to sleep. */
  private tick() {
    for (const s of this.sessions.values()) {
      if (!s.host || s.ticking) continue;
      const done = this.admission.tryEnter(`session_tick:${s.meta.session_id}`);
      if (!done) return;
      s.ticking = true;
      s.run(async () => {
        await this.refresh(s, !s.watcher);
        if (s.meta.status === "idle" && !(s.meta.queue ?? []).length && Date.now() - (s.meta.last_activity ?? 0) > IDLE_MS) {
          await this.stopProcess(s);
          s.set({ status: "dormant" });
        }
      }).catch(() => {}).finally(() => { s.ticking = false; done(); });
    }
  }

  // ---------- internals ----------
  private get(id: string) {
    return this.sessions.get(id) ?? fail("SESSION_NOT_FOUND", id);
  }

  private async createSession(agent: string, workspace: string, taskId: string | null, rec: Rec,
    membership?: MemberStart) {
    const id = membership?.session_id ?? allocateSessionId();
    const dir = path.join(SESSIONS, id);
    for (const d of ["inbox", "home", "artifacts"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
    const { presetId, rev } = await (async () => {
      try {
        const snapshot = await store.snapshotRevision(agent, path.join(dir, "preset-snapshot"));
        membership?.validate();
        return snapshot;
      } catch (e) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw e;
      }
    })();
    const s = new ManagedSession(dir, {
      session_id: id, agent, workspace, task_id: taskId, preset_id: presetId, preset_revision: rev,
      status: "dormant", instance_id: null, active_turn_id: null, last_turn_outcome: null, leaf_id: null,
      event_offset: 0, event_seq: 0, delivery: null, pending_request: null, pids: [], turn_seq: 0, created_at: Date.now(),
      queue: [], turn_outcomes: {}, abort_reason: null, pending_cues: [], dropped_cues: 0,
      ...(membership ? { station: { ...membership.ref, seat: membership.seat } } : {}),
    }, this.onSave);
    s.save();
    this.sessions.set(id, s);
    rec({ session_id: id });
    return s;
  }

  private enqueueTurn(s: ManagedSession, params: any, content: Content, front: boolean) {
    const queue = s.meta.queue ?? [];
    if (queue.length >= MAX_QUEUED_TURNS) fail("SESSION_BUSY", "The session queue is full", { queue_length: queue.length, limit: MAX_QUEUED_TURNS });
    const turnId = `turn_${++s.meta.turn_seq}`;
    writeJson(path.join(s.dir, "inbox", `${turnId}.json`), { turn_id: turnId, content });
    writeJson(s.turnState(turnId), { state: "queued", queued: true, updated_at: Date.now() });
    const item = { turn_id: turnId, params };
    s.set({ queue: front ? [item, ...queue] : [...queue, item] });
    return { turn_id: turnId, position: front ? 1 : queue.length + 1 };
  }

  private recordOutcome(s: ManagedSession, turnId: string | null, outcome: string, errorCode?: string | null, abortReason?: string | null) {
    if (!turnId) return;
    const previous = s.meta.turn_outcomes?.[turnId];
    const state = readJson(s.turnState(turnId));
    const queued = Boolean(state?.queued || state?.state === "queued" || previous?.queued);
    const outcomes = { ...(s.meta.turn_outcomes ?? {}), [turnId]: {
      outcome, error_code: errorCode === undefined ? previous?.error_code ?? null : errorCode,
      abort_reason: abortReason === undefined ? previous?.abort_reason ?? s.meta.abort_reason ?? null : abortReason,
      at: Date.now(), queued, read: previous?.read ?? false,
    } };
    const ordered = Object.entries(outcomes).sort(([, a]: any, [, b]: any) => a.at - b.at);
    const keep = new Set(ordered.slice(-32).map(([id]) => id));
    for (const [id, value] of ordered) if ((value as any).queued && !(value as any).read) keep.add(id);
    s.meta.turn_outcomes = Object.fromEntries(ordered.filter(([id]) => keep.has(id)));
    writeJson(s.turnState(turnId), { ...state, state: "finished", outcome,
      error_code: errorCode ?? previous?.error_code ?? null, abort_reason: abortReason ?? s.meta.abort_reason ?? null, updated_at: Date.now() });
  }

  private visibleTurnOutcomes(s: ManagedSession) {
    const ordered = Object.entries(s.meta.turn_outcomes ?? {}).sort(([, a]: any, [, b]: any) => a.at - b.at);
    const keep = new Set(ordered.slice(-32).map(([id]) => id));
    for (const [id, value] of ordered) if ((value as any).queued && !(value as any).read) keep.add(id);
    let markRead = false;
    const visible = ordered.filter(([id]) => keep.has(id)).map(([turn_id, value]: [string, any]) => {
      if (value.queued && !value.read) { value.read = true; markRead = true; }
      return { turn_id, outcome: value.outcome,
        ...(value.abort_reason ? { abort_reason: value.abort_reason } : {}), ...(value.error_code ? { error_code: value.error_code } : {}) };
    });
    if (markRead) s.save();
    return visible;
  }

  private cancelQueued(s: ManagedSession) {
    const queue = s.meta.queue ?? [];
    if (!queue.length) return 0;
    for (const item of queue) this.recordOutcome(s, item.turn_id, "cancelled", null, null);
    s.set({ queue: [], ...(!BUSY.includes(s.meta.status) ? { last_turn_outcome: "cancelled" } : {}) });
    return queue.length;
  }

  private rejectQueued(s: ManagedSession, first: any, rest: any[], error: unknown, preserveFailed = false) {
    const code = (error as any)?.code ?? "START_FAILED";
    const message = error instanceof Error ? error.message : String(error);
    for (const item of [first, ...rest]) this.recordOutcome(s, item.turn_id, "not_delivered", code, null);
    s.meta.queue = [];
    s.set({ status: preserveFailed ? "failed" : "idle", active_turn_id: first.turn_id, last_turn_outcome: "not_delivered", abort_reason: null,
      error_code: code, last_error: message, pending_request: null, queue: [] });
  }

  private scheduleDrain(s: ManagedSession) {
    if (s.drainScheduled || !(s.meta.queue ?? []).length || !["idle", "dormant"].includes(s.meta.status)) return;
    // Reserve the lease before scheduling: a handoff must not find the host
    // quiet between an idle transition and delivery of its next queued turn.
    const done = this.admission.tryEnter(`session_queue:${s.meta.session_id}`);
    if (!done) return;
    s.drainScheduled = true;
    queueMicrotask(() => {
      void s.run(() => this.drainNext(s))
        .catch(error => console.error("Draining session queue", s.meta.session_id, error))
        .finally(() => {
          s.drainScheduled = false;
          try { this.scheduleDrain(s); } finally { done(); }
        });
    });
  }

  private async drainNext(s: ManagedSession) {
    const queue = s.meta.queue ?? [];
    const next = queue[0];
    if (!next || !["idle", "dormant"].includes(s.meta.status)) return;
    try { this.gateSnapshot(s, "session_send", next.params); }
    catch (error) { this.rejectQueued(s, next, queue.slice(1), error); return; }
    const envelope = readJson(path.join(s.dir, "inbox", `${next.turn_id}.json`));
    if (!envelope?.content) { this.rejectQueued(s, next, queue.slice(1), new Error("Queued message envelope is missing")); return; }
    s.set({ queue: queue.slice(1) });
    try {
      await this.deliver(s, envelope.content, next.params.resolve_unknown_turn, () => {}, "session_send", next.params, undefined, undefined, next.turn_id);
      if (!s.meta.turn_outcomes?.[next.turn_id] && s.meta.status === "failed") {
        this.recordOutcome(s, next.turn_id, "not_delivered", s.meta.error_code ?? "START_FAILED", null);
        s.set({ last_turn_outcome: "not_delivered" });
      }
    } catch (error) { this.rejectQueued(s, next, s.meta.queue ?? [], error, s.meta.status === "failed"); }
  }

  private async requestInterrupt(s: ManagedSession, turnId: string, reason: "interrupt" | "steer") {
    if (s.meta.active_turn_id !== turnId || !BUSY.includes(s.meta.status)) return;
    s.set({ abort_reason: reason });
    if (s.meta.status === "stopping") return;
    if (s.meta.status === "waiting_input") {
      await s.host!.keys(["escape"]);
      await this.waitFor(s, () => s.meta.status !== "waiting_input", REPLY_TIMEOUT_MS);
      if (s.meta.active_turn_id !== turnId || s.meta.status !== "running") return;
    }
    await s.host!.keys(["escape"]);
    this.pump(s);
    if (s.meta.active_turn_id !== turnId || !BUSY.includes(s.meta.status) || s.meta.last_turn_outcome) return;
    s.set({ status: "stopping", pending_request: null, stop_deadline: Date.now() + STOP_TIMEOUT_MS });
  }

  private async steer(s: ManagedSession, params: any, content: Content, rec: Rec) {
    const steeredTurnId = s.meta.active_turn_id;
    const queued = this.enqueueTurn(s, params, content, true);
    rec({ turn_id: queued.turn_id });
    await this.requestInterrupt(s, steeredTurnId, "steer");
    const settled = await this.waitFor(s, () => s.meta.active_turn_id !== steeredTurnId || !BUSY.includes(s.meta.status), STEER_TIMEOUT_MS);
    let forced = false;
    if (!settled) {
      forced = true;
      await this.stopProcess(s);
      this.pump(s);
      this.syncDisk(s);
      this.recordOutcome(s, steeredTurnId, "aborted", "STOP_TIMEOUT", "steer");
      s.set({ status: "idle", last_turn_outcome: "aborted", abort_reason: "steer", error_code: "STOP_TIMEOUT", pending_request: null });
    }
    const outcome = s.meta.turn_outcomes?.[steeredTurnId]?.outcome ?? s.meta.last_turn_outcome;
    await this.drainNext(s);
    return { turn_id: queued.turn_id, status: s.meta.status, leaf_id: s.meta.leaf_id, delivery: "steered",
      steered_turn_id: steeredTurnId, steered_turn_outcome: outcome, ...(forced ? { steer_forced: true } : {}) };
  }

  pendingCues(sessionId: string) {
    const cues = this.get(sessionId).meta.pending_cues ?? [];
    return { count: cues.length, from: [...new Set(cues.map((cue: any) => cue.from.agent))] };
  }

  enqueueCue(sessionId: string, cue: any) {
    const s = this.get(sessionId);
    const pending = (s.meta.pending_cues ?? []).filter((item: any) => item.from.session_id !== cue.from.session_id);
    pending.push(cue);
    let dropped = s.meta.dropped_cues ?? 0;
    if (pending.length > MAX_PENDING_CUES) {
      const remove = pending.length - MAX_PENDING_CUES;
      pending.splice(0, remove);
      dropped += remove;
    }
    s.set({ pending_cues: pending, dropped_cues: dropped });
  }

  consumeCues(sessionId: string) {
    const s = this.get(sessionId);
    const cues = s.meta.pending_cues ?? [];
    const dropped = s.meta.dropped_cues ?? 0;
    if (cues.length || dropped) s.set({ pending_cues: [], dropped_cues: 0 });
    return { cues, dropped };
  }

  /** Starts a new turn; handles busy rejection, wake-up and explicit DELIVERY_UNKNOWN resolution. */
  private async deliver(s: ManagedSession, content: Content, resolve: { turn_id: string; action: "retry" | "abandon" } | undefined,
    rec: Rec, operation: string, originalParams: unknown, started?: () => void, validateMembership?: () => void, queuedId?: string) {
    await this.refresh(s);
    if (validateMembership) {
      try { validateMembership(); }
      catch (e) { s.set({ status: "closed" }); throw e; }
    }
    if (s.meta.status === "closed") fail("SESSION_CLOSED");
    if (BUSY.includes(s.meta.status)) fail("SESSION_BUSY", s.meta.status);
    this.gateSnapshot(s, operation, originalParams);
    if (s.meta.error_code === "DELIVERY_UNKNOWN") {
      const unknown = s.meta.unknown_turn.turn_id;
      if (resolve?.turn_id !== unknown) fail("DELIVERY_UNKNOWN", `resolve turn ${unknown} with resolve_unknown_turn first`);
      s.set({ error_code: null, unknown_turn: null, last_error: null });
      if (resolve!.action === "retry") {
        writeJson(s.turnState(unknown), { state: "staged", updated_at: Date.now() });
        if (!s.host) await this.launch(s, started);
        rec({ turn_id: unknown });
        await this.submit(s, unknown, started);
        return unknown;
      }
      writeJson(s.turnState(unknown), { state: "abandoned", updated_at: Date.now() });
    }
    if (!s.host) await this.launch(s, started, operation === "session_start");
    const turnId = queuedId ?? `turn_${++s.meta.turn_seq}`;
    if (!queuedId) writeJson(path.join(s.dir, "inbox", `${turnId}.json`), { turn_id: turnId, content });
    writeJson(s.turnState(turnId), { ...(queuedId ? readJson(s.turnState(turnId)) : {}), state: "staged", updated_at: Date.now() });
    rec({ turn_id: turnId });
    await this.submit(s, turnId, started);
    return turnId;
  }

  /**
   * Delivery has three recorded stages: sent_to_terminal (PTY got the command), accepted (bridge
   * dispatched it) and persisted (verified in session.jsonl on disk). An unacknowledged command is
   * cancelled while still staged, so it can never run later.
   */
  private async submit(s: ManagedSession, turnId: string, started?: () => void) {
    s.lastStop = null;
    s.set({ status: "running", active_turn_id: turnId, turn_started_at: Date.now(), turn_event_at: null, last_turn_outcome: null,
      abort_reason: null, error_code: null, last_error: null, pending_request: null, delivery: { turn_id: turnId, stage: "sent_to_terminal" } });
    started?.();
    await s.host!.submit(turnId);
    if (await this.waitFor(s, () => s.meta.delivery.stage !== "sent_to_terminal" || s.meta.status !== "running", ACK_TIMEOUT_MS)) return;
    if (readJson(s.turnState(turnId))?.state !== "staged") return s.set({ delivery: { turn_id: turnId, stage: "accepted" } });
    writeJson(s.turnState(turnId), { state: "abandoned", reason: "SUBMIT_NOT_ACKNOWLEDGED", updated_at: Date.now() });
    await s.host!.keys(["ctrl+u"]).catch(() => {});
    this.recordOutcome(s, turnId, "not_delivered", "SUBMIT_NOT_ACKNOWLEDGED", null);
    s.set({ status: "failed", error_code: "SUBMIT_NOT_ACKNOWLEDGED", last_error: "Pi did not accept the submit command; the turn was not executed" });
  }

  private async waitFor(s: ManagedSession, cond: () => boolean, ms: number) {
    for (const end = Date.now() + ms; !cond() && Date.now() < end; ) {
      await sleep(100);
      this.pump(s);
    }
    return cond();
  }

  private async launch(s: ManagedSession, started?: () => void, firstLaunch = false) {
    const instanceId = `inst_${randomUUID().slice(0, 8)}`;
    const member = s.meta.station ? { session_id: s.meta.session_id, token: randomBytes(32).toString("base64url") } : undefined;
    const spec = buildLaunchSpec(s.dir, s.meta.agent, s.meta.workspace, instanceId, member);
    truncatePartialTail(spec.eventFile);
    s.ready = false;
    s.lastScreen = undefined;
    const effective = member ? this.beforeMemberLaunch?.(s.meta.station) : undefined;
    const station = member ? { ...(firstLaunch && effective ? effective : stationRef(s.meta.station)),
      seat: s.meta.station.seat ?? true, member_token_sha256: tokenHash(member.token).toString("hex") } : undefined;
    s.set({ status: "starting", instance_id: instanceId, turn_started_at: Date.now(), turn_event_at: null,
      ...(station ? { station } : {}), ...(RELEASE ? { last_runtime_release: RELEASE.id } : {}), event_offset: fs.existsSync(spec.eventFile) ? fs.statSync(spec.eventFile).size : 0, error_code: null });
    started?.();
    this.watch(s);
    try {
      s.host = new PiTerminalHost(spec);
      await s.host.launch(spec);
      s.set({ pids: [s.host.pid].filter(Boolean) });
      if (!(await this.waitFor(s, () => s.ready, START_TIMEOUT_MS))) fail("START_TIMEOUT");
    } catch (e) {
      await this.stopProcess(s);
      s.set({ status: "failed", error_code: "START_FAILED", last_error: String(e) });
      throw e;
    }
  }

  private watch(s: ManagedSession) {
    try {
      const watcher = fs.watch(s.dir, { persistent: false }, (_event, file) => {
        const done = this.admission.tryEnter(`session_watch:${s.meta.session_id}`);
        if (!done) return;
        try {
          if (file === "session.jsonl") this.syncDisk(s);
          if (file === "events.jsonl") this.pump(s);
        } catch (e) { console.error("Session watcher:", e); }
        finally { done(); }
      });
      watcher.on("error", () => { watcher.close(); if (s.watcher === watcher) s.watcher = undefined; });
      s.watcher = watcher;
    } catch { /* The background tick falls back to scanning if watching is unavailable. */ }
  }

  private async stopProcess(s: ManagedSession, mode: "graceful" | "close_pty" = "graceful") {
    const host = s.host;
    s.host = undefined;
    s.watcher?.close();
    s.watcher = undefined;
    // Closing a pending dialog must never type /quit into its input field.
    if (mode === "close_pty") await host?.terminate();
    else await host?.gracefulTerminate(5_000);
    for (const pid of s.meta.pids ?? []) killOwned(pid, s.meta.instance_id);
    s.set({ pids: [] });
  }

  private async expirePendingInput(s: ManagedSession): Promise<boolean> {
    const m = s.meta;
    const request = m.pending_request;
    if (m.status !== "waiting_input" || !request) return false;
    if (!Number.isFinite(request.expires_at)) {
      // Sessions saved without a deadline retain the opening time of the same dialog.
      const { events } = readFromByteOffset(s.file("events.jsonl"), 0);
      const opened = events.find(ev => ev.type === "ui_prompt_start" &&
        ev.instance_id === m.instance_id && `req_${ev.instance_id}_${ev.seq}` === request.request_id);
      request.expires_at = (opened?.ts ?? m.updated_at ?? Date.now()) + INPUT_TIMEOUT_MS;
      s.save();
    }
    if (Date.now() < request.expires_at) return false;
    await this.stopProcess(s, "close_pty");
    this.recordOutcome(s, m.active_turn_id, "aborted", "INPUT_TIMEOUT", null);
    s.set({
      status: "dormant", instance_id: null, pending_request: null,
      last_turn_outcome: "aborted", error_code: "INPUT_TIMEOUT",
      last_error: "No reply to the input request within 72 hours.",
    });
    return true;
  }

  /** Applies new events and disk state, then checks liveness. A failed screen read alone is not a death. */
  private async refresh(s: ManagedSession, sync = true): Promise<string | undefined> {
    this.pump(s);
    if (sync) this.syncDisk(s);
    if (await this.expirePendingInput(s)) return undefined;
    if (!s.host || !LIVE.includes(s.meta.status) || s.meta.status === "starting") return undefined;
    const scr = await s.host.screen().catch(() => null);
    if (scr) s.lastScreen = scr.screen;
    if (scr ? !scr.alive : s.host.closed) {
      this.pump(s);
      await this.stopProcess(s);
      this.syncDisk(s);
      await this.recover(s, "PROCESS_EXITED");
    } else if (s.meta.status === "stopping" && Date.now() > s.meta.stop_deadline) {
      await this.stopProcess(s);
      this.recordOutcome(s, s.meta.active_turn_id, "aborted", "STOP_TIMEOUT", s.meta.abort_reason ?? "interrupt");
      s.set({ status: "failed", error_code: "STOP_TIMEOUT" });
    }
    return scr?.screen;
  }

  /** Leaf from the file itself; delivery becomes persisted only when the intent->user link is on disk. */
  private syncDisk(s: ManagedSession) {
    const entries = s.entries();
    const d = s.meta.delivery;
    const userId = d && d.stage !== "persisted" ? findPersistedUser(entries, d.turn_id) : null;
    if (userId) {
      d.stage = "persisted";
      writeJson(s.turnState(d.turn_id), { ...readJson(s.turnState(d.turn_id)), state: "persisted", user_entry_id: userId, updated_at: Date.now() });
    }
    const leaf = entries.at(-1)?.id ?? s.meta.leaf_id;
    if (userId || leaf !== s.meta.leaf_id) s.set({ leaf_id: leaf });
  }

  private pump(s: ManagedSession) {
    const { events, offset } = readFromByteOffset(s.file("events.jsonl"), s.meta.event_offset);
    if (!events.length) return;
    const m = s.meta;
    for (const ev of events) {
      if (ev.instance_id !== m.instance_id) continue;
      // The heartbeat updates progress without advancing the history cursor or ending a change wait.
      if (ev.type === "stream_activity") {
        if (ev.turn_id === m.active_turn_id && pollBusy(m.status))
          m.turn_event_at = Math.max(m.turn_event_at ?? 0, ev.ts ?? 0);
        continue;
      }
      m.event_seq = (m.event_seq ?? 0) + 1;
      const mine = !ev.turn_id || ev.turn_id === m.active_turn_id; // drop late events of earlier turns
      if (!mine) continue;
      if (["dispatched", "user_message_appended", "ui_prompt_start", "ui_prompt_end", "tool_execution_start", "tool_execution_end"].includes(ev.type))
        m.turn_event_at = Math.max(m.turn_event_at ?? 0, ev.ts ?? 0);
      if (ev.type === "ready") {
        s.ready = true;
        m.pids = [...new Set([...(m.pids ?? []), ev.pid])];
      } else if (["dispatched", "duplicate_in_flight", "user_message_appended"].includes(ev.type)) {
        if (m.delivery?.stage === "sent_to_terminal") m.delivery.stage = "accepted";
      } else if (ev.type === "ui_prompt_start") {
        m.status = "waiting_input";
        m.pending_request = { request_id: `req_${m.instance_id}_${ev.seq}`, kind: ev.kind, title: ev.title, expires_at: ev.ts + INPUT_TIMEOUT_MS };
        s.save(); // Observe waiting_input even if the prompt opens and closes in the same disk batch.
      } else if (ev.type === "ui_prompt_end" && m.status === "waiting_input") {
        m.status = "running";
        m.pending_request = null;
      } else if (ev.type === "assistant_message_end") {
        s.lastStop = ev.stop_reason;
        if (ev.error_message) m.last_error = ev.error_message;
      } else if (ev.type === "settled" && BUSY.includes(m.status)) {
        m.last_turn_outcome = ev.aborted ? "aborted" : s.lastStop === "error" ? "model_error" : s.lastStop === "length" ? "max_tokens" : "completed";
        if (m.last_turn_outcome !== "aborted") m.abort_reason = null;
        this.recordOutcome(s, m.active_turn_id, m.last_turn_outcome, null, m.abort_reason ?? null);
        if (m.last_turn_outcome === "model_error") {
          // Do not expose a final idle state until the connection check has decided AUTH_EXPIRED.
          m.pending_request = null;
          const key = `${m.session_id}:${m.active_turn_id}`;
          if (!this.verifying.has(key)) {
            const done = this.admission.enter(`session_verify:${m.session_id}`);
            this.verifying.add(key);
            const turnId = m.active_turn_id;
            queueMicrotask(() => void this.finalizeModelError(s, turnId, key).finally(done).catch(console.error));
          }
        } else Object.assign(m, { status: "idle", pending_request: null, last_activity: Date.now() });
      } else if (ev.type === "duplicate_ignored") {
        Object.assign(m, { status: "idle", last_turn_outcome: "aborted", last_error: "TURN_ALREADY_PERSISTED", last_activity: Date.now() });
        this.recordOutcome(s, m.active_turn_id, "aborted", "TURN_ALREADY_PERSISTED", m.abort_reason ?? null);
        if (m.delivery) m.delivery.stage = "persisted";
      } else if (ev.type === "submit_error") {
        Object.assign(m, { status: "failed", error_code: "SUBMIT_ERROR", last_error: ev.error });
        this.recordOutcome(s, m.active_turn_id, "not_delivered", "SUBMIT_ERROR", null);
      } else if (["delivery_unknown", "dispatch_exception"].includes(ev.type)) {
        this.markUnknown(s, ev.turn_id, ev.error ?? ev.type);
      }
    }
    m.event_offset = offset;
    s.save();
  }

  /** Finalizes a model error only after its snapshot's connection has been checked. */
  private async finalizeModelError(s: ManagedSession, turnId: string, key: string) {
    let errorCode: string | null = null;
    let connectionId: string | null = null;
    try {
      connectionId = store.snapshotConnection(path.join(s.dir, "preset-snapshot"));
      if (connectionId) {
        const checked = await this.connections.checkConnection(connectionId, 15_000);
        if (["not_ready", "invalid"].includes(checked.result)) errorCode = "AUTH_EXPIRED";
        else if (checked.result === "ready") this.readiness.recheckAgent(s.meta.agent);
      }
    } catch {
      // An inconclusive check finalizes as an ordinary model error.
    } finally {
      this.verifying.delete(key);
      if (s.meta.active_turn_id === turnId && ["running", "stopping"].includes(s.meta.status)) {
        this.recordOutcome(s, turnId, "model_error", errorCode, null);
        s.set({
          status: "idle", pending_request: null, last_activity: Date.now(),
          last_turn_outcome: "model_error", error_code: errorCode,
          ...(connectionId ? { connection_id: connectionId } : {}),
        });
      }
    }
  }

  /** After the Pi process disappeared: decide from disk whether the in-flight turn may be resent. */
  private async recover(s: ManagedSession, reason: string) {
    this.syncDisk(s);
    const m = s.meta;
    if (await this.expirePendingInput(s)) return;
    if (!BUSY.includes(m.status)) return s.set({ status: m.status === "idle" ? "dormant" : m.status, pids: [] });
    const turnId = m.active_turn_id;
    const state = turnId ? readJson(s.turnState(turnId)) : null;
    if (state?.state === "staged") {
      await this.launch(s);
      return this.submit(s, turnId);
    }
    if (state?.state === "dispatched" && m.delivery?.stage !== "persisted") return this.markUnknown(s, turnId, reason);
    this.recordOutcome(s, turnId, "aborted", reason, m.abort_reason ?? null);
    const resumeQueued = reason === "HOST_RESTARTED" && (m.queue?.length ?? 0) > 0;
    s.set({ status: resumeQueued ? "dormant" : "failed", error_code: reason, pending_request: null, pids: [] });
  }

  private markUnknown(s: ManagedSession, turnId: string, why: string) {
    const env = readJson(path.join(s.dir, "inbox", `${turnId}.json`));
    const text = typeof env?.content === "string" ? env.content : env?.content?.find((c: any) => c.type === "text")?.text ?? "";
    s.set({ status: "failed", error_code: "DELIVERY_UNKNOWN", last_error: why, pending_request: null,
      unknown_turn: { turn_id: turnId, prompt_preview: text.slice(0, 200), state: "dispatched_unverified" } });
  }

  private toHistory(s: ManagedSession, e: any, inline: boolean, images: any[]) {
    const m = e.message;
    if (!m) return { id: e.id, type: e.type, summary: e.summary ?? null, timestamp: e.timestamp };
    let omitted = 0;
    const content = !Array.isArray(m.content) ? m.content : m.content.flatMap((c: any, i: number) => {
      if (c.type === "thinking") { omitted++; return []; }
      if (c.type === "text") { const { textSignature: _, ...text } = c; return [text]; }
      if (c.type === "toolCall") { const { thoughtSignature: _, ...call } = c; return [call]; }
      if (c.type !== "image") return [c];
      const buf = Buffer.from(c.data, "base64");
      const file = path.join(s.dir, "artifacts", `${e.id}_${i}${EXT[c.mimeType] ?? ".bin"}`);
      if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
      if (inline && buf.length <= 2 * MB) images.push({ type: "image", data: c.data, mimeType: c.mimeType });
      return [{ type: "image_ref", artifact_path: file, mime_type: c.mimeType, byte_size: buf.length }];
    });
    return { id: e.id, type: e.type, role: m.role, content, timestamp: e.timestamp,
      ...(m.role === "toolResult" ? { tool_name: m.toolName ?? null, tool_call_id: m.toolCallId ?? null, is_error: Boolean(m.isError) } : {}),
      ...(m.role === "assistant" ? { stop_reason: m.stopReason ?? null } : {}),
      ...(omitted ? { thinking_omitted: omitted } : {}) };
  }

  /** Turns prompt + attachments into one envelope. workspace=null (JaXon) accepts only absolute paths. */
  private buildContent(prompt: string, attachments: any[] = [], workspace: string | null): Content {
    let text = prompt;
    const images: Exclude<Content, string> = [];
    let total = 0;
    for (const a of attachments) {
      try {
        const file = a.type === "image_base64" ? null : this.resolveAttachment(a.path, workspace);
        if (a.type === "text_file") {
          const size = fs.statSync(file!).size;
          if (size > MB) fail("ATTACHMENT_TOO_LARGE", a.path);
          total += size;
          text += `\n\n<attachment path="${a.path}">\n${fs.readFileSync(file!, "utf8")}\n</attachment>`;
          continue;
        }
        const mimeType = file ? MIME[path.extname(file).toLowerCase()] : a.mime_type;
        if (!Object.values(MIME).includes(mimeType)) fail("ATTACHMENT_TYPE_UNSUPPORTED", a.path ?? mimeType);
        const data = file ? fs.readFileSync(file).toString("base64") : a.data;
        const size = Buffer.byteLength(data, "base64");
        if (size > 10 * MB) fail("ATTACHMENT_TOO_LARGE", a.path ?? "image_base64");
        total += size;
        images.push({ type: "image", data, mimeType });
      } catch (error) {
        if (a.type !== "image_base64" && missingFile(error)) fail("ATTACHMENT_NOT_FOUND", a.path);
        throw error;
      }
    }
    if (total > 25 * MB) fail("ATTACHMENT_TOO_LARGE", "total over 25 MB");
    return images.length ? [{ type: "text", text }, ...images] : text;
  }

  private resolveAttachment(p: string, workspace: string | null) {
    try { return this.canonicalAttachment(p, workspace); }
    catch (error) {
      if (missingFile(error)) fail("ATTACHMENT_NOT_FOUND", p);
      throw error;
    }
  }

  private canonicalAttachment(p: string, workspace: string | null) {
    if (!workspace) {
      if (!path.isAbsolute(p)) fail("ATTACHMENT_PATH_MUST_BE_ABSOLUTE", p);
      return fs.realpathSync(path.resolve(p));
    }
    const base = path.resolve(workspace);
    const target = path.resolve(base, p);
    if (!within(base, target)) fail("ATTACHMENT_PATH_OUT_OF_BOUNDS", p);

    const root = fs.realpathSync(base);
    const checked = (candidate: string) => {
      if (!within(root, candidate)) fail("ATTACHMENT_PATH_OUT_OF_BOUNDS", p);
      return candidate;
    };
    try {
      return checked(fs.realpathSync(target));
    } catch (error) {
      if (!missingFile(error)) throw error;
      // A missing leaf can still be outside the workspace through a symlink.
      // Inspect ancestors, including dangling links whose destinations are not realpath-able.
      const seen = new Set<string>();
      for (let candidate = target; candidate !== base && candidate !== root;) {
        try {
          checked(fs.realpathSync(candidate));
          break;
        } catch (e) {
          if (!missingFile(e)) throw e;
        }
        if (seen.has(candidate)) break;
        seen.add(candidate);
        let stat: fs.Stats | undefined;
        try { stat = fs.lstatSync(candidate, { throwIfNoEntry: false }); }
        catch (e) { if (!missingFile(e)) throw e; }
        if (stat?.isSymbolicLink()) {
          const parent = checked(fs.realpathSync(path.dirname(candidate)));
          const dest = path.resolve(parent, fs.readlinkSync(candidate));
          candidate = checked(within(base, dest) ? path.resolve(root, path.relative(base, dest)) : dest);
        } else {
          candidate = path.dirname(candidate);
        }
      }
      throw error;
    }
  }
}
