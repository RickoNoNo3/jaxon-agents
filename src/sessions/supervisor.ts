import { committedMedia } from "./attachment-object.ts";
import { businessDirectory } from "../release/opening-state.ts";
import { RETRY_CAPABILITY_BLOCK, requireRetryCapability, retrySourceForDirectory } from "../readiness/retry-capability.ts";
import { runtimeAgentPath, sealSnapshotConfigs, writeSnapshotConfig } from "./snapshot-config.ts";
import type { CoordinationReservation } from "../stations/coordination.ts";
import { thinkingBlockId, thinkingPrefix, type ThinkingFinal, type ThinkingSnapshot } from "../pi-host/thinking-stream.ts";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { nativeMediaQualification } from "../native-cli/capabilities.ts";
import { attachmentPrincipal, attachmentProjection, bindMedia, commitMedia, forwardedHumanMedia, prepareMedia, readMedia,
  type AttachmentRecord, type PreparedMedia } from "./attachments.ts";
import { createConnectionAdapter } from "../native-cli/registry.ts";
import type { NativeCliKind, NativeCliSourceAdapter, NativeMcpServer, SendRequest } from "../native-cli/contract.ts";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { performance } from "node:perf_hooks";
import { waitForChange, type WaitOptions } from "../ops/wait.ts";
import { MAX_WAIT_MS, SessionCheckpoints, stationDigest, stationWake, type WaitMode, type Wake } from "./checkpoint.ts";
import { stationRef, type MemberCredentials } from "../stations/activity.ts";
import type { JaXonCaller, PromiseCommit } from "../ops/promise.ts";
import { atomic, type StationRef } from "../stations/station-store.ts";
import { stationMemberInstructions, stationMemberLanguage } from '../stations/member-instructions.ts';
import { ackBlock, displayText, LAZY_CONTEXT_PROMPT_VERSION, MEMBER_CONTEXT_SECTION, renderBlock, snapshotBlocks, xml,
  type ContextBlock, type ContextSnapshot } from '../stations/context-blocks.ts';
import { renderDispatch, verifiedMandateQuestions, type HumanMediaRef, type QuestionAuthor, type RecordedQuestion, type UserMandate } from '../dispatch/envelope.ts';
import * as store from "../agents/directory-store.ts";
import { JAXON, STATE } from "../agents/directory-store.ts";
import { ConnectionManager } from "../connections/manager.ts";
import { nativeModelCatalog } from "../native-cli/model-catalog.ts";
import { ReadinessService } from "../readiness/service.ts";
import { fail, OpError } from "../ops/errors.ts";
import { monotonicMs, type ExecutionDiagnostics } from "../latency/execution.ts";
import { CODE_ROOT, DATA_ROOT, RELEASE } from "../root.ts";
import { daemonSocketPath } from "../daemon/paths.ts";
import { platform } from "../platform/index.ts";
import { childMismatch, forgetExitedChild, registeredChildren, type ChildRegistration } from "../platform/children.ts";
import { MAX_STAGED_CUES_PER_TURN, cueContextExhausted, cueExhaustedDetail, cueWakeContent,
  type Cue, type CueCommit, type CueDelivery, type CueResult, type CueSessionFacts, type CueSkip, type PersistedCue } from "../stations/cues.ts";
import type { ActivityRegistry } from "../daemon/activity.ts";
import { hasLocalModelEndpoint } from "../environment/local-model-endpoint.ts";
import type { PiTerminalHost } from "../pi-host/interactive-client.ts";
import { readFromByteOffset, truncatePartialTail } from "../pi-host/event-tailer.ts";
import { branch, cueOriginEntries, findPersistedUser, readEntries, contentSha256, type Content } from "../pi-host/history-reader.ts";
import { sumUsage } from "./usage-ledger.ts";
import {
  CONTINUITY_DEFAULTS, continuityLedger, evaluateContinuity, readContinuityConfig,
  recordVersion, sharedObjects, versionCounts, boardObject, fileObject, sessionObject, urlObject,
  type ContinuityFacts, type ContinuityLoad, type ContinuitySignal,
} from "./continuity.ts";
import { defaultSessionSwitch, isSessionSwitch, type SessionSwitch } from "../agents/session-switch.ts";
import { AssistantUsageLog, type UsageBounds, type UsageRecord, type UsageSession } from "./dashboard-usage.ts";
import {
  readSourceLayer,
  sameSourceFields,
  sourceFields,
  sourceOfCurrent,
  sourceOfMeta,
  syncSnapshotSource,
  sourceView,
  type SessionSource,
  type SourceRecord,
  type SwitchPath,
} from "./source.ts";
import { readHistoryFork } from "./history-fork.ts";
import { topicDispatchText, type DispatchMeta, dispatchHasPrivateSection, publicDispatchText } from "../dispatch/presentation.ts";
import { checkedTextAttachments } from "../dispatch/blocked-input.ts";
import { failureForReason, failureForRecordedOutcome, legacyFailure, modelFailure, type TurnFailure } from "./turn-failure.ts";
import { isPiSessionSource, sessionSourceKind } from "./source-kind.ts";
import { SessionSourceRouter } from "./source-router.ts";
import { BATCH_TRIGGER, mergeInputs, type BatchCommit, type BatchInput, type BatchState, type SteerEvent } from "./merged-batch.ts";
import { abortItems, abortProjection, makeAbort, paused, recoveryGateFailure, type AbortItem, type RecoveryAttempt } from "./abort-state.ts";
import { QUEUE_NOTICE } from "./queue-notice.ts";
import {
  archivePath, archiveTemporary, cleanInterruptedArchiveReads, SessionArchive, withArchiveReads, writeArchive,
} from "./archive.ts";
import { embeddedPromptRef, readSnapshotObject, storeSnapshotObject, syncDirectory } from "./objects.ts";

const preparedMedia = Symbol("preparedMedia");
const recordsFor = (p: any): AttachmentRecord[] => (p?.[preparedMedia] ?? []).map((item: PreparedMedia) => item.record);
const mediaResult = (records?: AttachmentRecord[]) => records?.length ? { attachments: records.map(record => ({ ...attachmentProjection(record), ref: { type: "attachment_ref" as const, attachment_id: record.attachment_id } })) } : {};
const publicMedia = (params: any) => {
  if (!params?.attachments?.some((a: any) => a.type !== "text_file")) return params;
  const { attachments: _, ...rest } = params;
  return rest;
};

async function assertMediaSupported(source: SessionSource | null, snapshot: string, records: AttachmentRecord[]) {
  if (!records.length) return;
  if (source && !isPiSessionSource(source)) {
    const blocked = records.some(record => nativeMediaQualification[record.media_type.startsWith("image/") ? "image" : "audio"] === "BLOCKED_CLI_CAPABILITY");
    if (blocked) return fail("ATTACHMENT_UNSUPPORTED", "", { reason: "BLOCKED_CLI_CAPABILITY" });
  }
  if (!source || records.some(record => !record.media_type.startsWith("image/"))) return fail("ATTACHMENT_UNSUPPORTED");
  let config: any;
  try { config = readJson(path.join(snapshot, "models.json"))?.providers?.[source.provider]; }
  catch { return fail("ATTACHMENT_UNSUPPORTED"); }
  const configured = Array.isArray(config?.models) ? config.models.find((m: any) => m?.id === source.model) : undefined;
  let input = configured?.input ?? config?.modelOverrides?.[source.model]?.input;
  if (!configured && input === undefined) {
    try {
      const { builtinProviders } = await import("@earendil-works/pi-ai/providers/all");
      const models = await builtinProviders().find((item: any) => item.id === source.provider)?.getModels?.();
      input = models?.find((model: any) => model.id === source.model)?.input;
    } catch { /* An unconfirmed model cannot receive media. */ }
  }
  if (!Array.isArray(input) || !input.includes("image")) fail("ATTACHMENT_UNSUPPORTED");
}

function hasPrivateDispatch(content: unknown): boolean {
  return Array.isArray(content)
    ? content.some(part => part?.type === "text" && dispatchHasPrivateSection(part.text))
    : dispatchHasPrivateSection(content);
}

const sessionsDirectory = () => businessDirectory(DATA_ROOT, "sessions");
const ARCHIVE_META = path.join(STATE, "session-archive-meta");
const archiveMetaFile = (id: string) => path.join(ARCHIVE_META, `${id}.json`);
const idleOverride = Number(process.env.JAXON_IDLE_TO_CLOSED_MS);
const IDLE_MS = Number.isFinite(idleOverride) && idleOverride > 0 ? idleOverride : 600_000;
const INPUT_TIMEOUT_MS = 72 * 60 * 60_000;
const TICK_MS = 500;
const START_TIMEOUT_MS = 60_000;
const ACK_TIMEOUT_MS = 10_000;
const TURN_DEADLINE_EXCEEDED = "TURN_DEADLINE_EXCEEDED";
const REPLY_TIMEOUT_MS = 3_000;
const STOP_TIMEOUT_MS = 20_000;
const DEFAULT_HISTORY_PAGE_LIMIT = 30;
const MAX_HISTORY_PAGE_LIMIT = 200;
const CONSOLE_HISTORY_SIZE = DEFAULT_HISTORY_PAGE_LIMIT;
const STEER_TIMEOUT_MS = 15_000;
const SOURCE_TIMEOUT_MS = 20_000;
const ENDPOINT_PROBE_TIMEOUT_MS = 2_000;
const ENDPOINT_PROBE_TTL_MS = 5_000;
// Pi writes its transport failure to stderr; only consulted where no base URL can be probed.
const NETWORK_FAILURE = /ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|fetch failed|socket hang up|connect(?:ion)? (?:refused|timed out|reset)/i;

/** A TCP connect separates "nothing is listening" from "the endpoint answered and refused the request". */
function probeEndpoint(url: URL, timeoutMs = ENDPOINT_PROBE_TIMEOUT_MS): Promise<boolean> {
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve(true);
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const done = (reachable: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}
const MAX_QUEUED_TURNS = 8;
type CueBatchEntry = {
  cue: Cue;
  target: { target: string; agent: string; session_id: string };
  newSession?: boolean;
  resolve: (result: CueResult) => void;
};
type CueRefusal = Omit<CueSkip, "target" | "session_id">;
const BUSY = ["starting", "running", "stopping", "waiting_input"];
const LIVE = [...BUSY, "idle"];
const MEMBER_ABORT = "member_abort";
const stopReason = (reason: unknown): "interrupt" | "member_abort" => reason === MEMBER_ABORT ? MEMBER_ABORT : "interrupt";
const stopping = (reason: unknown) => reason === "interrupt" || reason === MEMBER_ABORT;
const resumingQueue = (meta: any) => Boolean(meta.abort_resume_queue && !meta.explicitly_closed && meta.queue?.length);
const publicStatus = (meta: any): "running" | "idle" | "closed" =>
  BUSY.includes(meta.status) || (meta.queue?.length && (meta.status === "idle" || paused(meta) || resumingQueue(meta))) ? "running"
    : meta.status === "idle" ? "idle" : "closed";
function normalizedOutcome(outcome: string | null, reason?: string | null): string | null {
  if (outcome === "aborted") return stopping(reason) ? "stopped" : reason === "steer" ? null : "failed";
  return outcome === "model_error" || outcome === "max_tokens" ? "failed" : outcome;
}
const statusFields = (meta: any) => ({ status: publicStatus(meta), waiting_input: meta.status === "waiting_input",
  ...(meta.network_recovery_unverified === true ? { network_recovery_unverified: true as const } : {}) });
const retryCapabilityDenied = (error: unknown) => error instanceof OpError && error.details.reason === "harness_retry_capability";
function diskMeta(meta: any) {
  return { ...meta, ...statusFields(meta), ...(meta.status !== publicStatus(meta) &&
    (paused(meta) || resumingQueue(meta) || meta.explicitly_closed || meta.member_abort_stop) ? { abort_internal_status: meta.status } : {}) };
}
const pollBusy = (status: string) => status === "starting" || status === "running" || status === "stopping";
const noCount = <T>(fn: () => T) => fn();
// Pi records a system message whenever a structured prompt section changes; those rows carry only
// `sections`/`toolsAdded` metadata and an empty content string. They are not conversation history,
// so the console/MCP projection drops them (see PLAN §20.1).
const emptySystemMessage = (message: any) => {
  if (message?.role !== "system") return false;
  const content = typeof message.content === "string" ? message.content
    : Array.isArray(message.content) ? message.content.filter((part: any) => part?.type === "text").map((part: any) => part.text).join("") : "";
  return !String(content ?? "").trim();
};
// Pi writes a model_change with parentId null when a session starts; that is the initial model,
// not a source switch, so only later entries are projected as source_change (§16.14.7).
const isHistoryEntry = (e: any) =>
  (["message", "compaction", "branch_summary"].includes(e.type) || (e.type === "model_change" && e.parentId !== null))
  && !emptySystemMessage(e.message);
const historyEntries = (entries: any[]) => entries.filter(isHistoryEntry);
function questionText(content: unknown) {
  const text = typeof content === "string" ? content : Array.isArray(content)
    ? content.filter(part => part?.type === "text" && typeof part.text === "string").map(part => part.text).join("") : "";
  return text.trim() ? text : undefined;
}
const milliseconds = (time: unknown) => typeof time === "number" ? time : typeof time === "string" ? Date.parse(time) : NaN;
const tokenHash = (token: string) => createHash("sha256").update(token).digest();
export const allocateSessionId = () => `ses_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
const EXT = Object.fromEntries(Object.entries(MIME).map(([e, m]) => [m, e]));
const ANSWER_FOR_KIND: Record<string, string> = { select: "select_index", confirm: "confirm", input: "text", editor: "text" };
const MB = 1024 * 1024;
const THINKING_BLOCK_BYTES = 16 * 1024;
const THINKING_RESPONSE_BYTES = 64 * 1024;

function thinkingPart(part: any) {
  if (part.redacted === true) return { type: "thinking", redacted: true };
  const text = typeof part.thinking === "string" ? part.thinking : "";
  if (Buffer.byteLength(text) <= THINKING_BLOCK_BYTES) return { type: "thinking", text, redacted: false };
  return { type: "thinking", text: thinkingPrefix(text, THINKING_BLOCK_BYTES), redacted: false, truncated: true, original_chars: [...text].length };
}

function limitThinking(history: { id: unknown; content?: unknown }[]) {
  const blocks: { content: any[]; index: number; bytes: number }[] = [];
  let total = 0;
  for (const { content } of history) {
    if (!Array.isArray(content)) continue;
    content.forEach((part, index) => {
      if (part?.type !== "thinking" || typeof part.text !== "string") return;
      const bytes = Buffer.byteLength(part.text);
      blocks.push({ content, index, bytes });
      total += bytes;
    });
  }
  for (const { content, index, bytes } of blocks) {
    if (total <= THINKING_RESPONSE_BYTES) break;
    if (!bytes) continue;
    const part = content[index];
    const { text: _, ...meta } = part;
    content[index] = { ...meta, omitted: true, chars: part.chars ?? part.original_chars ?? [...part.text].length };
    total -= bytes;
  }
}
/**
 * Continuity statistics that need the session file: the last request's input tokens, the compaction
 * count and the tokens after the last compaction. Cached by file identity so a session_list over
 * many sessions does not re-read every history.
 */
interface ContinuityStats {
  lastTokens?: number;
  compactions: number;
  postCompactionTokens?: number;
  estimatedTokens?: number;
}
const continuityStatsCache = new Map<string, { identity: string; stats: ContinuityStats }>();

function continuityStats(file: string): ContinuityStats {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return { compactions: 0 };
  const identity = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  const cached = continuityStatsCache.get(file);
  if (cached?.identity === identity) return cached.stats;
  const stats = continuityStatsOf(readEntries(file));
  continuityStatsCache.set(file, { identity, stats });
  return stats;
}

function parseForkEntries(bytes: Buffer): any[] {
  return bytes.toString("utf8").split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try { const entry = JSON.parse(line); return entry?.id ? [entry] : []; } catch { return []; }
  });
}

/** Same accounting as `continuityStats`, over an arbitrary entry list (a fork prefix). */
function continuityStatsOf(entries: any[]): ContinuityStats {
  const stats: ContinuityStats = { compactions: 0 };
  let chars = 0;
  let lastCompactionAt = -1;
  let post: number | undefined;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    if (entry.type === "compaction") { stats.compactions++; lastCompactionAt = index; post = undefined; continue; }
    const message = entry.message;
    if (!message) continue;
    if (typeof message.content === "string") chars += message.content.length;
    else if (Array.isArray(message.content))
      for (const part of message.content) if (typeof part?.text === "string") chars += part.text.length;
    if (message.role === "assistant" && message.usage && typeof message.usage === "object") {
      const usage = message.usage;
      const input = Number(usage.input ?? 0) + Number(usage.cacheRead ?? usage.cache_read ?? 0) + Number(usage.cacheWrite ?? usage.cache_write ?? 0);
      if (Number.isFinite(input) && input > 0) {
        stats.lastTokens = input;
        if (index > lastCompactionAt) post = input;
      }
    }
  }
  if (stats.lastTokens === undefined && chars > 0) stats.estimatedTokens = Math.ceil(chars / 3.2);
  stats.postCompactionTokens = post;
  return stats;
}

/** The model's context window: the snapshot's own models.json first, then the builtin catalogue. */
const windowCache = new Map<string, number | null>();
async function modelContextWindow(provider: string, model: string, snapshotDir: string): Promise<number | null> {
  const modelsFile = path.join(snapshotDir, "models.json");
  let identity = "";
  try { const stat = fs.statSync(modelsFile); identity = `${stat.size}:${stat.mtimeMs}`; } catch { /* no models.json */ }
  const key = `${provider}/${model}|${identity}`;
  if (windowCache.has(key)) return windowCache.get(key)!;
  let window: number | null = null;
  try {
    const models = readJson(modelsFile);
    const entry = models?.providers?.[provider];
    const declared = Array.isArray(entry?.models) ? entry.models.find((item: any) => item?.id === model) : undefined;
    const override = entry?.modelOverrides?.[model];
    for (const value of [declared?.contextWindow, override?.contextWindow, entry?.contextWindow])
      if (typeof value === "number" && Number.isFinite(value) && value > 0) { window = value; break; }
  } catch { /* fall through to the builtin catalogue */ }
  if (window === null) {
    try {
      const { builtinProviders } = await import("@earendil-works/pi-ai/providers/all");
      const builtin = builtinProviders().find((item: any) => item.id === provider);
      const models = await builtin?.getModels?.();
      const found = Array.isArray(models) ? models.find((item: any) => item?.id === model) : undefined;
      if (typeof found?.contextWindow === "number" && found.contextWindow > 0) window = found.contextWindow;
    } catch { /* unknown window */ }
  }
  windowCache.set(key, window);
  return window;
}

/** The work set without `master` and this session's own board (§22.9.4). */
function filterWork(work: Record<string, string[]>, sessionId: string): Record<string, string[]> {
  const excluded = new Set([boardObject("master"), boardObject(sessionId)]);
  return Object.fromEntries(Object.entries(work).filter(([object]) => !excluded.has(object)));
}

const missingFile = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException)?.code ?? "");
const within = (root: string, file: string) => {
  const rel = path.relative(root, file);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
};

type Rec = (patch: Record<string, unknown>) => void;
type StagedInput = { content?: Content; params: any; master?: boolean; commit: PromiseCommit; operation: "session_start" | "session_duplicate" };
type MemberStart = { ref: StationRef; session_id: string; validate: () => void; started: () => void };
/** One session's outcome inside `agent_update.switch.results` (§16.14.3). */
export interface SwitchOutcome {
  session_id: string;
  station?: { station_id: string; name: string; revision: string };
  state: "switched" | "recorded" | "pending" | "rejected" | "unchanged";
  path?: SwitchPath;
  reason?: string;
  error_code?: string;
  console_url?: string;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const writeJson = (file: string, data: unknown, durable = false, commit?: PromiseCommit) => {
  const temp = `${file}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), { flush: durable || Boolean(commit) });
    if (commit) commit(() => fs.renameSync(temp, file));
    else fs.renameSync(temp, file);
    if (commit) syncDirectory(path.dirname(file));
  } finally { if (commit) fs.rmSync(temp, { force: true }); }
};
const readJson = (file: string) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null);

/** Only the registered child of this launch may be cleaned up. */
function killOwned(instanceId: unknown, children: ChildRegistration[], recordedPids: unknown) {
  if (typeof instanceId !== "string" || !instanceId) return;
  const owned = children.filter(child => child.kind !== "candidate" && child.instance_id === instanceId);
  if (Array.isArray(recordedPids)) {
    for (const pid of new Set(recordedPids)) {
      if (typeof pid === "number" && !owned.some(child => child.pid === pid) && platform.processIdentity(pid))
        console.warn("Skipping session child:", { pid, reason: "missing_registration" });
    }
  }
  for (const child of owned) {
    const reason = childMismatch(child);
    if (!reason) {
      try {
        if (platform.signalIdentifiedProcess) platform.signalIdentifiedProcess(child, "SIGKILL");
        else platform.signalProcess(child.pid, "SIGKILL");
      } catch { /* already exited or inaccessible */ }
      setTimeout(() => forgetExitedChild(STATE, child), 1000).unref();
    } else if (reason !== "identity_unavailable") {
      console.warn("Skipping session child:", { pid: child.pid, kind: child.kind, reason });
    }
    forgetExitedChild(STATE, child);
  }
}

interface UserSegment {
  at: string;
  turn_id: string;
  source: "human" | "master";
  caller_id?: string;
  text: string;
}

function readUserSegments(file: string): UserSegment[] {
  let content: string;
  try { content = fs.readFileSync(file, "utf8"); }
  catch { return []; }
  return content.split("\n").flatMap(line => {
    if (!line) return [];
    try {
      const row = JSON.parse(line);
      return typeof row?.at === "string" && typeof row?.turn_id === "string" &&
        (row?.source === "human" || row?.source === "master") && typeof row?.text === "string" ? [row as UserSegment] : [];
    } catch { return []; }
  });
}

type ActivityStartOp = "session_start" | "session_send";

class ManagedSession {
  dir: string;
  archive?: SessionArchive;
  archiveRetryAt = 0;
  meta: any;
  host?: PiTerminalHost;
  piHistoryReturning = false;
  nativeRun?: { route: NativeCliSourceAdapter; execution: string; turn: string };
  ready = false;
  ticking = false;
  drainScheduled = false;
  sourceSwitchScheduled = false;
  cueWaking = false;
  steering?: { turnId: string; transitionId: string; boundary: boolean };
  drainRetry?: ReturnType<typeof setTimeout>;
  batchScheduled = false;
  lastAutoAdvance: string[] = [];
  cueBatch?: { cues: Map<string, CueBatchEntry>; reservation: CoordinationReservation };
  cueSteer?: AbortController;
  compactionScheduled = false;
  contextHistory?: { instance: string; root: string | null };
  lastStop: string | null = null;
  execution?: { turnId: string; call: ReturnType<ExecutionDiagnostics["start"]>; timer: ReturnType<typeof setTimeout> };
  deadlineCleanup?: Promise<void>;
  lastScreen?: string;
  // The PTY can echo and wrap the agent's full input; expose only the projected conversation in that case.
  jaxonCallers?: Map<string, readonly JaXonCaller[]>;
  jaxonControl?: { instanceId: string; tokenDigest: Buffer };
  privateTerminal = false;
  watcher?: fs.FSWatcher;
  listeners = new Set<() => void>();
  checkpoints = new SessionCheckpoints();
  checkpointOutcomes: { turnId: string; outcome: string }[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private savedStatus: string;
  private savedActivity = '';
  activityChanged() {
    const m = this.meta;
    const next = JSON.stringify([m.status, m.active_turn_id, m.queue?.length ?? 0, m.delivery?.stage, m.turn_started_at,
      m.turn_event_at, m.last_turn_outcome, m.cue_new_pending]);
    if (next === this.savedActivity) return false;
    this.savedActivity = next;
    return true;
  }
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
    const p = this.queue.then(() => withArchiveReads(fn));
    this.queue = p.catch(() => {});
    return p;
  }
  file = (name: string) => this.archive ? archivePath(this.archive, name) : path.join(this.dir, name);
  turnState = (turnId: string) => this.file(`inbox/${turnId}.state.json`);
  hasFile(name: string) { return this.archive ? this.archive.has(name) : fs.existsSync(this.file(name)); }
  async restore(signal?: AbortSignal, publication?: { prepare: (directory: string) => Record<string, unknown>; commit: PromiseCommit }) {
    const archive = this.archive;
    if (!archive) return;
    const temporary = archiveTemporary(this.dir, "restore");
    try {
      platform.createPrivateDirectory(temporary);
      await archive.restore(temporary, signal);
      const meta = publication?.prepare(temporary) ?? this.meta;
      writeJson(path.join(temporary, "meta.json"), diskMeta(meta), true);
      if (publication) syncDirectory(path.join(temporary, "inbox"));
      syncDirectory(temporary);
      if (publication) publication.commit(() => fs.renameSync(temporary, this.dir));
      else fs.renameSync(temporary, this.dir);
      // The complete installed directory wins even if cleanup is interrupted.
      this.meta = meta;
      this.archive = undefined;
      syncDirectory(sessionsDirectory());
    } catch (error) {
      signal?.throwIfAborted();
      if (this.archive && !(publication && error instanceof OpError)) fail("SESSION_ARCHIVE_UNAVAILABLE", this.meta.session_id,
        { retryable: ["ENOSPC", "EIO", "EBUSY", "EMFILE"].includes((error as NodeJS.ErrnoException).code ?? "") });
      throw error;
    } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
    try {
      fs.rmSync(archive.filename, { force: true });
      fs.rmSync(archiveMetaFile(this.meta.session_id), { force: true });
      syncDirectory(sessionsDirectory());
    } catch (error) { console.error("Cleaning restored session archive", this.meta.session_id, error); }
  }
  entries = () => readEntries(this.file("session.jsonl"), this.meta.session_id);
  private assistantUsageLog = new AssistantUsageLog();
  private activitySegments?: UserSegment[];
  assistantUsage = (start = 0) => this.assistantUsageLog.read(this.file("session.jsonl"), start);
  userSegments() { return this.activitySegments ??= readUserSegments(this.file("activity.jsonl")); }
  save(commit?: PromiseCommit) {
    const now = Date.now();
    const status = publicStatus(this.meta);
    // `updated_at` tracks metadata writes; a closed session's metadata is still rewritten by
    // unrelated work (read markers, normalization, archive sidecars). Its close time is frozen,
    // so a closed session must not look freshly updated to observers.
    if (status !== "closed") this.meta.updated_at = now;
    const before = this.savedStatus;
    if (this.meta.status === "idle" && !this.meta.queue?.length) this.meta.idle_since ??= this.meta.updated_at;
    else this.meta.idle_since = null;
    if (status === "closed") this.meta.closed_at ??= now;
    else this.meta.closed_at = null;
    if (this.meta.status === "failed") {
      if (this.meta.last_turn_outcome !== "not_delivered") this.meta.last_turn_outcome = "failed";
      this.meta.error_code ||= "SESSION_FAILED";
      this.meta.last_error ||= this.meta.error_code;
      this.meta.pending_request = null;
    }
    const durable = Boolean(this.meta.abort_items?.length || this.meta.member_abort_stop || this.meta.recovery_attempt ||
      this.meta.segment_transition || this.meta.explicitly_closed);
    if (this.meta.reply_claim && this.meta.reply_claim.request_id !== this.meta.pending_request?.request_id) this.meta.reply_claim = undefined;
    if (this.archive) {
      platform.createPrivateDirectory(ARCHIVE_META);
      writeJson(archiveMetaFile(this.meta.session_id), { archive: this.archive.identity, meta: diskMeta(this.meta) }, durable, commit);
      if (durable) syncDirectory(ARCHIVE_META);
    } else writeJson(this.file("meta.json"), diskMeta(this.meta), durable, commit);
    this.savedStatus = this.meta.status;
    this.onSave(this, before);
    this.notify();
  }
  set(patch: Record<string, unknown>, commit?: PromiseCommit) {
    const previous = commit ? { ...this.meta } : undefined;
    Object.assign(this.meta, patch);
    let published = false;
    try {
      this.save(commit && (effect => {
        const result = commit(effect);
        published = true;
        return result;
      }));
    } catch (error) {
      if (previous && !published) {
        for (const key of Object.keys(this.meta)) if (!Object.hasOwn(previous, key)) delete this.meta[key];
        Object.assign(this.meta, previous);
      }
      throw error;
    }
  }
}

export class SessionSupervisor {
  sessions = new Map<string, ManagedSession>();
  verifying = new Set<string>();
  onStationStatus?: (ref: StationRef, before: string, after: string) => void;
  onCheckpointStatus?: (ref: StationRef, sessionId: string, agent: string, status: string, outcome?: string) => void;
  onCheckpointTurnEnd?: (ref: StationRef, sessionId: string, agent: string, status: string, outcome: string) => void;
  private readonly checkpointEpoch = randomUUID();
  onActivityStateChanged?: (ref: StationRef) => void;
  private readonly preparingDispatchActivity = new WeakSet<ManagedSession>();
  onActivityDispatch?: (ref: StationRef, agent: string, sessionId: string, turnId: string, delivery: "queued" | "steered") => void;
  onActivityStart?: (ref: StationRef, agent: string, sessionId: string, turnId: string, op: ActivityStartOp) => void;
  onCueWoken?: (ref: StationRef, sessionId: string, commit: CueCommit) => void;

  admitCueWake?: (ref: StationRef, agent: string, sessionId: string, reopening: boolean,
    skipPendingBarrier?: boolean) => (() => void) | Promise<() => void>;
  cueWakePaused?: () => boolean;

  beforeMemberLaunch?: (ref: StationRef) => StationRef;
  readContext?: (ref: StationRef, agent: string, session: string) => ContextSnapshot;
  readLocalPrompt?: (ref: StationRef, agent: string) => string | undefined;
  private readonly admission: ActivityRegistry;
  private readonly executions: ExecutionDiagnostics;
  private readonly activeLeases = new Map<string, () => void>();
  private readonly endpointProbes = new Map<string, { at: number; reachable: boolean }>();
  private packing = false;
  private readonly interruptedArchives = new Map<string, string[]>();
  private onSave = (s: ManagedSession, before: string) => {
    const after = s.meta.status;
    if (before !== after) {
      s.checkpoints.status(after);
      if (s.meta.station && ["failed", "waiting_input", "closed"].includes(after))
        this.onCheckpointStatus?.(s.meta.station, s.meta.session_id, s.meta.agent, publicStatus(s.meta), s.meta.last_turn_outcome ?? undefined);
      this.syncSessionLease(s);
      if (after === "failed" && s.host) void s.run(async () => {
        if (s.meta.status === "failed") await this.stopProcess(s);
      }).catch(console.error);
    }
    for (const { turnId, outcome } of s.checkpointOutcomes.splice(0)) {
      const failed = ["model_error", "failed", "max_tokens"].includes(outcome) && !(s.meta.queue ?? []).length;
      if (s.checkpoints.finish(turnId, failed) && s.meta.station)
        this.onCheckpointTurnEnd?.(s.meta.station, s.meta.session_id, s.meta.agent, this.effectiveStatus(s.meta), outcome);
    }
    if (s.meta.station && s.activityChanged()) this.onActivityStateChanged?.(s.meta.station);
    if (s.meta.station && before !== after) this.onStationStatus?.(s.meta.station,
      publicStatus({ status: before }), publicStatus(s.meta));
    this.scheduleBatch(s);
    this.scheduleCompaction(s);
    this.scheduleDrain(s);
    if (s.meta.source?.switch?.state === "pending") this.scheduleSourceSwitch(s);
  };

  /** Only one host may own state/: the lock is kernel-held and vanishes with its process. */
  private connections: ConnectionManager;
  private readiness: ReadinessService;
  private readonly sources = new SessionSourceRouter();
  constructor(connections: ConnectionManager, readiness: ReadinessService, admission: ActivityRegistry,
    executions: ExecutionDiagnostics) {
    this.executions = executions;
    this.admission = admission;
    this.connections = connections;
    this.readiness = readiness;
    // Readiness owns the retry plan; the supervisor owns which revisions still wait for it.
    this.readiness.pendingTargets = () => this.pendingReadinessTargets();
    this.readiness.onSettled = () => {
      void this.settlePendingSourceSwitches()
        .catch((error) => console.error("Settling readiness switches", error));
    };
    fs.mkdirSync(sessionsDirectory(), { recursive: true });
    try { cleanInterruptedArchiveReads(); }
    catch (error) { console.error("Cleaning interrupted archive reads", error); }
    const entries = fs.readdirSync(sessionsDirectory());
    const ids = new Set(entries.map(name => name.replace(/\.zst$/, "")).filter(name => /^ses_[a-f0-9]+$/.test(name)));
    for (const id of ids) {
      const dir = path.join(sessionsDirectory(), id);
      let archive: SessionArchive | undefined;
      let meta: any;
      try {
        const directory = fs.lstatSync(dir, { throwIfNoEntry: false });
        if (directory?.isDirectory()) meta = readJson(path.join(dir, "meta.json"));
        else if (!directory) {
          const file = `${dir}.zst`;
          if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
          archive = new SessionArchive(file, id);
          meta = { ...archive.meta };
          try {
            const overlay = readJson(archiveMetaFile(id));
            if (overlay?.archive === archive.identity && overlay.meta?.session_id === id &&
                (overlay.meta.status === "closed" || ["closed", "failed"].includes(overlay.meta.abort_internal_status)))
              meta = overlay.meta;
          } catch { /* Archive metadata is sufficient without the read overlay. */ }
        }
      } catch { continue; } // Unknown or unreadable old data is left on disk.
      if (meta?.session_id !== id || typeof meta.agent !== "string" || typeof meta.workspace !== "string") continue;
      const internal = meta.abort_internal_status;
      delete meta.abort_internal_status;
      if (internal) meta.status = internal;
      let migrated = meta.status !== publicStatus(meta);
      if (meta.status === "dormant") meta.status = meta.queue?.length ? "idle" : "closed";
      if (!meta.member_abort_stop && meta.status === "running" && meta.queue?.length && (!meta.instance_id || ["completed", "aborted", "max_tokens"].includes(meta.last_turn_outcome))) meta.status = "idle";
      if (meta.status === "running" && meta.waiting_input) meta.status = "waiting_input";
      if (!meta.explicitly_closed && meta.status === "closed" && ["failed", "not_delivered"].includes(meta.last_turn_outcome) && meta.error_code) meta.status = "failed";
      if (meta.status === "failed") {
        if (meta.last_turn_outcome !== "not_delivered") meta.last_turn_outcome = "failed";
        meta.error_code ||= "SESSION_FAILED";
        meta.last_error ||= meta.error_code;
        if (meta.pids?.length) {
          killOwned(meta.instance_id, registeredChildren(STATE), meta.pids);
          meta.pids = [];
          meta.instance_id = null;
        }
        migrated = true;
      }
      if (meta.status === "idle" && !meta.queue?.length && !meta.idle_since) {
        meta.idle_since = meta.last_activity ?? meta.updated_at ?? Date.now();
        migrated = true;
      }
      if (publicStatus(meta) === "closed" && !meta.closed_at) {
        meta.closed_at = meta.updated_at ?? Date.now();
        migrated = true;
      }
      if (["idle", "closed"].includes(meta.status) && meta.last_turn_outcome === "completed" &&
          (meta.error_code != null || meta.last_error != null)) {
        meta.error_code = meta.last_error = null;
        migrated = true;
      }
      if (typeof meta.cue_launch_pending === "number") meta.cue_starting = true;
      for (const key of ["cue_wake_starts", "cue_wake_finished_at", "cue_deferred_until", "cue_retry_at",
        "cue_wake_error", "cue_wake_paused", "cue_launch_pending", "turn_cue_hop", "cue_trigger_finished_at",
        "pending_cues", "dropped_cues", "pending_cue_wake", "cue_inbox_version"]) {
        if (Object.hasOwn(meta, key)) { delete meta[key]; migrated = true; }
      }
      if (meta.source?.switch?.state === "applying") {
        meta.source.switch = { ...meta.source.switch, state: "pending" };
        migrated = true;
      }
      if (migrated && !archive) writeJson(path.join(dir, "meta.json"), diskMeta(meta));
      const s = new ManagedSession(dir, meta, this.onSave);
      s.archive = archive;
      this.sessions.set(id, s);
      this.syncSessionLease(s);
    }
    void this.cleanInterruptedArchives(entries);
    setInterval(() => this.tick(), TICK_MS).unref();
  }

  private async cleanInterruptedArchives(names: string[]) {
    for (const name of names) {
      const id = /^(ses_[a-f0-9]+)\.(?:zst\.tmp|retired|restore)-[a-f0-9-]{36}$/.exec(name)?.[1];
      if (!id) continue;
      const pending = this.interruptedArchives.get(id) ?? [];
      pending.push(name);
      this.interruptedArchives.set(id, pending);
    }
    for (const id of this.interruptedArchives.keys()) {
      const session = this.sessions.get(id);
      if (!session?.archive) continue;
      try {
        await session.archive.verify();
        this.collectInterruptedArchives(id);
      } catch (error) { console.error("Retaining interrupted session storage", id, error); }
    }
  }

  private collectInterruptedArchives(id: string) {
    for (const name of this.interruptedArchives.get(id) ?? [])
      fs.rmSync(path.join(sessionsDirectory(), name), { recursive: true, force: true });
    this.interruptedArchives.delete(id);
  }

  private syncSessionLease(s: ManagedSession) {
    const id = s.meta.session_id;
    this.activeLeases.get(id)?.();
    this.activeLeases.delete(id);
    if (BUSY.includes(s.meta.status)) this.activeLeases.set(id, this.admission.enter(`session:${id}:${s.meta.status}`));
  }

  /** Start only once the Station hooks are wired and the full roster of sessions is loaded. */
  recoverOnStartup() {
    const children = registeredChildren(STATE);
    for (const child of children) forgetExitedChild(STATE, child);
    for (const s of [...this.sessions.values()]) {
      if (s.archive) {
        // Packing runs after the terminal outcome is saved. Only the directory
        // can contain a turn outcome waiting for journal replay.
        this.scheduleDrain(s);
        continue;
      }
      this.replayTerminalAbort(s);
      const own = this.ownEntries(s);
      const paired = new Map(own.filter(entry => entry.type === "message" && entry.message?.role === "user").map(entry => [entry.parentId, entry]));
      const committed = own.filter(entry => entry.type === "custom" && entry.customType === "mcp_turn_intent" &&
        paired.has(entry.id) && contentSha256(paired.get(entry.id).message.content) === entry.data?.content_sha256);
      const committedCueTurns = committed.filter(entry => entry.data?.origin === "cue" &&
        (!entry.data.merged_batch || entry.data.merged_batch.independent));
      if (s.meta.cue_new_pending && !committedCueTurns.length) {
        killOwned(s.meta.instance_id, children, s.meta.pids);
        this.activeLeases.get(s.meta.session_id)?.();
        this.activeLeases.delete(s.meta.session_id);
        this.sessions.delete(s.meta.session_id);
        fs.rmSync(s.dir, { recursive: true, force: true });
        continue;
      }
      if (s.meta.cue_new_pending) killOwned(s.meta.instance_id, children, s.meta.pids);
      for (const { data } of committedCueTurns) {
        if (data.cue_commit && data.merged_batch) this.recordCueCommit(s, data.cue_commit, data.merged_batch.batch_id);
        else this.recordCueWake(s, data.turn_id, readJson(s.turnState(data.turn_id)));
      }
      const batches = committed.filter(entry => entry.data?.merged_batch);
      const lastBatch = batches.at(-1)?.data.merged_batch as BatchCommit | undefined;
      const committedReopen = lastBatch?.reopens_closed && lastBatch.allocated_seq > s.meta.turn_seq;
      if (s.meta.explicitly_closed && !committedReopen) {
        if (s.meta.queue?.length || s.meta.pids?.length || s.meta.status !== "closed" || s.meta.active_batch) {
          killOwned(s.meta.instance_id, children, s.meta.pids);
          this.cancelQueued(s);
          s.set({ status: "closed", instance_id: null, pids: [], active_batch: null, pending_request: null });
        }
        continue;
      }
      if (s.meta.active_batch || batches.length) {
        killOwned(s.meta.instance_id, children, s.meta.pids);
        if (this.restoreBatches(s, batches) || this.restoreCueGroup(s, batches)) continue;
      }
      if (s.meta.recovery_attempt?.kind === "queue" && resumingQueue(s.meta) && !s.meta.active_batch) {
        killOwned(s.meta.instance_id, children, s.meta.pids);
        s.set({ status: "closed", instance_id: null, pids: [] });
        continue;
      }
      if (!LIVE.includes(s.meta.status)) {
        this.scheduleDrain(s);
        if (s.meta.cue_starting) s.set({ cue_starting: false });
        continue;
      }
      killOwned(s.meta.instance_id, children, s.meta.pids);
      const done = this.admission.enter(`session_recovery:${s.meta.session_id}`);
      s.run(async () => {
        if (s.meta.member_abort_stop || s.meta.segment_transition) return this.recover(s, "HOST_RESTARTED");
        this.pump(s);
        if (s.meta.status === "idle") {
          s.set({ instance_id: null, pids: [], ...(paused(s.meta) || this.idleExpired(s) ? { status: "closed" } : {}) });
          return;
        }
        return this.recover(s, "HOST_RESTARTED");
      }).catch((error) => console.error("Recovering session", s.meta.session_id, error)).finally(done);
    }
    for (const s of this.sessions.values()) if (s.meta.source_apply_admission) {
      const done = this.admission.enter(`source_apply_restore:${s.meta.session_id}`);
      void store.withCurrentPreset(s.meta.agent, undefined, async () => {
        const admission = s.meta.source_apply_admission;
        if (!admission || !Array.isArray(admission.session_ids) || !admission.target) return;
        await this.applySources(admission.session_ids, admission.target);
        await s.run(async () => {
          if (s.meta.source_apply_admission === admission) s.set({ source_apply_admission: undefined });
        });
      }).catch((error) => console.error("Recovering source application", s.meta.session_id, error)).finally(done);
    }
  }

  async hibernateIdle() {
    for (const s of this.sessions.values()) {
      if (s.meta.status !== "idle" || (s.meta.queue ?? []).length) continue;
      await s.run(async () => {
        if (s.meta.status !== "idle" || (s.meta.queue ?? []).length) return;
        await this.stopProcess(s);
        s.set({ instance_id: null, pids: [], ...(this.idleExpired(s) ? { status: "closed" } : {}) });
      });
    }
  }

  private idleExpired(s: ManagedSession) {
    return s.meta.status === "idle" && !s.meta.queue?.length && !s.meta.pending_request &&
      Date.now() - (s.meta.idle_since ?? s.meta.last_activity ?? s.meta.updated_at ?? Date.now()) >= IDLE_MS;
  }

  sessionCounts() {
    const counts: Record<string, number> = {};
    for (const s of this.sessions.values()) { if (s.meta.cue_new_pending) continue; const status = publicStatus(s.meta); counts[status] = (counts[status] ?? 0) + 1; }
    return counts;
  }

  allMetadata() {
    const checked = new Map<string, boolean>();
    return [...this.sessions.values()].filter(s => !s.meta.cue_new_pending && s.archive?.objectsReadable(checked) !== false)
      .map(s => diskMeta(s.meta));
  }

  private ownEntries(s: ManagedSession, entries = s.entries()) {
    return entries.slice(s.meta.ledger_start_index ?? 0);
  }

  private questionMessage(s: ManagedSession, entry: any, parent: any): { author: QuestionAuthor; text: string } | undefined {
    if (entry.type !== "message") return;
    const text = questionText(entry.message?.content);
    if (!text) return;
    if (entry.message.role === "assistant")
      return { author: s.meta.agent === JAXON ? "system" : "member", text };
    if (entry.message.role !== "user" || parent?.customType !== "mcp_turn_intent" || parent.data?.origin) return;
    const segment = s.userSegments().find(item => item.turn_id === parent.data?.turn_id);
    if (segment?.source === "human" && segment.text === text) return { author: "human", text };
    if (segment?.source === "master" && segment.text === parent.data?.dispatch_meta?.goal)
      return { author: "master", text: segment.text };
  }

  resolveMandateQuestion(ref: RecordedQuestion, question: string, stationId?: string): QuestionAuthor | undefined {
    const match = /^(ses_[A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/.exec(ref.id);
    if (!match) return;
    const [, sessionId, id] = match;
    const s = this.sessions.get(sessionId);
    if (!s || s.meta.cue_new_pending || s.meta.station?.station_id !== stationId) return;
    try {
      if (ref.type === "system_event") {
        const { events } = readFromByteOffset(s.file("events.jsonl"), 0);
        const rows = events.filter(event => event.type === "ui_prompt_start" && typeof event.instance_id === "string" &&
          Number.isSafeInteger(event.seq) && `req_${event.instance_id}_${event.seq}` === id);
        return rows.length === 1 && rows[0].title === question ? "system" : undefined;
      }
      const entries = this.ownEntries(s);
      const rows = entries.filter(entry => entry.id === id);
      if (rows.length !== 1) return;
      const parents = entries.filter(entry => entry.id === rows[0].parentId);
      if (parents.length > 1) return;
      const record = this.questionMessage(s, rows[0], parents[0]);
      if (record?.text === question) return record.author;
    } catch {
      // Missing or unreadable history cannot authenticate a source.
      return undefined;
    }
  }

  private questionMessageRefs(s: ManagedSession, entries: any[]) {
    const own = this.ownEntries(s, entries);
    const byId = new Map(own.map(entry => [entry.id, entry]));
    return (entry: any) => {
      if (!byId.has(entry.id) || !this.questionMessage(s, entry, byId.get(entry.parentId))) return undefined;
      return { source_ref: { type: "message" as const, id: `${s.meta.session_id}:${entry.id}` } };
    };
  }

  usageFor(sessionId: string) {
    const s = this.get(sessionId);
    const entries = this.ownEntries(s);
    const cue = cueOriginEntries(entries);
    return { usage: sumUsage(entries), ...(cue.length ? { usage_by_origin: { cue: { origin: "cue" as const, ...sumUsage(cue) } } } : {}) };
  }

  dashboardUsage(bounds: UsageBounds | null): UsageRecord[] {
    const records: UsageRecord[] = [];
    for (const s of this.sessions.values()) {
      const { session_id, agent, task_id, status, station } = s.meta;
      const session: UsageSession = { session_id, agent, task_id, status,
        station: station ? { station_id: station.station_id, name: station.name } : undefined };
      let usage;
      try { usage = s.assistantUsage(s.meta.ledger_start_index ?? 0); }
      catch (error) {
        if (error instanceof OpError && error.code === "SESSION_ARCHIVE_UNAVAILABLE") continue;
        throw error;
      }
      for (const entry of usage) {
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
    return { screen: s.privateTerminal ? "" : result.screen, alive: result.alive };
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
      resume: { operation, arguments: publicMedia(args) },
    });
  }

  private requirePiSession(s: ManagedSession) {
    const route = this.sources.requirePi(s.meta.source);
    if (s.meta.source?.switch?.state === "pending") this.sources.requirePi(s.meta.source.switch.target);
    this.sources.requirePi(store.settingsOf(s.file("preset-snapshot")));
    return route;
  }

  private nativeSelection(s: ManagedSession): { kind: NativeCliKind; source: SessionSource; connection: string } | null {
    const source = sourceOfMeta(s.meta);
    const kind = sessionSourceKind(source);
    if (kind === "pi") return null;
    if (!kind || !source?.connection || sessionSourceKind(store.settingsOf(s.file("preset-snapshot"))) !== kind ||
      store.snapshotConnection(s.file("preset-snapshot")) !== source.connection) return fail("BACKEND_UNAVAILABLE");
    return { kind, source, connection: source.connection };
  }

  *retryCapabilitySources() {
    for (const s of this.sessions.values()) {
      try { yield retrySourceForDirectory(s.file("preset-snapshot")); }
      catch { continue; }
    }
  }

  private gateRetrySnapshot(s: ManagedSession) {
    s.meta.network_recovery_unverified = undefined;
    const admission = requireRetryCapability(retrySourceForDirectory(s.file("preset-snapshot")));
    s.meta.network_recovery_unverified = admission.network_recovery_unverified;
  }

  private gateSnapshot(s: ManagedSession, operation: string, args: unknown, qualify = true) {
    const native = this.nativeSelection(s);
    if (native) { this.connections.native.assertEnabled(native.connection, native.kind); if (qualify) this.gateRetrySnapshot(s); return; }
    this.requirePiSession(s);
    const connection = store.snapshotConnection(s.file("preset-snapshot"));
    if (connection && this.connections.getStatus(connection) !== "active") this.credentialBlock(s.meta.agent, connection, operation, args);
    if (qualify) this.gateRetrySnapshot(s);
  }

  checkDispatchTarget(operation: string, p: any) {
    if (operation === 'session_start') {
      if (p.agent === JAXON) fail('JAXON_USE_ASK_JAXON');
      if (!path.isAbsolute(p.workspace)) fail('WORKSPACE_MUST_BE_ABSOLUTE');
      if (!fs.statSync(p.workspace, { throwIfNoEntry: false })?.isDirectory()) fail('INVALID_WORKSPACE');
      return this.gatePreset(p.agent, operation, p);
    }
    const s = this.get(p.session_id ?? p.source);
    if (s.meta.agent === JAXON) fail('JAXON_USE_ASK_JAXON');
    if (operation === 'session_duplicate' || publicStatus(s.meta) === 'closed') this.gatePreset(s.meta.agent, operation, p);
    if (operation === 'session_duplicate' && p.preset_revision === 'latest') return;
    this.gateSnapshot(s, operation, p, false);
    if (operation === 'session_send' && !p.on_replace && p.delivery !== 'steer' && publicStatus(s.meta) === 'running' &&
        (s.meta.queue ?? []).length >= MAX_QUEUED_TURNS)
      fail('SESSION_BUSY', '', { queue_length: s.meta.queue.length, limit: MAX_QUEUED_TURNS });
  }

  gatePreset(agent: string, operation: string, args: unknown) {
    const cur = store.current(agent);
    const settings = store.settingsOf(cur.dir);
    const kind = sessionSourceKind(settings);
    if (kind && kind !== "pi") {
      const connection = store.harnessOf(cur.dir).connection;
      if (!connection) return fail("BACKEND_UNAVAILABLE");
      this.connections.native.assertEnabled(connection, kind);
      return;
    }
    this.sources.requirePi(settings);
    const status = this.readiness.status(agent);
    if (status.readiness === "ready") return;
    if (!settings.defaultProvider || !settings.defaultModel)
      fail("AGENT_NOT_READY", status.reason ?? agent, { readiness: status.readiness, reason: status.reason ?? null, hint: "agent_update" });
    const connection = store.harnessOf(cur.dir).connection;
    if (connection && this.connections.getStatus(connection) !== "active") this.credentialBlock(agent, connection, operation, args);
    if (!connection && !hasLocalModelEndpoint(cur.dir, settings.defaultProvider, settings.defaultModel))
      this.credentialBlock(agent, null, operation, args);
    fail("AGENT_NOT_READY", status.reason ?? agent, { readiness: status.readiness, reason: status.reason ?? null, hint: "agent_test" });
  }

  // ---------- public operations ----------
  private resolveMedia(id: string, workspace: string | undefined, principal: string): AttachmentRecord | undefined {
    if (!/^att_[\da-f-]{36}$/.test(id)) return;
    const matches = (record: AttachmentRecord) => record.attachment_id === id &&
      record.owner_binding.principal === principal && (workspace === undefined || record.owner_binding.workspace === workspace);
    for (const session of this.sessions.values()) {
      const inherited = (session.meta.fork_media as AttachmentRecord[] | undefined)?.find(matches);
      if (inherited) return inherited;
      const pending = (session.meta.pending_media as AttachmentRecord[] | undefined)?.find(matches);
      if (pending) return pending;
      for (const file of (fs.existsSync(session.file("inbox")) ? fs.readdirSync(session.file("inbox")) : [])) {
        if (typeof file !== "string" || !/^turn_\d+\.json$/.test(file)) continue;
        const turn = file.slice(0, -5);
        if (!fs.existsSync(session.turnState(turn))) continue;
        const state = readJson(session.turnState(turn));
        if (state?.state === "queued" && !(session.meta.queue ?? []).some((item: any) => item.turn_id === turn)) continue;
        const record = (readJson(session.file(`inbox/${file}`))?.attachments as AttachmentRecord[] | undefined)?.find(matches);
        if (record) return record;
      }
    }
  }

  private prepareMedia(p: any, workspace: string) {
    const forwarded = (p[forwardedHumanMedia] as AttachmentRecord[] | undefined) ?? [];
    return prepareMedia(p.attachments ?? [], workspace, p[attachmentPrincipal],
      (id, root, principal) => this.resolveMedia(id, root, principal), forwarded);
  }

  /**
   * Resolve human media the master cites by the message the human wrote it on. Only a turn the
   * daemon itself recorded as human-authored qualifies, so an agent cannot promote its own file
   * into human media, and the reference is checked against the stored object byte for byte.
   */
  resolveMandateHumanMedia(refs: readonly HumanMediaRef[], stationId?: string): AttachmentRecord[] {
    const checked = new Set<string>();
    let total = 0;
    return refs.map(ref => {
      const unavailable = () => fail("MANDATE_MEDIA_NOT_DELIVERED", "The human media could not be delivered.",
        { reason: "mandate_media_unavailable" });
      const match = /^(ses_[A-Za-z0-9_-]+):(turn_\d+)$/.exec(ref.human_message_id);
      if (!match) return unavailable();
      const [, sessionId, turnId] = match;
      const session = this.sessions.get(sessionId);
      if (!session || session.meta.cue_new_pending || (session.meta.station && session.meta.station.station_id !== stationId))
        return unavailable();
      try {
        const attachments = readJson(session.file(`inbox/${turnId}.json`))?.attachments as AttachmentRecord[] | undefined;
        const record = attachments?.[ref.ordinal];
        if (!record || record.owner_binding.principal !== "human" || record.human_message_id !== turnId ||
            record.human_ordinal !== ref.ordinal || record.attachment_id !== ref.attachment_id ||
            record.sha256 !== ref.sha256.toLowerCase() || record.media_type !== ref.media_type) return unavailable();
        return record;
      } catch { return unavailable(); }
    }).map(record => {
      if (checked.has(record.attachment_id)) return record;
      checked.add(record.attachment_id);
      total += record.bytes;
      if (checked.size > 16 || total > 64 * MB) fail("ATTACHMENT_TOO_LARGE");
      try { readMedia(DATA_ROOT, record); }
      catch { fail("MANDATE_MEDIA_NOT_DELIVERED", "", { reason: "mandate_media_unavailable" }); }
      return record;
    });
  }

  private prepareContent(p: any, workspace: string, renderedPrompt?: string) {
    return this.buildContent(renderedPrompt ?? p.prompt, (p.attachments ?? []).map((a: any) => a.type === "text_file" ? a : null),
      workspace, p[checkedTextAttachments]);
  }

  private async checkSessionMedia(s: ManagedSession, records: AttachmentRecord[]) {
    const source = sourceOfMeta(s.meta);
    const snapshot = s.file("preset-snapshot");
    await assertMediaSupported(source, snapshot, records);
    // Pi resends interactive history. Native CLI carries its own context rather than replaying Pi entries.
    if (!isPiSessionSource(source)) return;
    const history = branch(s.entries(), s.meta.leaf_id);
    const compact = history.findLastIndex(entry => entry.type === "compaction");
    const keep = compact < 0 ? 0 : history.findIndex(entry => entry.id === history[compact].firstKeptEntryId);
    const intents = new Map(history.filter(entry => entry.customType === "mcp_turn_intent").map(entry => [entry.id, entry.data?.attachments]));
    const replay = history.slice(Math.max(keep, 0)).flatMap(entry => entry.message?.role === "user" ? intents.get(entry.parentId) ?? [] : []);
    await assertMediaSupported(source, snapshot, committedMedia(s.file, replay));
  }

  prepareStart(p: any, renderedPrompt?: string) {
    if (p.agent === JAXON) fail("JAXON_USE_ASK_JAXON");
    if (!path.isAbsolute(p.workspace)) fail("WORKSPACE_MUST_BE_ABSOLUTE");
    if (!fs.statSync(p.workspace, { throwIfNoEntry: false })?.isDirectory()) fail("INVALID_WORKSPACE");
    return this.prepareContent(p, p.workspace, renderedPrompt);
  }

  prepareCueNew(agent: string, workspace: string) {
    this.gatePreset(agent, "session_start", { agent, workspace });
    requireRetryCapability(retrySourceForDirectory(store.current(agent).dir));
    if (!path.isAbsolute(workspace) || !fs.statSync(workspace, { throwIfNoEntry: false })?.isDirectory()) fail("INVALID_WORKSPACE");
    try { fs.accessSync(workspace, fs.constants.W_OK); }
    catch { fail("INVALID_WORKSPACE", "The cue workspace is not writable"); }
  }

  async createCueSession(agent: string, workspace: string, membership: MemberStart) {
    return this.createSession(agent, workspace, null, () => {}, membership, true);
  }

  async discardCueSession(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    try { await this.stopProcess(s); } catch { /* The uncommitted process may already be gone. */ }
    this.sessions.delete(sessionId);
    fs.rmSync(s.dir, { recursive: true, force: true });
  }

  async startSession(p: any, rec: Rec, membership?: MemberStart, options: { master?: boolean; renderedPrompt?: string; commit?: PromiseCommit } = {}) {
    const content = this.prepareStart(p, options.renderedPrompt);
    const media = this.prepareMedia(p, p.workspace);
    if (media.length) {
      const preset = store.current(p.agent);
      await assertMediaSupported(readSourceLayer(preset.dir, preset.rev), preset.dir, media.map(m => m.record));
    }
    this.gatePreset(p.agent, "session_start", p);
    if (content !== undefined) requireRetryCapability(retrySourceForDirectory(store.current(p.agent).dir));
    const staged: StagedInput | undefined = options.commit ? { content, params: { ...p, [preparedMedia]: media }, master: options.master, commit: options.commit, operation: "session_start" } : undefined;
    const s = await this.createSession(p.agent, p.workspace, p.task_id ?? null, rec, membership, false, content === undefined, media.map(m => m.record), staged);
    if (staged) membership?.started();
    const turnId = staged ? s.meta.active_turn_id : content === undefined ? undefined : await s.run(() => this.withDispatchActivity(s, options.master, () => this.deliver(s, content, undefined, rec, "session_start",
      { ...p, [preparedMedia]: media }, membership?.started, membership?.validate, undefined, { master: options.master, follows: false })));
    return { session_id: s.meta.session_id, turn_id: turnId ?? null, ...mediaResult(turnId ? readJson(s.file(`inbox/${turnId}.json`))?.attachments : undefined), task_id: s.meta.task_id, workspace: s.meta.workspace,
      preset_revision: s.meta.preset_revision, ...statusFields(s.meta), leaf_id: s.meta.leaf_id,
      ...(s.meta.station ? { station: stationRef(s.meta.station), same_role_sessions: this.sameRoleSessions(s) } : {}) };
  }

  /** Fork a byte-exact settled history prefix into an equal, independent session (§23.4). */
  async duplicateSession(sourceId: string, p: any, rec: Rec, membership?: MemberStart, options: { master?: boolean; renderedPrompt?: string; commit?: PromiseCommit } = {}) {
    const source = this.get(sourceId);
    if (source.meta.agent === JAXON) fail("JAXON_USE_ASK_JAXON");
    const sourceFile = source.file("session.jsonl");
    if (!fs.existsSync(sourceFile)) fail("SESSION_NOT_FOUND", sourceId);
    const workspace = p.workspace ?? source.meta.workspace;
    if (!path.isAbsolute(workspace)) fail("WORKSPACE_MUST_BE_ABSOLUTE");
    if (!fs.statSync(workspace, { throwIfNoEntry: false })?.isDirectory()) fail("INVALID_WORKSPACE");
    if (p.preset_revision !== undefined && !["same", "latest"].includes(p.preset_revision)) fail("INVALID_ARGUMENT", "Invalid preset_revision");
    this.gatePreset(source.meta.agent, "session_duplicate", p);
    if ((p.preset_revision ?? "same") === "same") this.gateSnapshot(source, "session_duplicate", p, false);
    let fork;
    try {
      fork = readHistoryFork(sourceFile, p.at_leaf, source.meta.active_turn_id,
        Boolean(source.meta.active_turn_id && source.meta.turn_outcomes?.[source.meta.active_turn_id]));
    } catch (error) {
      if (missingFile(error)) fail("SESSION_NOT_FOUND", sourceId);
      throw error;
    }

    const media = this.prepareMedia(p, workspace);
    const content = p.prompt === undefined ? undefined : this.prepareContent(p, workspace, options.renderedPrompt);
    const root = fs.realpathSync(workspace);
    const staged: StagedInput | undefined = options.commit ? { content, params: { ...p, [preparedMedia]: media }, master: options.master, commit: options.commit, operation: "session_duplicate" } : undefined;
    const inheritedMedia: AttachmentRecord[] = [];
    if (fork.bytes.includes(Buffer.from('"attachments"'))) {
      const records = new Map<string, AttachmentRecord>();
      const ids = new Set<string>();
      for (const entry of fork.prefixEntries) {
        if (entry.customType === "mcp_turn_intent")
          for (const item of entry.data?.attachments ?? []) ids.add(item.attachment_id);
      }
      for (const attachmentId of ids) {
        const principal = p[attachmentPrincipal];
        const record = principal && this.resolveMedia(attachmentId, undefined, principal);
        if (!record) fail("ATTACHMENT_NOT_AVAILABLE");
        const authorized = this.resolveMedia(attachmentId, root, principal) || media.some(item => item.record.source === "media_file"
          && item.record.media_type === record.media_type && item.record.sha256 === record.sha256);
        if (!authorized) fail("ATTACHMENT_NOT_AVAILABLE");
        records.set(attachmentId, record);
      }
      inheritedMedia.push(...records.values());
    }
    const id = membership?.session_id ?? allocateSessionId();
    const dir = path.join(sessionsDirectory(), id);
    const temp = path.join(sessionsDirectory(), `.tmp-duplicate-${id}`);
    fs.rmSync(temp, { recursive: true, force: true });
    let s: ManagedSession | undefined;
    const published = { value: false };
    try {
      for (const child of ["inbox", "home", "artifacts"]) fs.mkdirSync(path.join(temp, child), { recursive: true });
      fs.writeFileSync(path.join(temp, "session.jsonl"), fork.bytes, { flag: "wx" });
      if (fs.existsSync(source.file("artifacts")))
        fs.cpSync(source.file("artifacts"), path.join(temp, "artifacts"), { recursive: true, verbatimSymlinks: true });
      const latest = p.preset_revision === "latest";
      const snapshot = latest
        ? await store.snapshotRevision(source.meta.agent, path.join(temp, "preset-snapshot"))
        : (() => {
            fs.cpSync(source.file("preset-snapshot"), path.join(temp, "preset-snapshot"), { recursive: true, verbatimSymlinks: true });
            return { presetId: source.meta.preset_id, rev: source.meta.preset_revision,
              connection: store.snapshotConnection(source.file("preset-snapshot")) };
          })();
      membership?.validate();
      const snapshotDir = path.join(temp, "preset-snapshot");
      sealSnapshotConfigs(snapshotDir);
      const inherited = latest ? null : sourceOfMeta(source.meta);
      if (!latest && !inherited) fail("AGENT_NOT_READY", "The source session has no usable source record");
      // Copy authoritative source fields, never the source session's pending/rejected switch runtime.
      // `latest` takes the same fields from the just-snapshotted preset CURRENT.
      const selected = inherited ?? readSourceLayer(snapshotDir, snapshot.rev);
      if (!isPiSessionSource(selected)) {
        if (content !== undefined && media.length) fail("ATTACHMENT_UNSUPPORTED");
        fail("BACKEND_PROTOCOL_UNSUPPORTED");
      }
      const sourceRecord: SourceRecord = {
        provider: selected.provider, model: selected.model, thinking: selected.thinking,
        connection: selected.connection ?? null, preset_revision: selected.preset_revision,
        confirmed: latest ? false : source.meta.source?.confirmed ?? true,
      };
      if (content !== undefined) {
        await assertMediaSupported(sourceRecord, snapshotDir, media.map(m => m.record));
        requireRetryCapability(retrySourceForDirectory(snapshotDir));
      }
      const pendingMedia = content === undefined ? commitMedia(media).map(record => bindMedia(record, root, id)) : [];
      const now = Date.now();
      const meta = {
        session_id: id, agent: source.meta.agent, workspace, task_id: p.task_id ?? source.meta.task_id ?? null,
        preset_id: snapshot.presetId, preset_revision: snapshot.rev, source: sourceRecord,
        duplicated_from: { session_id: sourceId, leaf: fork.leaf }, ledger_start_index: fork.entries,
        ...(inheritedMedia.length ? { fork_media: inheritedMedia.map(record => bindMedia(record, root, id)) } : {}),
        ...(pendingMedia.length ? { pending_media: pendingMedia } : {}),
        ...(content === undefined && p.attachments?.some((a: any) => a.type === "text_file")
          ? { pending_text: this.prepareContent({ ...p, prompt: "" }, workspace) } : {}),
        refreeze: { reason: "duplicate", at: now, ...(membership ? { station_revision: membership.ref.revision } : {}) },
        refreeze_counts: { duplicate: 1 },
        status: "idle", instance_id: null, active_turn_id: null, last_turn_outcome: null, leaf_id: fork.leaf,
        event_offset: 0, event_seq: 0, delivery: null, pending_request: null, pids: [], turn_seq: fork.turnSeq,
        created_at: now, queue: [], turn_outcomes: {}, abort_reason: null,
        ...(membership ? { station: { ...membership.ref } } : {}),
      };
      if (membership) {
        const local = latest ? this.readLocalPrompt?.(membership.ref, source.meta.agent)
          : readJson(source.file('embedded-system.json'))?.station_local_prompt;
        this.bindEmbeddedPrompt(temp, source.meta.agent, id, typeof local === 'string' ? local : undefined);
      }
      const initial = membership && this.readContext ? this.readContext(membership.ref, source.meta.agent, id) : undefined;
      if (initial) {
        const blocks = snapshotBlocks(initial, id, 1);
        const data = { session_id: id, baseline_epoch: 1, reason: 'duplicate',
          deleted: blocks.filter(block => block.payload === null).map(ackBlock) };
        const resetId = randomUUID();
        fs.appendFileSync(path.join(temp, 'session.jsonl'), (fork.bytes.at(-1) === 10 ? '' : '\n') + JSON.stringify({
          type: 'custom', customType: 'context_baseline_reset', id: resetId, parentId: fork.leaf,
          timestamp: new Date(now).toISOString(), data,
        }) + '\n', { flush: true });
        meta.leaf_id = resetId;
        this.recordContextReset(path.join(temp, 'context-baseline.json'), 1, undefined, blocks);
      }
      const readyMeta = meta;
      if (staged) {
        s = this.publishStagedSession(temp, dir, readyMeta, staged, published, membership?.validate);
        rec({ session_id: id, ...(s.meta.active_turn_id ? { turn_id: s.meta.active_turn_id } : {}) });
        membership?.started();
      } else {
        writeJson(path.join(temp, "meta.json"), readyMeta);
        fs.renameSync(temp, dir);
        s = new ManagedSession(dir, readyMeta, this.onSave);
        this.sessions.set(id, s);
        s.save();
      }
      // The copy needs its own window before any advice is computed for it.
      await this.resolveWindow(s).catch((error) => console.error("Resolving the model window", s!.meta.session_id, error));
      let turnId: string | undefined = staged ? s.meta.active_turn_id ?? undefined : undefined;
      if (!staged && content !== undefined) {
        turnId = await s.run(() => this.deliver(s!, content, undefined, () => {}, "session_duplicate", { ...p, [preparedMedia]: media },
          membership?.started, membership?.validate, undefined, { master: options?.master, follows: false }));
      }
      const history = { entries: fork.entries, ...(fork.tokensEst !== undefined ? { tokens_est: fork.tokensEst } : {}) };
      const result = { session_id: id, duplicated_from: { session_id: sourceId, leaf: fork.leaf },
        state: publicStatus(s.meta), preset_revision: s.meta.preset_revision, task_id: s.meta.task_id, workspace,
        ...(s.meta.network_recovery_unverified === true ? { network_recovery_unverified: true as const } : {}),
        ...(s.meta.station ? { station: stationRef(s.meta.station) } : {}), history, ...(turnId ? { turn_id: turnId } : {}), ...mediaResult(turnId ? readJson(s.file(`inbox/${turnId}.json`))?.attachments : pendingMedia) };
      rec(result);
      return result;
    } catch (error) {
      if (staged && published.value) throw error;
      if (s) {
        try { await this.stopProcess(s); } catch { /* Best-effort process cleanup before removing the fork. */ }
        this.sessions.delete(id);
      }
      fs.rmSync(temp, { recursive: true, force: true });
      fs.rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }

  duplicationEstimate(sourceId: string) {
    const source = this.get(sourceId);
    if (!fs.existsSync(source.file("session.jsonl"))) return { entries: 0 };
    const fork = readHistoryFork(source.file("session.jsonl"), undefined, source.meta.active_turn_id,
      Boolean(source.meta.active_turn_id && source.meta.turn_outcomes?.[source.meta.active_turn_id]));
    return { entries: fork.entries, ...(fork.tokensEst !== undefined ? { tokens_est: fork.tokensEst } : {}) };
  }

  /** The role's other unclosed sessions, oldest first; siblings are peers, not successors (§16.3). */
  private sameRoleSessions(s: ManagedSession) {
    const ref = s.meta.station!;
    return [...this.sessions.values()]
      .filter((other) => other !== s && publicStatus(other.meta) !== "closed" && other.meta.agent === s.meta.agent && other.meta.station?.station_id === ref.station_id)
      .sort((a, b) => (a.meta.created_at ?? 0) - (b.meta.created_at ?? 0))
      .map((other) => ({ session_id: other.meta.session_id, status: this.effectiveStatus(other.meta), last_activity_at: other.meta.updated_at ?? null,
        ...(readContinuityConfig().gate === "on" ? { advice: this.adviceOf(other).advice } : {}) }));
  }

  async askJaXon(p: any, rec: Rec, caller?: JaXonCaller) {
    if (!store.hasDefaultModel(store.settingsOf(store.current(JAXON).dir))) {
      throw new OpError("AGENT_NOT_READY",
        "JaXon is not initialized yet. Call init_jaxon once to bind a connection and model (or configure credentials in the console Connections page first), then use ask_jaxon.",
        { agent: JAXON, readiness: "draft", hint: "init_jaxon" });
    }
    const content = this.buildContent(p.text, p.attachments, null);
    let s: ManagedSession;
    if (p.session_id) {
      s = this.get(p.session_id);
      if (s.meta.agent !== JAXON) fail("SESSION_AGENT_MISMATCH");
    } else {
      this.gatePreset(JAXON, "ask_jaxon", p);
      requireRetryCapability(retrySourceForDirectory(store.current(JAXON).dir));
      s = await this.createSession(JAXON, store.AGENTS, null, rec);
    }
    return s.run(async () => {
      await this.refresh(s);
      this.gateSnapshot(s, "ask_jaxon", p);
      const callers = s.jaxonCallers ??= new Map();
      const keep = new Set([s.meta.active_turn_id, s.meta.unknown_turn?.turn_id,
        ...(s.meta.queue ?? []).map((item: { turn_id: string }) => item.turn_id)]);
      for (const id of callers.keys()) if (!keep.has(id)) callers.delete(id);
      const bind = (id: string) => {
        const previous = callers.get(id);
        callers.set(id, caller ? [...new Set([...(previous ?? []), caller])] : []);
      };
      if (p.delivery === "steer" && BUSY.includes(s.meta.status)) {
        return { session_id: s.meta.session_id, ...await this.steer(s, p, content, rec, { master: false, jaxonBind: bind }) };
      }
      if (p.delivery === "queued" && BUSY.includes(s.meta.status)) {
        const queued = this.enqueueTurn(s, {}, content, { master: false });
        bind(queued.turn_id);
        rec({ turn_id: queued.turn_id });
        return { session_id: s.meta.session_id, turn_id: queued.turn_id, ...statusFields(s.meta), leaf_id: s.meta.leaf_id,
          delivery: "queued", queued: true, queue_position: queued.position, queue_notice: QUEUE_NOTICE };
      }
      const turnId = await this.deliver(s, content, p.resolve_unknown_turn, patch => {
        if (typeof patch.turn_id === "string") {
          if (p.resolve_unknown_turn?.action === "retry" && !callers.get(patch.turn_id)?.length) callers.set(patch.turn_id, []);
          else bind(patch.turn_id);
        }
        rec(patch);
      }, "ask_jaxon", p);
      return { session_id: s.meta.session_id, turn_id: turnId, ...statusFields(s.meta), leaf_id: s.meta.leaf_id };
    });
  }

  checkpointBoardWritten(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (s?.meta.active_turn_id) s.checkpoints.board(s.meta.active_turn_id);
  }

  async sendToSession(p: any, rec: Rec, started?: () => void, options: { master?: boolean; accepted?: () => void; renderedPrompt?: string; commit?: PromiseCommit } = {}) {
    const s = this.get(p.session_id);
    if (s.meta.agent === JAXON) fail("JAXON_USE_ASK_JAXON");
    const promoteId = p.promote_turn_id ?? p.promote;
    if (promoteId !== undefined) {
      if (p.promote_turn_id !== undefined && p.promote !== undefined && p.promote_turn_id !== p.promote)
        fail("INVALID_ARGUMENT", "promote_turn_id and promote must identify the same turn", { reason: "conflicting_promote_targets" });
      if (p.delivery === "queued") fail("INVALID_ARGUMENT", "A queued turn can only be promoted with delivery=steer", { reason: "invalid_promote_delivery" });
      for (const field of ["prompt", "text", "refs", "limits", "user_mandates", "attachments"])
        if (p[field] !== undefined) fail("INVALID_ARGUMENT", `promote_turn_id cannot be combined with ${field}`, { field, reason: "promote_with_new_content" });
      return s.run(async () => {
        await this.refresh(s);
        return this.promoteTurn(s, promoteId, rec, options);
      });
    }
    if (p.prompt === undefined) fail("INVALID_ARGUMENT", "session_send requires prompt unless promote_turn_id is provided");
    const media = this.prepareMedia(p, s.meta.workspace);
    let content = this.prepareContent(p, s.meta.workspace, options.renderedPrompt);
    return s.run(async () => {
      await this.refresh(s);
      if ((paused(s.meta) || resumingQueue(s.meta)) && p.delivery === "steer") fail("SESSION_BUSY");
      const pending = (s.meta.pending_media ?? []) as AttachmentRecord[];
      const carriesPending = pending.length || s.meta.pending_text;
      if (carriesPending) {
        if (!/\S/.test(p.prompt)) fail("INVALID_ARGUMENT", "", { reason: "dispatch_goal_required" });
        if (pending.some(record => record.owner_binding.principal !== p[attachmentPrincipal])) fail("ATTACHMENT_NOT_AVAILABLE");
        if (s.meta.pending_text) content += s.meta.pending_text;
      }
      const records = [...pending, ...media.map(item => item.record)];
      if (records.length > 16 || records.reduce((sum, record) => sum + record.bytes, 0) > 64 * MB) fail("ATTACHMENT_TOO_LARGE");
      await this.checkSessionMedia(s, records);
      p = { ...p, [preparedMedia]: [...pending.map(record => ({ record })), ...media] };
      if (options.commit && (p.resolve_unknown_turn || s.meta.error_code === "DELIVERY_UNKNOWN"))
        return this.commitUnknownResolution(s, p, content, rec, options.commit, options.master, options.accepted);
      if (!options.commit && p.delivery === "steer") s.cueSteer?.abort();
      const reopening = ["closed", "failed"].includes(s.meta.status);
      const blocked = paused(s.meta) || resumingQueue(s.meta);
      if (options.commit && s.archive) {
        if (p.delivery === "steer" && blocked) fail("SESSION_BUSY");
        if (p.delivery === "steer" && publicStatus(s.meta) === "running") fail("UNKNOWN_OPERATION", "session_send");
        if (!s.hasFile("session.jsonl")) fail("SESSION_NOT_FOUND", s.meta.session_id);
        if (reopening) this.gatePreset(s.meta.agent, "session_send", p);
        const queued = blocked || publicStatus(s.meta) === "running";
        if (!queued) this.checkImmediateContext(s);
        const release = !queued && s.meta.station ? await this.admitCueWake?.(s.meta.station, s.meta.agent, s.meta.session_id, true) : undefined;
        try {
          return await this.commitArchivedSend(s, p, content, queued, rec, options.commit, options.master, options.accepted);
        } finally { release?.(); }
      }
      if (options.commit && !blocked && publicStatus(s.meta) !== "running") {
        if (s.nativeRun || s.steering || s.cueWaking) fail("SESSION_BUSY");
        if (reopening) {
          if (!s.hasFile("session.jsonl")) fail("SESSION_NOT_FOUND", s.meta.session_id);
          this.gatePreset(s.meta.agent, "session_send", p);
        }
        this.checkImmediateContext(s);
        const release = reopening && s.meta.station ? await this.admitCueWake?.(s.meta.station, s.meta.agent, s.meta.session_id, true) : undefined;
        try {
          this.gateSnapshot(s, "session_send", p);
          const recovered = s.meta.status === "failed";
          const result = await this.commitImmediateInput(s, p, content, rec, options.commit, options.master, options.accepted, reopening);
          return recovered ? { ...result, recovered } : result;
        } finally { release?.(); }
      }
      if (options.commit && p.delivery === "steer") {
        return this.commitAuthorizedSteer(s, p, content, rec, options.commit, options.master, options.accepted);
      }
      if (reopening && !s.hasFile("session.jsonl")) fail("SESSION_NOT_FOUND", s.meta.session_id);
      let release: (() => void) | undefined;
      const attempt = reopening && !blocked && !s.meta.explicitly_closed ? this.beginRecovery(s, "host") : undefined;
      try {
        release = reopening && !blocked && s.meta.station
          ? await this.admitCueWake?.(s.meta.station, s.meta.agent, s.meta.session_id, true) : undefined;
        if (reopening) this.gatePreset(s.meta.agent, "session_send", p);
        if (s.archive) await s.restore();
        const mode = p.delivery ?? "queued";
        if (blocked || publicStatus(s.meta) === "running") {
          if (mode === "steer" && !this.needsPromptUpgrade(s)) return this.steer(s, p, content, rec, options);
          this.gateSnapshot(s, "session_send", p);
          const queued = this.enqueueTurn(s, p, content, options);
          rec({ turn_id: queued.turn_id, ...(queued.attachments ? { attachments: queued.attachments } : {}) });
          options.accepted?.();
          return { turn_id: queued.turn_id, ...statusFields(s.meta), leaf_id: s.meta.leaf_id,
            delivery: "queued", queued: true, queue_position: queued.position, queue_notice: QUEUE_NOTICE,
            ...(queued.attachments ? { attachments: queued.attachments } : {}) };
        }
        // A failed session recovers on the same session.jsonl before the new turn (§16.9).
        const recovered = s.meta.status === "failed";
        if (recovered) await this.stopProcess(s);
        if (s.meta.explicitly_closed) s.set({ explicitly_closed: false });
        try {
          const turnId = await this.withDispatchActivity(s, options.master && !p.resolve_unknown_turn, () =>
            this.deliver(s, content, p.resolve_unknown_turn, rec, "session_send", p, started, undefined, undefined,
              { master: options.master, follows: Boolean(p.follows) }, options.accepted));
          if (s.meta.status === "failed") {
            const code = s.meta.error_code ?? "START_FAILED";
            if (recovered) this.noteRecoverFailure(s.meta.session_id);
            return { turn_id: null, status: "closed", leaf_id: s.meta.leaf_id, delivery: "not_delivered", recovered: false, error_code: code };
          }
          if (attempt) s.set({ recovery_attempt: null });
          if (recovered) this.noteRecoverSuccess(s.meta.session_id);
          return { session_id: s.meta.session_id, turn_id: turnId, ...statusFields(s.meta), leaf_id: s.meta.leaf_id,
            delivery: "started", ...mediaResult(readJson(s.file(`inbox/${turnId}.json`))?.attachments), ...(recovered ? { recovered: true } : {}) };
        } catch (error) {
          if (attempt) this.recordRecoveryGate(s, attempt, error);
          if (!recovered || retryCapabilityDenied(error)) throw error;
          const code = (error as { code?: string })?.code ?? "START_FAILED";
          this.noteRecoverFailure(s.meta.session_id);
          s.set({ status: "failed", error_code: code, last_turn_outcome: "not_delivered" });
          return { turn_id: null, status: "closed", leaf_id: s.meta.leaf_id, delivery: "not_delivered", recovered: false, error_code: code };
        }
      } catch (error) {
        if (attempt) this.recordRecoveryGate(s, attempt, error);
        throw error;
      } finally { release?.(); }
    });
  }

  abortMember(sessionId: string, reason: string, validate?: () => void) {
    if (typeof reason !== "string" || !reason.trim()) fail("INVALID_ARGUMENT");
    const s = this.get(sessionId);
    const turn = s.meta.active_turn_id;
    return s.run(async () => {
      this.pollNative(s);
      this.pump(s);
      validate?.();
      if (!s.meta.station || s.meta.agent === JAXON) fail("MEMBER_NOT_ACTIVE");
      const live = turn && turn === s.meta.active_turn_id && BUSY.includes(s.meta.status) && !s.meta.last_turn_outcome && !s.meta.turn_outcomes?.[turn] &&
        !this.verifying.has(`${sessionId}:${turn}`) && !s.meta.explicitly_closed;
      if (!live) return { turn_id: turn ?? null, stopping: false };
      if (s.meta.member_abort_stop === turn) return { turn_id: turn, stopping: true };
      s.set({ abort_reason: MEMBER_ABORT, member_abort_stop: turn });
      this.finishExecution(s, turn, "cancelled");
      queueMicrotask(() => void s.run(async () => {
        if (s.meta.member_abort_stop !== turn || s.meta.active_turn_id !== turn || !BUSY.includes(s.meta.status)) return;
        try { await this.requestInterrupt(s, turn, MEMBER_ABORT); }
        catch {
          await this.stopProcess(s, "close_pty").catch(() => {});
          this.pump(s);
          this.finishMemberStop(s);
        }
      }).catch(console.error));
      return { turn_id: turn, stopping: true };
    });
  }

  sessionForAbort(abortId: string) {
    return [...this.sessions.values()].find(session => !session.meta.cue_new_pending && session.archive?.objectsReadable() !== false &&
      abortItems(session.meta).some(item => item.abort_id === abortId))?.meta.session_id as string | undefined;
  }

  async resolveAborts(ids: string[], actor: string, authorize: (sessionId: string) => boolean, commit?: PromiseCommit) {
    if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !id.trim())) fail("INVALID_ARGUMENT");
    if (commit) return this.resolveAuthorizedAborts([...new Set(ids)], actor, authorize, commit);
    const results = await Promise.all([...new Set(ids)].map(async abort_id => {
      const missing = { abort_id, status: "not_found" as const };
      const s = [...this.sessions.values()].find(session => abortItems(session.meta).some(item => item.abort_id === abort_id));
      if (!s) return missing;
      return s.run(async () => {
        if (s.meta.cue_new_pending || !authorize(s.meta.session_id) || s.archive?.objectsReadable() === false) return missing;
        const item = abortItems(s.meta).find(item => item.abort_id === abort_id);
        if (!item) return missing;
        if (item.resolution) return { abort_id, status: "already_resolved" as const };
        const items = abortItems(s.meta).map(existing => existing.abort_id !== abort_id ? existing :
          { ...existing, resolution: { actor, at: new Date().toISOString() } });
        s.set({ abort_items: items, ...(!paused({ abort_items: items }) && !s.meta.explicitly_closed ?
          { abort_resume_queue: Boolean(s.meta.queue?.length), recovery_attempt: null } : {}) });
        return { abort_id, status: "resolved" as const };
      });
    }));
    return { results };
  }

  private async resolveAuthorizedAborts(ids: string[], actor: string, authorize: (sessionId: string) => boolean, commit: PromiseCommit) {
    const targets = new Map(ids.map(id => [id, this.sessionForAbort(id)] as const));
    const sessions = [...new Set(targets.values())].flatMap(sid => {
      const session = sid && this.sessions.get(sid);
      return session ? [session] : [];
    }).sort((a, b) => a.meta.session_id.localeCompare(b.meta.session_id, "en"));
    const apply = async (index: number): Promise<{ results: { abort_id: string; status: string }[] }> => {
      const locked = sessions[index];
      if (locked) return locked.run(() => apply(index + 1));
      const patches = new Map<ManagedSession, AbortItem[]>();
      const at = new Date().toISOString();
      const results = ids.map(abort_id => {
        const sid = targets.get(abort_id);
        const s = sid && this.sessions.get(sid);
        if (!s || s.meta.cue_new_pending || s.archive?.objectsReadable() === false || !authorize(s.meta.session_id))
          return { abort_id, status: "not_found" };
        const items = patches.get(s) ?? abortItems(s.meta);
        const item = items.find(existing => existing.abort_id === abort_id);
        if (!item) return { abort_id, status: "not_found" };
        if (item.resolution) return { abort_id, status: "already_resolved" };
        patches.set(s, items.map(existing => existing !== item ? existing : { ...existing, resolution: { actor, at } }));
        return { abort_id, status: "resolved" };
      });
      let authorizeFirst: PromiseCommit | undefined = commit;
      for (const [s, items] of patches) {
        s.set({ abort_items: items, ...(!paused({ abort_items: items }) && !s.meta.explicitly_closed ? {
          abort_resume_queue: Boolean(s.meta.queue?.length), recovery_attempt: null,
        } : {}) }, authorizeFirst);
        authorizeFirst = undefined;
      }
      return { results };
    };
    return apply(0);
  }

  private finishMemberStop(s: ManagedSession) {
    const turn = s.meta.member_abort_stop;
    if (!turn) return;
    if (turn === s.meta.active_turn_id && BUSY.includes(s.meta.status) && !s.meta.last_turn_outcome) {
      if (s.meta.active_batch) this.settleBatch(s, "stopped", undefined, undefined, false, MEMBER_ABORT);
      else {
        this.recordOutcome(s, turn, "stopped", null, MEMBER_ABORT);
        s.set({ status: s.host || s.nativeRun || s.meta.queue?.length ? "idle" : "closed", last_turn_outcome: "stopped", pending_request: null,
          error_code: null, last_error: null, abort_reason: MEMBER_ABORT, turn_failure: null });
      }
    }
    s.set({ member_abort_stop: null });
  }

  replyToSession(p: any, onAccepted?: () => void, commit?: PromiseCommit) {
    const s = this.get(p.session_id);
    return s.run(async () => {
      await this.refresh(s);
      const req = s.meta.pending_request;
      if (s.meta.status !== "waiting_input" || req?.request_id !== p.request_id) fail("REQUEST_NOT_PENDING");
      const a = p.answer ?? {};
      const given = ["confirm", "select_index", "text"].filter((k) => a[k] !== undefined);
      const want = ANSWER_FOR_KIND[req.kind];
      if (given.length !== 1 || (want && given[0] !== want)) fail("INVALID_ANSWER", `${req.kind} prompt expects ${want ?? "exactly one of confirm, select_index, text"}`);
      const host = s.host;
      if (commit) {
        if (!host || host.closed || req.expires_at <= Date.now() || s.meta.reply_claim?.request_id === req.request_id)
          fail("REQUEST_NOT_PENDING");
        s.set({ reply_claim: { request_id: req.request_id, instance_id: s.meta.instance_id, accepted_at: Date.now() } }, commit);
      }
      onAccepted?.();
      if (a.text !== undefined) await host!.type(a.text);
      else if (a.select_index !== undefined) await host!.keys([...Array(a.select_index).fill("down"), "enter"]);
      else await host!.keys([a.confirm ? "enter" : "escape"]);
      // Accepted only once Pi reports the prompt closed.
      const accepted = await this.waitFor(s, () => s.meta.pending_request?.request_id !== p.request_id, REPLY_TIMEOUT_MS);
      return { accepted, ...statusFields(s.meta) };
    });
  }

  /** Without turn_ids, interrupt the live turn and cancel the whole queue (§16.9.4). */
  interruptSession(p: any, accepted?: () => void, commit?: PromiseCommit) {
    const s = this.get(p.session_id);
    if (!commit && p.turn_ids === undefined) s.cueSteer?.abort();
    return s.run(async () => {
      await this.refresh(s);
      if (p.turn_ids !== undefined) {
        if (!commit && s.archive && s.meta.queue?.length) await s.restore();
        const queue = (s.meta.queue ?? []) as any[];
        const cancelled = new Set<string>();
        const results = (p.turn_ids as string[]).map(turnId => {
          if (queue.some(item => item.turn_id === turnId) && !cancelled.has(turnId)) {
            cancelled.add(turnId);
            if (!commit) this.recordOutcome(s, turnId, "cancelled", null, "interrupt");
            return { turn_id: turnId, result: "cancelled" };
          }
          if (s.meta.active_turn_id === turnId && BUSY.includes(s.meta.status)) return { turn_id: turnId, result: "running" };
          const state = /^turn_\d+$/.test(turnId) ? readJson(s.turnState(turnId)) : null;
          if (Object.hasOwn(s.meta.turn_outcomes ?? {}, turnId) || state?.state === "finished") return { turn_id: turnId, result: "finished" };
          return { turn_id: turnId, result: "not_found" };
        });
        if (cancelled.size) {
          const remaining = queue.filter(item => !cancelled.has(item.turn_id));
          if (commit) this.commitInterrupt(s, cancelled, commit);
          else s.set({ queue: remaining, ...(!remaining.length ? { segment_transition: null } : {}) });
        } else if (commit) commit(() => undefined);
        accepted?.();
        return { interrupted: false, results,
          queue: (s.meta.queue ?? []).map((item: any, index: number) => ({ turn_id: item.turn_id, position: index + 1 })) };
      }
      const turnId = s.meta.active_turn_id;
      if (!turnId || !BUSY.includes(s.meta.status)) {
        if (paused(s.meta) && s.meta.queue?.length) {
          if (commit) this.commitInterrupt(s, new Set(s.meta.queue.map((item: { turn_id: string }) => item.turn_id)), commit, undefined, true);
          else this.cancelQueued(s, "interrupt");
          accepted?.();
        }
        return { interrupted: false, ...statusFields(s.meta) };
      }
      const reason = s.meta.member_abort_stop === turnId ? MEMBER_ABORT : "interrupt";
      if (commit) {
        this.commitInterrupt(s, new Set((s.meta.queue ?? []).map((item: { turn_id: string }) => item.turn_id)), commit, reason);
        s.cueSteer?.abort();
      }
      accepted?.();
      if (!commit) this.cancelQueued(s, "interrupt");
      await this.requestInterrupt(s, turnId, reason);
      if (!await this.waitFor(s, () => !BUSY.includes(s.meta.status) || s.meta.active_turn_id !== turnId, STOP_TIMEOUT_MS)) {
        await this.stopProcess(s, "close_pty");
        if (s.meta.member_abort_stop === turnId) this.finishMemberStop(s);
        else if (s.meta.active_batch) this.settleBatch(s, "stopped");
        else {
          this.recordOutcome(s, turnId, "stopped", null, "interrupt");
          s.set({ status: "idle", last_turn_outcome: "stopped", abort_reason: "interrupt", error_code: null, last_error: null });
        }
      }
      return { interrupted: true, turn_id: turnId, outcome: s.meta.turn_outcomes?.[turnId]?.outcome ?? null,
        ...(s.meta.turn_outcomes?.[turnId]?.outcome === "stopped" ? { stop_reason: stopReason(s.meta.abort_reason) } : {}),
        ...statusFields(s.meta), abort_reason: s.meta.abort_reason ?? null };
    });
  }

  private commitInterrupt(s: ManagedSession, cancelled: ReadonlySet<string>, commit: PromiseCommit,
    abortReason?: "interrupt" | "member_abort", cancelledLast = false) {
    const at = Date.now();
    const outcomes = { ...s.meta.turn_outcomes };
    for (const id of cancelled) outcomes[id] ??= { outcome: "cancelled", error_code: null, abort_reason: "interrupt", at, queued: true, read: false };
    const queue = (s.meta.queue ?? []).filter((item: { turn_id: string }) => !cancelled.has(item.turn_id));
    s.set({ queue, turn_outcomes: outcomes, ...(!queue.length ? { segment_transition: null } : {}),
      ...(abortReason ? { abort_reason: abortReason } : {}), ...(cancelledLast ? { last_turn_outcome: "cancelled" } : {}) }, commit);
    if (!s.archive) for (const id of cancelled) {
      const file = s.turnState(id);
      writeJson(file, { ...readJson(file), state: "finished", outcome: "cancelled", error_code: null, abort_reason: "interrupt", updated_at: at });
    }
  }

  async recordUserSegment(sessionId: string, segment: UserSegment) {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    try {
      await s.run(async () => {
        if (s.userSegments().some(item => item.turn_id === segment.turn_id)) return;
        if (s.archive) await s.restore();
        fs.appendFileSync(s.file("activity.jsonl"), JSON.stringify(segment) + "\n", { mode: platform.privateFileMode });
        s.userSegments().push(segment);
        if (s.meta.station) this.onActivityStateChanged?.(s.meta.station);
      });
    }
    catch (error) { console.error("Writing session activity", sessionId, error); }
  }

  userSegments(sessionId: string): readonly UserSegment[] {
    try { return this.sessions.get(sessionId)?.userSegments() ?? []; }
    catch (error) {
      if (error instanceof OpError && error.code === "SESSION_ARCHIVE_UNAVAILABLE") return [];
      throw error;
    }
  }

  closeSession(sessionId: string, onClosed?: () => void, commit?: PromiseCommit) {
    const s = this.get(sessionId);
    if (!commit) s.cueSteer?.abort();
    return s.run(() => this.closeManagedSession(s, onClosed, commit));
  }

  withReplacementTarget<T>(sessionId: string, replace: (close: (onClosed?: () => void) => Promise<unknown>) => Promise<T>) {
    const s = this.get(sessionId);
    return s.run(() => {
      if (publicStatus(s.meta) === "running" || s.meta.queue?.length)
        fail("SESSION_BUSY", "", { reason: "replace_busy" });
      return replace(onClosed => {
        s.cueSteer?.abort();
        return this.closeManagedSession(s, onClosed);
      });
    });
  }

  private async closeManagedSession(s: ManagedSession, onClosed?: () => void, commit?: PromiseCommit) {
    if (!s.meta.explicitly_closed || (commit && (s.meta.status !== "closed" || s.meta.queue?.length)))
      s.set({ explicitly_closed: true, abort_resume_queue: false, recovery_attempt: null, segment_transition: null }, commit);
    if (commit) s.cueSteer?.abort();
    if (s.meta.status !== "closed" || s.meta.queue?.length) {
      if (s.archive) await s.restore();
      if (s.meta.member_abort_stop) this.finishMemberStop(s);
      this.cancelQueued(s);
      if (["pending", "applying"].includes(s.meta.source?.switch?.state))
        s.meta.source.switch = { ...s.meta.source.switch, state: "rejected", reason: "session_closed", error_code: "SESSION_CLOSED", since: Date.now() };
      this.pump(s);
      await this.stopProcess(s, s.meta.pending_request ? "close_pty" : "graceful");
      this.pump(s); // events written while the process was shutting down
      this.syncDisk(s);
      if (s.meta.turn_origin === "cue" && BUSY.includes(s.meta.status) && !s.meta.last_turn_outcome &&
          s.meta.delivery?.stage !== "sent_to_terminal")
        this.recordOutcome(s, s.meta.active_turn_id, "aborted", null, s.meta.abort_reason ?? null);
      if (s.meta.active_batch) this.settleBatch(s, "failed", "SESSION_CLOSED", failureForReason("runtime_exit", this.currentRetries(s)), false);
      this.finishExecution(s, s.meta.active_turn_id, "cancelled");
      s.set({ status: "closed", pending_request: null });
      store.releaseOrphanCredentials(s.meta.preset_id);
    }
    const result = { closed: true, status: "closed" as const, leaf_id: s.meta.leaf_id, total_usage: sumUsage(this.ownEntries(s)) };
    // Claim a Station revision from this close before notified readers resume.
    onClosed?.();
    return result;
  }

  sessionAgentNames(): string[] {
    return [...new Set<string>(Array.from(this.sessions.values(), session => session.meta.agent))];
  }

  private effectiveStatus(meta: any) {
    return publicStatus(meta);
  }

  private matching({ agent, status, task_id, station }: { agent?: string; status?: string; task_id?: string; station?: string }) {
    const filters: Array<(session: ManagedSession) => boolean> = [];
    if (agent) filters.push(({ meta }) => meta.agent === agent);
    if (status) filters.push(({ meta }) => this.effectiveStatus(meta) === status ||
      ((status === "waiting_input" || status === "failed") && meta.status === status) ||
      (status === "failed" && paused(meta)));
    if (task_id) filters.push(({ meta }) => meta.task_id === task_id);
    if (station !== undefined) filters.push(({ meta }) => meta.station?.station_id === station);
    const checked = new Map<string, boolean>();
    return {
      members: [...this.sessions.values()].filter(session => !session.meta.cue_new_pending &&
        filters.every(match => match(session)) && session.archive?.objectsReadable(checked) !== false),
      filtered: filters.length > 0,
    };
  }

  consoleBoardSession(id: string) {
    const session = this.sessions.get(id);
    return { last_activity_at: session ? this.lastActivityAt(session.meta) : null };
  }

  private lastActivityAt(m: any, startedAt?: number) {
    return Math.max(milliseconds(m.updated_at) || 0, startedAt ?? (milliseconds(m.turn_started_at) || 0),
      m.turn_event_at ?? 0, m.last_activity ?? 0) || null;
  }

  private sessionSummary(s: ManagedSession) {
    const m = s.meta;
    const source = this.sourceViewOf(m);
    const turn_progress = this.turnProgress(s);
    const turn_failure = this.currentTurnFailure(s);
    return { session_id: m.session_id, agent: m.agent, workspace: m.workspace, task_id: m.task_id, ...statusFields(m), aborts: abortProjection(m), closed_at: m.closed_at ?? null,
      ...(m.duplicated_from ? { duplicated_from: m.duplicated_from } : {}), preset_revision: m.preset_revision,
      leaf_id: m.leaf_id, has_pending_request: Boolean(m.pending_request), updated_at: m.updated_at,
      last_activity_at: this.lastActivityAt(m, turn_progress?.started_at),
      ...(source ? { source } : {}),
      queue: (m.queue ?? []).map((item: any, index: number) => ({ turn_id: item.turn_id, position: index + 1 })),
      queued_turns: m.queue?.length ?? 0,
      last_turn_outcome: normalizedOutcome(m.last_turn_outcome ?? null, m.abort_reason),
      ...(normalizedOutcome(m.last_turn_outcome, m.abort_reason) === "stopped" ? { stop_reason: stopReason(m.abort_reason) } : {}), abort_reason: m.abort_reason ?? null,
      error_code: m.error_code ?? null, last_error: turn_failure?.message ?? m.last_error ?? null,
      ...(turn_failure ? { turn_failure } : {}),
      ...(m.station ? { station: { ...stationRef(m.station), ...store.sessionSwitchFields(m.agent) } } : {}),
      ...this.continuitySummary(s),
      turn_progress };
  }

  private subscribe(sessions: ManagedSession[], notify: () => void) {
    for (const s of sessions) s.listeners.add(notify);
    return () => { for (const s of sessions) s.listeners.delete(notify); };
  }

  blockedOutputWindow(sessionId: string, leaf?: string | null) {
    const s = this.get(sessionId);
    const entries = s.entries();
    const running = publicStatus(s.meta) === "running";
    const active = s.meta.active_turn_id as string | null;
    const preview = running ? readJson(s.file("checkpoint-preview.json")) : null;
    const timeline = branch(entries, leaf === undefined ? entries.at(-1)?.id ?? null : leaf);
    // A fork carries its source's bytes, not authorship of the source's messages.
    const ownIds = s.meta.duplicated_from ? new Set(this.ownEntries(s, entries).map(entry => entry.id)) : undefined;
    return { branch: ownIds ? timeline.filter(entry => ownIds.has(entry.id)) : timeline,
      active, running, preview: preview?.instance_id === s.meta.instance_id && preview?.turn_id === active && typeof preview?.text === "string"
        ? preview.text : "" };
  }

  /** A pure collective snapshot: it always returns immediately; waiting lives in readSession. */
  async listSessions(p: any, options: WaitOptions = {}) {
    const counted = options.counted ?? noCount;
    const created = (m: any) => milliseconds(m.created_at) || 0;
    const updated = (m: any) => milliseconds(m.updated_at) || created(m);
    return counted(() => {
      const snapshot_at = Date.now();
      const { members, filtered } = this.matching(p);
      const sessions = members.sort(({ meta: a }, { meta: b }) =>
        updated(b) - updated(a) || created(b) - created(a) || a.session_id.localeCompare(b.session_id, "en")
      ).map(s => this.sessionSummary(s));
      return { result: { snapshot_at, sessions }, filtered };
    });
  }

  private turnProgress(s: ManagedSession, entries?: any[], checkpoint = false) {
    if (!pollBusy(this.effectiveStatus(s.meta)) &&
        !(s.meta.status === "waiting_input" && s.meta.turn_origin === "cue")) return null;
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
    const preview = checkpoint ? readJson(s.file("checkpoint-preview.json")) : null;
    const streaming = preview?.instance_id === s.meta.instance_id && preview?.turn_id === s.meta.active_turn_id && typeof preview?.text === "string";
    const live = checkpoint ? s.checkpoints.progress(s.meta.active_turn_id, streaming) : undefined;
    return { started_at, elapsed_ms: Math.max(0, now - started_at), assistant_messages, tool_calls, last_tool,
      ...(live ? { ...live, turn_id: s.meta.active_turn_id, tool_calls_count: Math.max(tool_calls, live.tool_calls_count),
        last_tool: live.recent_actions.at(-1)?.tool ?? last_tool,
        current_text_preview: streaming ? Array.from(preview.text as string).slice(-160).join("") : "" } : {}),
      ...(s.meta.turn_retry?.retry ? { retry: { ...s.meta.turn_retry.retry } } : {}),
      last_activity_ago_ms: Math.max(0, now - activity), last_output_age_ms: Math.max(0, now - activity),
      queued_turns: s.meta.queue?.length ?? 0,
      ...(['cue', 'context_update'].includes(s.meta.turn_origin) && !s.meta.last_turn_outcome
        ? { origin: s.meta.turn_origin as 'cue' | 'context_update' } : {}) };
  }

  cueTurnLeaf(sessionId: string, turnId: string) {
    const entries = this.get(sessionId).entries();
    const intent = entries.find(entry => entry.customType === "mcp_turn_intent" && entry.data?.turn_id === turnId && entry.data.origin === "cue");
    if (!intent) return null;
    const user = entries.find(entry => entry.parentId === intent.id && entry.message?.role === "user");
    if (!user) return null;
    // Show the cue turn through its latest descendant, without crossing into the next turn.
    const turn = new Set([user.id]);
    let end = user.id;
    for (const entry of entries) {
      if (!turn.has(entry.parentId) || entry.customType === "mcp_turn_intent") continue;
      if (entry.message?.role === "user") continue;
      turn.add(entry.id);
      end = entry.id;
    }
    return end;
  }

  private consoleTurnIntents(entries: any[]) {
    return new Map(entries.filter(entry => entry.customType === "mcp_turn_intent").map(entry =>
      [entry.id, { turn_id: entry.data?.turn_id, ...(['cue', 'context_update'].includes(entry.data?.origin) ? { origin: entry.data.origin } : {}) }]));
  }

  consoleThinking(id: string) {
    const session = this.get(id);
    return this.thinkingStream(session);
  }

  private thinkingCache = new WeakMap<ManagedSession, { inode: number; mtime: number; state: ThinkingSnapshot }>();
  private thinkingStream(s: ManagedSession): ThinkingSnapshot | null {
    if (!BUSY.includes(s.meta.status) || s.meta.last_turn_outcome) return null;
    try {
      const file = s.file("thinking-stream.json");
      const { ino, mtimeMs } = fs.statSync(file);
      let cached = this.thinkingCache.get(s);
      if (!cached || cached.inode !== ino || cached.mtime !== mtimeMs) {
        cached = { inode: ino, mtime: mtimeMs, state: JSON.parse(fs.readFileSync(file, "utf8")) };
        this.thinkingCache.set(s, cached);
      }
      const state = cached.state;
      if (state.turn_id !== s.meta.active_turn_id || (s.meta.instance_id && state.instance_id !== s.meta.instance_id)) return null;
      return state;
    } catch { return null; }
  }

  private consoleThinkingHistory(s: ManagedSession, branchEntries: any[]) {
    const indices = new Map<string, Map<string, ThinkingFinal>>();
    const indexFor = (turn: string) => {
      const previous = indices.get(turn);
      if (previous) return previous;
      const map = new Map<string, ThinkingFinal>();
      indices.set(turn, map);
      if (!/^turn_\d+$/.test(turn)) return map;
      let lines: string[];
      try { lines = fs.readFileSync(s.file(`thinking-index/${turn}.jsonl`), "utf8").split("\n"); }
      catch { return map; }
      for (const line of lines) if (line) {
        try {
          for (const block of JSON.parse(line) as ThinkingFinal[]) {
            if (block.watermark.turn_id === turn) map.set(block.watermark.thinking_block_id, block);
          }
        } catch { /* An unfinished metadata record cannot change authoritative history. */ }
      }
      return map;
    };
    const turns = new Map<string, string>();
    let turn: string | undefined;
    for (const e of branchEntries) {
      if (e.customType === "mcp_turn_intent") turn = e.data?.turn_id;
      if (e.message?.role === "assistant" && turn) turns.set(e.id, turn);
    }
    return (entry: ReturnType<SessionSupervisor["toHistory"]>, raw: any) => {
      if (raw.message?.role !== "assistant" || !("content" in entry) || !Array.isArray(entry.content)) return entry;
      const turn_id = turns.get(raw.id) ?? raw.id;
      const content = entry.content.map((part: any, index: number) => {
        if (part.type !== "thinking") return part;
        const thinking_block_id = thinkingBlockId(raw.parentId ?? null, index);
        const indexed = indexFor(turn_id).get(thinking_block_id);
        if (indexed) {
          const { bytes, ...meta } = indexed;
          if (part.redacted === true || meta.redacted || meta.omitted) return { type: "thinking", ...meta, ...(part.redacted === true ? { redacted: true } : {}) };
          return { ...part, ...meta, text: thinkingPrefix(part.text, bytes) };
        }
        return { ...part, finalized: true, watermark: { turn_id, thinking_block_id, through_position: 0 } };
      });
      return { ...entry, content };
    };
  }

  consoleHistoryBefore(sessionId: string, before: string, atLeaf?: string) {
    const s = this.get(sessionId);
    const entries = s.entries();
    const br = branch(entries, atLeaf ?? entries.at(-1)?.id ?? null);
    const history = historyEntries(br);
    const decorate = this.consoleThinkingHistory(s, br);
    const end = history.findIndex((e) => e.id === before);
    if (end < 0) return { history: [], history_before: null, history_reset: true };
    const start = Math.max(0, end - CONSOLE_HISTORY_SIZE);
    const intents = this.consoleTurnIntents(entries);
    const questionRef = this.questionMessageRefs(s, entries);
    const page = history.slice(start, end).map((e) => ({
      ...decorate(this.toHistory(s, e, false, [], "include"), e), ...(e.message?.role === "user" ? intents.get(e.parentId) : undefined),
      ...questionRef(e),
    }));
    limitThinking(page);
    return {
      history: page,
      history_before: start > 0 ? history[start].id : null,
      history_reset: false,
    };
  }

  consoleQueueSignature(sessionId: string) {
    return JSON.stringify(this.sessions.get(sessionId)?.meta.queue?.map((item: any) => item.turn_id) ?? []);
  }

  private consoleQueue(s: ManagedSession) {
    return (s.meta.queue ?? []).filter((item: any) => item.mode !== "steer").map((item: any, index: number) => {
      let text = typeof item.public_queue_text === "string" ? item.public_queue_text : "";
      if (item.public_queue_text === undefined && typeof item.params?.prompt === "string" && /^turn_\d+$/.test(item.turn_id)) {
        const envelope = readJson(s.file(`inbox/${item.turn_id}.json`));
        if (envelope) text = this.publicQueueText(envelope.content, item.params, item.master);
      }
      let end = 0, count = 0;
      for (const point of text) {
        if (count === 500) break;
        end += point.length;
        count++;
      }
      const truncated = end < text.length;
      return { turn_id: item.turn_id, position: index + 1, sender: item.master === false ? "human" : "master",
        preview: text.slice(0, end), truncated,
        ...(truncated ? { full_text: text } : {}) };
    });
  }

  readSession(p: any, options: WaitOptions = {}, consoleHistory = false) {
    return withArchiveReads(() => this.readWithHistory(p, options, consoleHistory));
  }

  private async readWithHistory(p: any, options: WaitOptions, consoleHistory: boolean) {
    const counted = options.counted ?? noCount;
    const start = performance.now();
    const s = this.get(p.session_id);
    const view = () => {
      const entries = s.entries();
      const leaf = entries.at(-1)?.id ?? null;
      const viewLeaf = p.at_leaf ?? leaf;
      return { entries, leaf, viewLeaf, br: branch(entries, viewLeaf) };
    };
    const invalidCursor = () => fail("INVALID_ARGUMENT");
    const backward = p.before !== undefined;
    if (backward && p.after !== undefined) invalidCursor();
    const decodeCursor = (encoded: string) => {
      const bytes = Buffer.from(encoded, "base64url");
      if (!consoleHistory && bytes.toString("base64url") !== encoded) return invalidCursor();
      try { return JSON.parse(bytes.toString()); }
      catch { return invalidCursor(); }
    };
    let cur: any = null;
    if (consoleHistory ? p.after : p.after !== undefined) {
      cur = decodeCursor(p.after);
      if (!cur || !(cur.last_entry_id === null || typeof cur.last_entry_id === "string") || !Number.isSafeInteger(cur.last_event_seq))
        invalidCursor();
      if (!consoleHistory && (cur.checkpoint_session !== p.session_id || cur.view_leaf_id !== cur.last_entry_id || cur.last_event_seq < 0))
        invalidCursor();
    }
    const earlier = backward ? decodeCursor(p.before) : null;
    if (backward && (!earlier || earlier.kind !== "history_before" || earlier.session_id !== p.session_id ||
        !(earlier.entry_id === null || typeof earlier.entry_id === "string"))) invalidCursor();
    const readView = () => {
      const v = view();
      if (!consoleHistory && p.at_leaf !== undefined && v.br.at(-1)?.id !== p.at_leaf) invalidCursor();
      if (!consoleHistory && cur?.last_entry_id != null && !v.br.some(e => e.id === cur.last_entry_id)) invalidCursor();
      return v;
    };
    const mode: WaitMode = p.wait_until ?? "checkpoint";
    const wait_ms = backward ? 0 : p.wait_ms ?? 0;
    const effective_wait_ms = Math.min(wait_ms, MAX_WAIT_MS);
    const wait_clamped = wait_ms > effective_wait_ms;
    const feed = options.checkpointFeed;
    const watch = Boolean(s.meta.station && p.watch_station !== false);
    const currentCursor = cur?.checkpoint_epoch === this.checkpointEpoch && cur?.checkpoint_session === p.session_id;
    const sequence = (value: unknown, head: number) =>
      Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= head ? value as number : head;
    const localHead = s.checkpoints.cursor();
    const stationHead = feed?.cursor() ?? 0;
    const localBase = sequence(currentCursor ? cur.checkpoint_seq : undefined, localHead);
    const stationBase = sequence(currentCursor ? cur.station_seq : undefined, stationHead);
    const digestBase = sequence(currentCursor ? cur.station_digest_seq ?? cur.station_seq : undefined, stationHead);
    const stationTrigger = () => {
      for (const event of feed?.since(stationBase) ?? []) {
        const wake = stationWake(event, p.session_id, watch, mode);
        if (wake) return wake;
      }
    };
    const initialView = !backward && (!cur || !consoleHistory) ? counted(readView) : undefined;
    const initialLeaf = cur ? cur.last_entry_id : initialView?.br.at(-1)?.id ?? null;
    const initialEvent = cur?.last_event_seq ?? s.meta.event_seq ?? 0;
    const check = (inspectJournal = false): Wake | undefined => {
      const observed = s.checkpoints.after(localBase, mode);
      // Include target-local board, cue and external signals even with watch_station=false.
      const station = stationTrigger();
      if (station?.reason === "external_intervention") return station;
      if (observed) return observed;
      if (station) return station;
      if (inspectJournal && watch && options.hasPendingStationEvents?.())
        return { reason: "station_event", detail: { trigger: "station_event", summary: "station_event" } };
      const status = this.effectiveStatus(s.meta);
      if (paused(s.meta)) return { reason: "failed" };
      if (s.meta.status === "waiting_input") return { reason: "waiting_input" };
      const unread = (s.meta.event_seq ?? 0) > initialEvent ||
        (p.at_leaf === undefined && s.meta.leaf_id !== initialLeaf && view().br.at(-1)?.id !== initialLeaf);
      if (mode === "change" && unread) return { reason: "change" };
      if (!s.meta.queue?.length && !unread && status !== "running")
        return { reason: s.meta.status === "failed" || s.meta.last_turn_outcome === "failed" ? "failed" : status };
    };
    options.signal?.throwIfAborted();
    let wake = backward ? undefined : counted(() => check(effective_wait_ms > 0));
    let waited_ms = 0;
    if (!wake && effective_wait_ms > 0) {
      wake = await waitForChange(effective_wait_ms, notify => {
        const off = this.subscribe([s], notify);
        const offFeed = feed?.subscribe(notify);
        return () => { off(); offFeed?.(); };
      }, () => counted(check), () => counted(() => ({ status: this.effectiveStatus(s.meta), turn_progress: this.turnProgress(s, undefined, true) })), options);
      waited_ms = Math.round(performance.now() - start);
    }
    const return_reason = wake?.reason ?? "timeout";
    return counted(() => {
      const visibleStationHead = feed?.cursor() ?? 0;
      const pendingStation = stationTrigger()?.stationSeq;
      const deliveredStation = wake?.stationSeq ?? (pendingStation === undefined ? visibleStationHead : pendingStation - 1);
      const digest = s.meta.station && feed ? stationDigest(feed.since(digestBase).filter(event => watch || event.sessionId === p.session_id)) : undefined;
      const v = readView();
      const idx = cur ? v.br.findIndex((e) => e.id === cur.last_entry_id) : -1;
      const historyReset = Boolean(cur?.last_entry_id) && idx < 0;
      let end = v.br.length;
      if (backward) {
        if (earlier.view_leaf_id !== v.viewLeaf) invalidCursor();
        if (earlier.entry_id !== null) {
          end = v.br.findIndex(e => e.id === earlier.entry_id);
          if (end < 0) invalidCursor();
        }
      }
      const rawStart = idx >= 0 ? idx + 1 : !cur && !consoleHistory && !backward && p.limit === undefined ? Math.max(0, end - 20) : 0;
      const entries = historyEntries(v.br.slice(rawStart, end));
      const bounded = consoleHistory && (!cur || historyReset);
      const pageLimit = bounded ? CONSOLE_HISTORY_SIZE : !consoleHistory && !cur && (backward || p.limit !== undefined)
        ? Math.min(p.limit ?? DEFAULT_HISTORY_PAGE_LIMIT, MAX_HISTORY_PAGE_LIMIT) : undefined;
      const window = pageLimit === undefined ? entries : entries.slice(-pageLimit);
      const has_more_earlier = !consoleHistory && (entries.length > window.length || v.br.slice(0, rawStart).some(isHistoryEntry));
      const earliest_cursor = has_more_earlier ? Buffer.from(JSON.stringify({ kind: "history_before", session_id: p.session_id,
        view_leaf_id: v.viewLeaf, entry_id: window[0]?.id ?? v.br[rawStart]?.id ?? null })).toString("base64url") : undefined;
      const images: any[] = [];
      const thinking = p.include_thinking === true ? "include" : "omit";
      const controlIntents = this.consoleTurnIntents(v.entries);
      const consoleIntents = consoleHistory ? this.consoleTurnIntents(v.entries) : undefined;
      const batchPublicByParent = new Map(v.entries.filter(e => e.data?.merged_batch).map(e => [e.id, e.data.dispatchProjectionParts]));
      const mediaByParent = new Map(v.entries.filter(e => e.customType === "mcp_turn_intent" && e.data?.attachments?.length)
        .map(e => [e.id, (e.data.attachments as AttachmentRecord[]).map(attachmentProjection)]));
      // Media the human attached stays addressable by the message that carries it, so the master can hand the
      // original object to a member instead of describing it by path.
      const humanByParent = new Map(v.entries.filter(e => e.customType === "mcp_turn_intent" && e.data?.attachments?.length)
        .map(e => [e.id, e.data.attachments as AttachmentRecord[]]));
      const humanMediaOf = (parentId: string) => (humanByParent.get(parentId) ?? []).flatMap(record =>
        record.human_message_id === undefined || record.human_ordinal === undefined ? [] :
          [{ human_message_id: `${s.meta.session_id}:${record.human_message_id}`, attachment_id: record.attachment_id,
             sha256: record.sha256, media_type: record.media_type, ordinal: record.human_ordinal }]);
      const decorate = consoleHistory ? this.consoleThinkingHistory(s, v.br) : undefined;
      const questionRef = this.questionMessageRefs(s, v.entries);
      const history = window.filter(e => e.customType !== BATCH_TRIGGER).map(e => {
        let entry: any = { ...this.toHistory(s, e, p.include_inline_images === true, images, thinking), ...questionRef(e) };
        if (decorate) entry = decorate(entry, e);
        if (e.message?.role !== "user") return entry;
        const projection = batchPublicByParent.get(e.parentId) as Content | undefined;
        if (Array.isArray(projection) && "content" in entry) entry = { ...entry, content: projection.map(part =>
          part.type === "text" ? { ...part, text: publicDispatchText(part.text) } : part) };
        const media = mediaByParent.get(e.parentId);
        if (media?.length && "content" in entry) {
          entry = { ...entry, content: [...(Array.isArray(entry.content) ? entry.content : [{ type: "text", text: entry.content }]), ...media] };
          if (p.include_inline_images === true && options.attachmentPrincipal) {
            for (const item of media) {
              try {
                const record = this.resolveMedia(item.attachment_id, fs.realpathSync(s.meta.workspace), options.attachmentPrincipal);
                if (record && record.bytes <= 2 * MB && record.media_type.startsWith("image/"))
                  images.push({ type: "image", data: readMedia(DATA_ROOT, record).toString("base64"), mimeType: record.media_type });
              } catch { /* The metadata remains readable even if the preview cannot be produced. */ }
            }
          }
        }
        if (!consoleHistory) {
          const human = humanMediaOf(e.parentId);
          if (human.length) entry = { ...entry, human_media: human };
        }
        if (consoleIntents?.has(e.parentId)) return { ...entry, ...consoleIntents.get(e.parentId) };
        const origin = controlIntents.get(e.parentId)?.origin;
        return origin ? { ...entry, origin } : entry;
      });
      if (thinking === "include") limitThinking(history);
      const owned = this.ownEntries(s, v.entries);
      const intent = v.entries.findIndex((e) => e.customType === "mcp_turn_intent" && e.data?.turn_id === s.meta.active_turn_id);
      const task = s.meta.task_id ? [...this.sessions.values()].filter(o => o.meta.task_id === s.meta.task_id).flatMap(o => {
        if (o === s) return owned;
        try { return this.ownEntries(o); }
        catch (error) {
          if (error instanceof OpError && error.code === "SESSION_ARCHIVE_UNAVAILABLE") return [];
          throw error;
        }
      }) : owned;
      const cueUsage = cueOriginEntries(owned);
      const turn_progress = this.turnProgress(s, v.entries, !consoleHistory);
      const turn_failure = this.currentTurnFailure(s);
      const result = {
        ...statusFields(s.meta), aborts: abortProjection(s.meta), closed_at: s.meta.closed_at ?? null, turn_id: s.meta.active_turn_id, turn_delivery: s.meta.delivery?.stage ?? null,
        ...this.continuityRead(s),
        ...(this.sourceViewOf(s.meta) ? { source: this.sourceViewOf(s.meta) } : {}),
        last_turn_outcome: normalizedOutcome(s.meta.last_turn_outcome ?? null, s.meta.abort_reason), abort_reason: s.meta.abort_reason ?? null,
        ...(normalizedOutcome(s.meta.last_turn_outcome, s.meta.abort_reason) === "stopped" ? { stop_reason: stopReason(s.meta.abort_reason) } : {}),
        turn_events: this.visibleTurnEvents(s, !consoleHistory),
        last_error: turn_failure?.message ?? s.meta.last_error ?? null, error_code: s.meta.error_code ?? null,
        ...(turn_failure ? { turn_failure } : {}),
        queue: consoleHistory ? this.consoleQueue(s) : (s.meta.queue ?? []).map((item: any, index: number) => ({ turn_id: item.turn_id, position: index + 1 })),
        queued_turns: s.meta.queue?.length ?? 0, turn_outcomes: this.visibleTurnOutcomes(s),
        unknown_turn: s.meta.unknown_turn ?? null, leaf_id: v.leaf, view_leaf_id: v.viewLeaf, pending_request: s.meta.pending_request ?? null,
        ...(s.meta.duplicated_from ? { duplicated_from: s.meta.duplicated_from } : {}), preset_revision: s.meta.preset_revision,
        history, ...(consoleHistory ? { history_before: bounded && entries.length > window.length ? window[0].id : null } : {}),
        ...(!consoleHistory ? { has_more_earlier, ...(earliest_cursor ? { earliest_cursor } : {}) } : {}),
        history_reset: historyReset,
        return_reason, waited_ms, effective_wait_ms, wait_clamped, turn_progress,
        last_activity_at: this.lastActivityAt(s.meta, turn_progress?.started_at),
        ...(wake?.detail ? { wake_detail: wake.detail } : {}), ...(digest ? { station_digest: digest } : {}),
        usage: { current_turn: sumUsage(intent >= 0 ? v.entries.slice(intent) : []), session_total: sumUsage(owned), task_total: sumUsage(task),
          ...(cueUsage.length ? { by_origin: { cue: { origin: "cue", ...sumUsage(cueUsage) } } } : {}) },
        // Do not delay an event-driven result with a round-trip to the PTY.
        screen: ["waiting_input", "failed"].includes(s.meta.status) && !turn_failure ? s.lastScreen : undefined,
        cursor: Buffer.from(JSON.stringify({ view_leaf_id: v.viewLeaf, last_entry_id: v.br.at(-1)?.id ?? null, last_event_seq: s.meta.event_seq ?? 0,
          checkpoint_epoch: this.checkpointEpoch, checkpoint_session: p.session_id,
          checkpoint_seq: wake?.localSeq ?? (wake?.reason === "station_event" ? localBase : s.checkpoints.cursor()),
          station_seq: deliveredStation, station_digest_seq: visibleStationHead })).toString("base64url"),
      };
      return { result, images };
    });
  }

  jaxonIdentity(credentials: { session_id?: string; instance_id?: string; jaxon_token?: string }) {
    const session = typeof credentials.session_id === "string" ? this.sessions.get(credentials.session_id) : undefined;
    const identity = session?.jaxonControl;
    if (!session || session.meta.agent !== JAXON || session.meta.explicitly_closed || !identity ||
        identity.instanceId !== credentials.instance_id || identity.instanceId !== session.meta.instance_id ||
        !["starting", "running", "waiting_input"].includes(session.meta.status) ||
        typeof credentials.jaxon_token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(credentials.jaxon_token) ||
        !timingSafeEqual(tokenHash(credentials.jaxon_token), identity.tokenDigest)) return fail("JAXON_OP_FORBIDDEN");
    const turnId = session.meta.active_turn_id;
    const callers = session.jaxonCallers?.get(turnId);
    const current = () => session.jaxonControl === identity && session.meta.instance_id === identity.instanceId &&
      !session.meta.explicitly_closed && ["running", "waiting_input"].includes(session.meta.status) &&
      session.meta.active_turn_id === turnId && session.jaxonCallers?.get(turnId) === callers &&
      !session.meta.last_turn_outcome && !session.meta.abort_reason && Boolean(callers?.length && callers.every(c => c.active()));
    return { connection: identity.instanceId, principal: session.meta.session_id as string, callers: callers ?? [], current };
  }

  memberIdentity(credentials: MemberCredentials) {
    const s = typeof credentials.session_id === "string" ? this.sessions.get(credentials.session_id) : undefined;
    const m = s?.meta;
    if (!m?.station || !/^[a-f0-9]{64}$/.test(m.station.member_token_sha256) || typeof credentials.member_token !== "string" ||
        typeof credentials.instance_id !== "string" || credentials.instance_id !== m.instance_id ||
        !["starting", "running", "waiting_input"].includes(m.status) ||
        !timingSafeEqual(tokenHash(credentials.member_token), Buffer.from(m.station.member_token_sha256, "hex")))
      return fail("MEMBER_NOT_ACTIVE", "Member identity is invalid or not active", { session_id: credentials.session_id });
    return { station: stationRef(m.station), session_id: m.session_id as string, agent: m.agent as string };
  }

  /** Background: consume events without waiting for callers, then put long-idle sessions to sleep. */
  private tick() {
    const now = Date.now();
    if (!this.packing) {
      const candidate = [...this.sessions.values()].find(s => this.canArchive(s) && s.archiveRetryAt <= now);
      if (candidate) {
        this.packing = true;
        void candidate.run(() => this.archiveClosed(candidate))
          .catch(error => {
            candidate.archiveRetryAt = Date.now() + 60_000;
            console.error("Archiving closed session", candidate.meta.session_id, error);
          }).finally(() => { this.packing = false; });
      }
    }
    for (const s of this.sessions.values()) {
      if (s.meta.source?.switch?.state === "pending") this.scheduleSourceSwitch(s);
    }
    for (const s of this.sessions.values()) {
      if ((!s.host && !s.nativeRun && !this.idleExpired(s)) || s.ticking) continue;
      const done = this.admission.tryEnter(`session_tick:${s.meta.session_id}`);
      if (!done) return;
      s.ticking = true;
      s.run(async () => {
        await this.refresh(s, !s.watcher);
        if (this.idleExpired(s) && !s.cueWaking && !s.compactionScheduled &&
            !this.admission.waiting.some(lease => lease.startsWith("op:") && !lease.startsWith("op:read:"))) {
          await this.stopProcess(s);
          s.set({ status: "closed" });
        }
      }).catch(() => {}).finally(() => { s.ticking = false; done(); });
    }
  }

  private canArchive(s: ManagedSession) {
    return !s.archive && publicStatus(s.meta) === "closed" && !s.host && !s.nativeRun &&
      !s.meta.pids?.length && !s.meta.cue_new_pending && !s.cueWaking;
  }

  private async archiveClosed(s: ManagedSession) {
    if (!this.canArchive(s)) return;
    const id = s.meta.session_id;
    const archive = `${s.dir}.zst`;
    const temporary = archiveTemporary(archive, "tmp");
    const retired = archiveTemporary(s.dir, "retired");
    const meta = s.file("meta.json");
    const baseline = fs.readFileSync(meta);
    try {
      // If a previous shutdown left an archive beside an authoritative directory,
      // replace it only if it belongs to this session and is readable.
      if (fs.existsSync(archive)) new SessionArchive(archive, id);
      await writeArchive(s.dir, temporary, id, continuityStats(s.file("session.jsonl")));
      await new SessionArchive(temporary, id).verify();
      if (!this.canArchive(s) || !fs.readFileSync(meta).equals(baseline)) return;
      fs.renameSync(temporary, archive);
      syncDirectory(sessionsDirectory());
      const packed = new SessionArchive(archive, id);
      // Rename the whole directory before collecting it. A crash cannot leave a
      // partly removed directory at the authoritative session path.
      fs.renameSync(s.dir, retired);
      s.archive = packed;
      syncDirectory(sessionsDirectory());
      fs.rmSync(retired, { recursive: true, force: true });
      this.collectInterruptedArchives(id);
    } finally { fs.rmSync(temporary, { force: true }); }
  }

  // ---------- internals ----------
  statusOf(id: string) { const session = this.sessions.get(id); return session ? publicStatus(session.meta) : "closed"; }

  hasHistory(id: string) {
    const s = this.sessions.get(id);
    return Boolean(s?.hasFile("session.jsonl") && s.archive?.objectsReadable() !== false);
  }

  storedFile(id: string, name: string) { return this.get(id).file(name); }

  archivedImage(id: string, name: string) {
    const s = this.get(id);
    if (!s.archive) return undefined;
    const match = /^([A-Za-z0-9-]+)_(\d+)(\.[a-z]+)$/.exec(name);
    if (!match) return undefined;
    const image = s.entries().find(entry => entry.id === match[1])?.message?.content?.[Number(match[2])];
    if (typeof image?.data !== "string" || image.type !== "image" || EXT[image.mimeType] !== match[3]) return undefined;
    return Buffer.from(image.data, "base64");
  }

  topicInputInFlight(id: string) {
    const s = this.get(id);
    const ids: string[] = (s.meta.queue ?? []).map((item: any) => item.turn_id);
    if (BUSY.includes(s.meta.status) && s.meta.active_turn_id) ids.push(s.meta.active_turn_id);
    return ids.flatMap(turnId => {
      const state = readJson(s.turnState(turnId));
      return state?.topic_input && ["queued", "staged", "dispatched"].includes(state.state)
        ? [{ id: turnId, ...state.topic_input }] : [];
    }).sort((a, b) => b.at - a.at || b.id.localeCompare(a.id, "en", { numeric: true })).at(0);
  }

  private topicUserInput(content: Content, dispatch_meta?: DispatchMeta) {
    const value = typeof content === "string" ? content : content.filter(p => p.type === "text").map(p => p.text).join("\n");
    const text = topicDispatchText(value, dispatch_meta).replace(/<attachment\b[^>]*>[\s\S]*?(?:<\/attachment>|$)/gi, " ")
      .replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/gu, " ").trim();
    return { at: Date.now(), text: [...text.slice(0, 1200)].slice(0, 600).join(""), dispatch_meta };
  }

  private get(id: string, includeCueNewPending = false) {
    const session = this.sessions.get(id) ?? fail("SESSION_NOT_FOUND", id);
    if (session.meta.cue_new_pending && !includeCueNewPending) fail("SESSION_NOT_FOUND", id);
    if (session.archive?.objectsReadable() === false) fail("SESSION_ARCHIVE_UNAVAILABLE", id);
    return session;
  }

  private async createSession(agent: string, workspace: string, taskId: string | null, rec: Rec,
    membership?: MemberStart, cueNewPending = false, idle = false, media: AttachmentRecord[] = [], staged?: StagedInput) {
    const id = membership?.session_id ?? allocateSessionId();
    const final = path.join(sessionsDirectory(), id);
    const dir = staged ? path.join(sessionsDirectory(), `.tmp-start-${id}`) : final;
    for (const d of ["inbox", "home", "artifacts"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
    const { presetId, rev, source } = await (async () => {
      try {
        const snapshot = await store.snapshotRevision(agent, path.join(dir, "preset-snapshot"));
        membership?.validate();
        const snapshotDir = path.join(dir, "preset-snapshot");
        const source = readSourceLayer(snapshotDir, snapshot.rev);
        sealSnapshotConfigs(snapshotDir);
        if (media.length) await assertMediaSupported(source, snapshotDir, media);
        if (idle) {
          const file = path.join(dir, "session.jsonl");
          const header = SessionManager.open(file, dir, workspace).getHeader();
          fs.writeFileSync(file, JSON.stringify(header) + "\n", { flush: true });
        }
        if (membership)
          this.bindEmbeddedPrompt(dir, agent, id, this.readLocalPrompt?.(membership.ref, agent), false,
            isPiSessionSource(source) ? "pi" : "native", !isPiSessionSource(source) && sessionSourceKind(source) === "antigravity");
        return { ...snapshot, source };
      } catch (e) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw e;
      }
    })();
    const meta = {
      session_id: id, agent, workspace, task_id: taskId, preset_id: presetId, preset_revision: rev,
      source: { ...source, confirmed: true },
      status: idle ? "idle" : "closed", instance_id: null, active_turn_id: null, last_turn_outcome: null, leaf_id: null,
      event_offset: 0, event_seq: 0, delivery: null, pending_request: null, pids: [], turn_seq: 0, created_at: Date.now(),
      queue: [], turn_outcomes: {}, abort_reason: null,
      ...(cueNewPending ? { cue_new_pending: true } : {}),
      ...(membership ? { station: { ...membership.ref } } : {}),
    };
    if (staged) {
      const published = { value: false };
      try {
        const s = this.publishStagedSession(dir, final, meta, staged, published, membership?.validate);
        rec({ session_id: id, ...(s.meta.active_turn_id ? { turn_id: s.meta.active_turn_id } : {}) });
        if (s.meta.station && staged.master && s.meta.active_turn_id)
          this.onActivityStart?.(s.meta.station, s.meta.agent, id, s.meta.active_turn_id, "session_start");
        return s;
      } catch (error) {
        if (!published.value) {
          fs.rmSync(dir, { recursive: true, force: true });
        }
        throw error;
      }
    }
    const s = new ManagedSession(dir, meta, this.onSave);
    s.save();
    this.sessions.set(id, s);
    rec({ session_id: id });
    return s;
  }

  private publishStagedSession(temp: string, final: string, meta: any, staged: StagedInput, published: { value: boolean }, validate?: () => void) {
    const draft = new ManagedSession(temp, meta, () => {});
    if (staged.content !== undefined) {
      this.gateSnapshot(draft, staged.operation, staged.params);
      const seq = draft.meta.turn_seq + 1;
      const turnId = `turn_${seq}`;
      const dispatchMeta = this.writeBusinessEnvelope(draft, turnId, staged.content, staged.params, staged.master, true);
      writeJson(draft.turnState(turnId), { state: "staged", topic_input: this.topicUserInput(staged.content, dispatchMeta), updated_at: Date.now() }, true);
      this.commitBatch(draft, [], { instructionId: turnId, input: this.batchInput(draft, turnId), immediate: { seq, dispatchMeta } });
    }
    writeJson(draft.file("meta.json"), diskMeta(draft.meta), true);
    validate?.();
    syncDirectory(path.join(temp, "inbox"));
    syncDirectory(temp);
    staged.commit(() => fs.renameSync(temp, final));
    published.value = true;
    syncDirectory(path.dirname(final));
    const session = new ManagedSession(final, draft.meta, this.onSave);
    this.sessions.set(session.meta.session_id, session);
    if (session.meta.active_batch) this.scheduleBatch(session);
    return session;
  }

  private enqueueTurn(s: ManagedSession, params: any, content: Content, options: { master?: boolean; commit?: PromiseCommit; staged?: boolean } = {}) {
    const native = this.nativeSelection(s);
    if (native) this.connections.native.assertEnabled(native.connection, native.kind);
    else this.requirePiSession(s);
    const queue = s.meta.queue ?? [];
    if (queue.length >= MAX_QUEUED_TURNS) fail("SESSION_BUSY", "The session queue is full", { queue_length: queue.length, limit: MAX_QUEUED_TURNS });
    let seq = s.meta.turn_seq + 1;
    if (options.commit || options.staged) while (fs.existsSync(s.file(`inbox/turn_${seq}.json`)) || fs.existsSync(s.turnState(`turn_${seq}`))) seq++;
    const turnId = `turn_${seq}`;
    const master = options.master !== false;
    const follows = Boolean(params?.follows);
    const { attachments: _input, user_mandates: _mandates, ...deliveryParams } = publicMedia(params);
    const item = { turn_id: turnId, params: deliveryParams, master, follows, mode: "queued",
      public_queue_text: this.publicQueueText(content, params, master) };
    const envelope = s.file(`inbox/${turnId}.json`);
    const state = s.turnState(turnId);
    let published = false;
    let attachments: AttachmentRecord[] | undefined;
    try {
      const dispatchMeta = this.writeBusinessEnvelope(s, turnId, content, params, options.master, Boolean(options.commit || options.staged));
      attachments = readJson(envelope)?.attachments;
      writeJson(state, { state: "queued", queued: true, topic_input: this.topicUserInput(content, dispatchMeta), updated_at: Date.now() }, Boolean(options.commit || options.staged));
      if (options.commit) syncDirectory(path.dirname(envelope));
      s.set({ turn_seq: seq, queue: [...queue, item], pending_media: undefined, pending_text: undefined }, options.commit && (effect => {
        const result = options.commit!(effect);
        published = true;
        return result;
      }));
    } catch (error) {
      if (options.commit && !published) {
        for (const file of [envelope, state, `${envelope}.tmp`, `${state}.tmp`]) fs.rmSync(file, { force: true });
      }
      throw error;
    }
    if (!options.staged && options.master && s.meta.station) this.onActivityDispatch?.(s.meta.station, s.meta.agent, s.meta.session_id, turnId, "queued");
    if (!options.staged && master) this.noteDispatch(s, { queued: true, follows });
    return { turn_id: turnId, position: queue.length + 1, ...mediaResult(attachments) };
  }

  private currentRetries(s: ManagedSession): number | null {
    const retries = s.meta.turn_retry?.retries;
    return Number.isInteger(retries) && retries >= 0 ? retries : null;
  }

  private currentTurnFailure(s: ManagedSession): TurnFailure | undefined {
    const turnId = s.meta.active_turn_id;
    const recorded = turnId ? s.meta.turn_outcomes?.[turnId] : undefined;
    if (recorded) return legacyFailure(recorded);
    return legacyFailure({ outcome: s.meta.last_turn_outcome, error_code: s.meta.error_code,
      turn_failure: s.meta.turn_failure });
  }

  private recordOutcome(s: ManagedSession, turnId: string | null, outcome: string, errorCode?: string | null,
    abortReason?: string | null, failure?: TurnFailure, exhausted = false) {
    if (!turnId) return;
    const enteredAs = outcome;
    const reason = abortReason === undefined ? s.meta.abort_reason : abortReason;
    const normalized = normalizedOutcome(outcome, reason);
    if (!normalized) return;
    outcome = normalized;
    const previous = s.meta.turn_outcomes?.[turnId];
    // A turn has one terminal decision, even if settlement and recovery race across a crash window.
    if (previous) return;
    this.finishExecution(s, turnId, errorCode === TURN_DEADLINE_EXCEEDED ? "deadline_exceeded" :
      outcome === "completed" ? "completed" : (outcome === "stopped" || outcome === "cancelled") ? "cancelled" : outcome === "not_delivered" ? "not_delivered" : "failed");
    const state = readJson(s.turnState(turnId));
    const queued = Boolean(state?.queued || state?.state === "queued" || previous?.queued);
    const origin = s.meta.active_batch?.turn_id === turnId ? s.meta.turn_origin : state?.origin ?? previous?.origin;
    const absorbed = !s.meta.active_batch?.resumed_queue && s.meta.active_batch?.turn_id === turnId && !s.meta.active_batch.event && !s.meta.active_batch.independent ? s.meta.active_batch.absorbed_turn_ids : undefined;
    const now = Date.now();
    const code = errorCode === undefined ? previous?.error_code ?? null : errorCode;
    const turnFailure = failure ?? previous?.turn_failure ?? failureForRecordedOutcome(enteredAs, code, this.currentRetries(s));
    const committed = state?.state === "finished" ? state.abort_commit_id : undefined;
    const failed = outcome === "failed" && origin !== "context_update" &&
      (s.meta.delivery?.stage === "persisted" && s.meta.delivery.turn_id === turnId || state?.state === "persisted" ||
        Boolean(s.meta.active_batch?.turn_id === turnId)) &&
      (exhausted || s.meta.turn_retry?.exhausted === true || (!turnFailure?.retryable && !s.meta.turn_retry?.retry));
    const abort_commit_id = committed ?? (failed ? randomUUID() : undefined);
    const item = failed ? (state?.terminal_abort as AbortItem | undefined) ??
      makeAbort(s.meta.session_id, "terminal", [turnId, abort_commit_id], code ?? turnFailure?.reason ?? "SESSION_FAILED", turnId) : undefined;
    const outcomes = { ...(s.meta.turn_outcomes ?? {}), [turnId]: {
      outcome, error_code: code, ...(absorbed ? { absorbed_turn_ids: absorbed } : {}),
      abort_reason: abortReason === undefined ? previous?.abort_reason ?? s.meta.abort_reason ?? null : abortReason,
      at: now, queued, read: previous?.read ?? false, ...(origin === 'cue' || origin === 'context_update' ? { origin } : {}),
      ...(turnFailure ? { turn_failure: turnFailure } : {}),
    } };
    const ordered = Object.entries(outcomes).sort(([, a]: any, [, b]: any) => a.at - b.at);
    const keep = new Set(ordered.slice(-32).map(([id]) => id));
    for (const [id, value] of ordered) if ((value as any).queued && !(value as any).read) keep.add(id);
    writeJson(s.turnState(turnId), { ...state, state: "finished", outcome,
      error_code: code, abort_reason: reason ?? null, ...(absorbed ? { absorbed_turn_ids: absorbed } : {}),
      ...(turnFailure ? { turn_failure: turnFailure } : {}), updated_at: Date.now(),
      ...(item ? { abort_commit_id, terminal_abort: item, terminal_result: outcomes[turnId] } : {}) }, Boolean(item) || code === RETRY_CAPABILITY_BLOCK);
    if (item) this.installAbort(s, item);
    if (outcome === "stopped" && reason === MEMBER_ABORT) s.meta.member_abort_stop = null;
    s.meta.turn_outcomes = Object.fromEntries(ordered.filter(([id]) => keep.has(id)));
    if (["completed", "stopped", "failed", "not_delivered"].includes(outcome)) s.checkpointOutcomes.push({ turnId, outcome });
  }

  private installAbort(s: ManagedSession, item: AbortItem) {
    const items = abortItems(s.meta);
    if (items.some(existing => existing.fingerprint === item.fingerprint)) return false;
    s.meta.abort_items = [...items, item];
    return true;
  }

  private beginRecovery(s: ManagedSession, kind: RecoveryAttempt["kind"]): RecoveryAttempt {
    if (s.meta.recovery_attempt?.kind === kind) return s.meta.recovery_attempt;
    const attempt = { id: randomUUID(), kind };
    s.set({ recovery_attempt: attempt });
    return attempt;
  }

  private recordRecoveryGate(s: ManagedSession, attempt: RecoveryAttempt, error: unknown) {
    const code = recoveryGateFailure(error);
    if (!code || s.meta.recovery_attempt?.id !== attempt.id || s.meta.explicitly_closed) return false;
    if (code === "AGENT_NOT_READY" && this.readiness.status(s.meta.agent).retry) return false;
    const gate = [s.meta.station?.revision ?? null, s.meta.preset_revision ?? null, s.meta.source?.since ?? null,
      error instanceof OpError ? error.details.gate_revision ?? null : null];
    const item = makeAbort(s.meta.session_id, attempt.kind, [attempt.id, code, JSON.stringify(gate)], code);
    if (this.installAbort(s, item)) s.set({ error_code: code, last_error: code });
    return true;
  }

  private replayTerminalAbort(s: ManagedSession) {
    const turn = s.meta.active_turn_id;
    if (!/^turn_\d+$/.test(turn ?? "")) return;
    const saved = readJson(s.turnState(turn));
    if (!saved?.terminal_abort || !saved.terminal_result || !this.installAbort(s, saved.terminal_abort)) return;
    const result = saved.terminal_result;
    s.set({ turn_outcomes: { ...s.meta.turn_outcomes, [turn]: result },
      ...(!s.meta.active_batch ? { status: "closed", last_turn_outcome: result.outcome, pending_request: null,
        error_code: result.error_code, last_error: result.turn_failure?.message ?? result.error_code } : {}) });
  }

  private visibleTurnOutcomes(s: ManagedSession) {
    const ordered = Object.entries(s.meta.turn_outcomes ?? {}).sort(([, a]: any, [, b]: any) => a.at - b.at);
    const keep = new Set(ordered.slice(-32).map(([id]) => id));
    for (const [id, value] of ordered) if ((value as any).queued && !(value as any).read) keep.add(id);
    let markRead = false;
    const visible = ordered.filter(([id]) => keep.has(id)).map(([turn_id, value]: [string, any]) => {
      if (value.queued && !value.read) { value.read = true; markRead = true; }
      const outcome = normalizedOutcome(value.outcome, value.abort_reason);
      if (!outcome) return null;
      const turnFailure = value.outcome === "aborted" && outcome === "failed"
        ? failureForReason("legacy_aborted", null) : legacyFailure(value);
      return { turn_id, outcome, ...(outcome === "stopped" ? { stop_reason: stopReason(value.abort_reason) } : {}),
        ...(outcome === "cancelled" && value.abort_reason === "interrupt" ? { cancel_reason: "interrupt" } : {}),
        ...(value.absorbed_turn_ids ? { absorbed_turn_ids: value.absorbed_turn_ids as string[] } : {}), ...(value.origin === 'cue' || value.origin === 'context_update' ? { origin: value.origin as 'cue' | 'context_update' } : {}),
        ...(value.abort_reason ? { abort_reason: value.abort_reason } : {}), ...(value.error_code ? { error_code: value.error_code } : {}),
        ...(turnFailure ? { turn_failure: turnFailure } : {}) };
    });
    if (markRead) s.save();
    return visible.filter(value => value !== null);
  }

  private visibleTurnEvents(s: ManagedSession, markRead: boolean): SteerEvent[] {
    const historical = Object.entries(s.meta.turn_outcomes ?? {}).flatMap(([turn_id, value]: [string, any]): SteerEvent[] =>
      value.outcome === "aborted" && value.abort_reason === "steer"
        ? [{ turn_id, event_id: `legacy:${turn_id}`, at: value.at, type: "steer", absorbed_turn_ids: [] }] : []);
    const live: SteerEvent[] = s.meta.turn_events ?? [];
    if (markRead && live.length) {
      const ids = live.map(event => event.event_id);
      if (ids.length !== (s.meta.read_steer_events ?? []).length) s.set({ read_steer_events: ids });
    }
    return [...historical, ...live].sort((a, b) => a.at - b.at).map(({ segment_leaf_id: _, ...event }) => event);
  }

  private cancelQueued(s: ManagedSession, abortReason: "interrupt" | null = null) {
    const queue = s.meta.queue ?? [];
    if (!queue.length) return 0;
    for (const item of queue) this.recordOutcome(s, item.turn_id, "cancelled", null, abortReason);
    s.set({ queue: [], segment_transition: null, ...(!BUSY.includes(s.meta.status) ? { last_turn_outcome: "cancelled" } : {}) });
    return queue.length;
  }

  private deliveryFailure(error: unknown): TurnFailure {
    const code = (error as any)?.code ?? "START_FAILED";
    const details = error instanceof OpError ? error.details : {};
    return failureForReason(code, 0, {
      message: error instanceof OpError ? error.message : code,
      retryable: details.retryable === true,
      ...(typeof details.console_url === "string" ? { console_url: details.console_url } : {}),
    });
  }

  private bindEmbeddedPrompt(dir: string, agent: string, session: string, local?: string, upgrade = false,
    profile: "pi" | "native" = "pi", includeMemberTools = false) {
    const snapshot = path.join(dir, 'preset-snapshot');
    const preset = ['SYSTEM.md', 'APPEND_SYSTEM.md'].flatMap(name => {
      const file = path.join(snapshot, name);
      return fs.existsSync(file) ? [fs.readFileSync(file, 'utf8')] : [];
    }).join('\n\n');
    const fixed = `<station_member agent="${xml(agent, true)}" session="${xml(session, true)}">\n${stationMemberInstructions(agent)}\n</station_member>`;
    const prompt = [preset, local, profile === "pi" || includeMemberTools ? fixed : undefined].filter(Boolean).join('\n\n');
    const file = path.join(dir, 'embedded-system.json');
    const old = readJson(file);
    const hash = createHash('sha256').update(prompt).digest('hex');
    const text = path.join(dir, 'embedded-system.txt');
    const previous = fs.existsSync(text) ? fs.readFileSync(text) : undefined;
    const prevHash = old?.system_prefix_hash ?? (previous ? createHash('sha256').update(previous).digest('hex') : hash);
    const ref = storeSnapshotObject('embedded-system.txt', 'preset_prompt', Buffer.from(prompt));
    atomic(file, JSON.stringify({ embedded_prompt_version: LAZY_CONTEXT_PROMPT_VERSION, system_prefix_hash: hash,
      system_prompt_ref: ref, station_local_prompt: local, prompt_profile: profile,
      system_prefix_events: [...(old?.system_prefix_events ?? []), ...(upgrade ? [{ reason: 'embedded_prompt_upgrade',
        prev_version: old?.embedded_prompt_version ?? 1, new_version: LAZY_CONTEXT_PROMPT_VERSION, prev_prefix_hash: prevHash, new_prefix_hash: hash,
        cache_write_est: Math.ceil(Buffer.byteLength(prompt) / 4) }] : [])] }));
    syncDirectory(dir);
    fs.rmSync(text, { force: true });
    if (previous) syncDirectory(dir);
  }

  private publicQueueText(content: Content | undefined, params: any, master?: boolean) {
    const text = typeof content === "string" ? content : content?.[0]?.type === "text" ? content[0].text : "";
    if (typeof params?.prompt !== "string") return "";
    if (master !== false && text.startsWith(renderDispatch(params))) {
      const { user_mandates: _, ...publicFields } = params;
      return publicDispatchText(renderDispatch(publicFields));
    }
    return text.startsWith(params.prompt) ? publicDispatchText(params.prompt) : "";
  }

  private writeBusinessEnvelope(s: ManagedSession, turnId: string, content: Content, params: any, master?: boolean, durable = false) {
    let dispatchProjection: string | undefined;
    let dispatch_meta: DispatchMeta | undefined;
    const text = typeof content === 'string' ? content : content[0]?.type === 'text' ? content[0].text : '';
    if (master !== false && typeof params?.prompt === 'string') {
      const plain = renderDispatch(params);
      if (text === plain || text.startsWith(`${plain}\n\n<attachment `)) {
        dispatchProjection = renderDispatch(params, displayText) + displayText(text.slice(plain.length));
        dispatch_meta = { format: "goal_refs_v2", goal: params.prompt };
      }
    }
    const fromHuman = params?.[attachmentPrincipal] === "human";
    let ordinal = 0;
    const attachments = commitMedia(params?.[preparedMedia] ?? []).map(record => {
      const bound = bindMedia(record, record.owner_binding.workspace, s.meta.session_id, turnId);
      // Only the trusted human entry points set this principal, so an agent cannot claim human media.
      return fromHuman ? { ...bound, human_message_id: turnId, human_ordinal: ordinal++ } : bound;
    });
    const content_fingerprint = attachments.length ? createHash("sha256").update(JSON.stringify(
      [contentSha256(content), attachments.map(({ source, media_type, sha256 }) => [source, media_type, sha256])])).digest("hex") : undefined;
    const questions = params?.[verifiedMandateQuestions] as Array<QuestionAuthor | null> | undefined;
    const mandates = questions && (params.user_mandates as UserMandate[]).map((item, index) =>
      typeof item === "string" ? { type: "verbatim", text: item } :
        "text" in item ? { type: "text_media", text: item.text, human_media: item.human_media } :
        { type: "question_answer", ...item, ...(questions[index] ? { question_source: questions[index] } : {}) });
    const envelope = { turn_id: turnId, content, dispatchProjection, dispatch_meta,
      ...(mandates ? { user_mandates: mandates } : {}),
      ...(attachments.length ? { attachments, content_fingerprint, client_request_id: params.client_request_id } : {}) };
    writeJson(s.file(`inbox/${turnId}.json`), envelope, Boolean(attachments.length || durable));
    return dispatch_meta;
  }

  private lazyMemberContext(s: ManagedSession) {
    return Boolean(s.meta.station && isPiSessionSource(s.meta.source) &&
      this.hasEmbeddedPrompt(s, 'pi'));
  }

  private hasEmbeddedPrompt(s: ManagedSession, profile: "pi" | "native") {
    const binding = readJson(s.file('embedded-system.json'));
    return binding?.embedded_prompt_version === LAZY_CONTEXT_PROMPT_VERSION && binding.prompt_profile === profile;
  }

  private needsPromptUpgrade(s: ManagedSession) {
    return Boolean(s.meta.station && isPiSessionSource(s.meta.source) && !this.lazyMemberContext(s));
  }

  boundStationLocalPrompt(sessionId: string, stationId: string): { content: string; prefix: string } | undefined {
    const session = this.sessions.get(sessionId);
    if (!session || session.meta.station?.station_id !== stationId) return;
    const snapshot = readJson(session.file('embedded-system.json'));
    if (typeof snapshot?.station_local_prompt === 'string' && typeof snapshot?.system_prefix_hash === 'string')
      return { content: snapshot.station_local_prompt, prefix: snapshot.system_prefix_hash };
  }

  freezeMemberContext(sessionId: string, turnId: unknown) {
    const s = this.get(sessionId);
    if (!this.lazyMemberContext(s) || !this.readContext || typeof turnId !== 'string' ||
        turnId !== s.meta.active_turn_id || s.meta.turn_origin === 'context_update') return fail('MEMBER_CONTEXT_UNAVAILABLE');
    return this.freezeContextSnapshot(s);
  }

  private freezeContextSnapshot(s: ManagedSession) {
    if (!s.meta.station || !this.readContext) return fail('MEMBER_CONTEXT_UNAVAILABLE');
    // Synchronous in the same daemon that commits Station and board writes. Do not
    // wait on s.run: a submission there may be waiting for this very host.
    const blocks = this.versionedContextBlocks(s, this.readContext(s.meta.station, s.meta.agent, s.meta.session_id));
    const harness = sessionSourceKind(s.meta.source);
    if (harness === 'pi' && (!s.contextHistory || s.contextHistory.instance !== s.meta.instance_id)) {
      const entries = s.entries();
      this.recordCompactionReset(s, blocks, entries);
      s.contextHistory = { instance: s.meta.instance_id, root: entries[0]?.id ?? null };
    }
    const context_generation = this.persistContextGeneration(s);
    return { context_generation, blocks };
  }

  private persistContextGeneration(s: ManagedSession): number {
    const file = s.file('request-context.json');
    const prior = readJson(file);
    const harness = sessionSourceKind(s.meta.source);
    const root = harness === 'pi' ? s.contextHistory?.root ?? null : null;
    const baseline_epoch = readJson(s.file('context-baseline.json'))?.context_baseline_reset?.baseline_epoch ?? 0;
    const changedHarness = prior?.harness !== undefined && prior.harness !== harness;
    const changedHistory = !changedHarness && prior?.history_root != null && prior.history_root !== root;
    const newerBaseline = baseline_epoch !== (prior?.baseline_epoch ?? baseline_epoch);
    const context_generation = prior ? prior.context_generation + Number(changedHarness || changedHistory || newerBaseline) : 1;
    if (!Number.isSafeInteger(context_generation) || context_generation < 1) return fail('MEMBER_CONTEXT_UNAVAILABLE');
    if (!prior || prior.context_generation !== context_generation || prior.harness !== harness ||
        prior.history_root !== root || prior.baseline_epoch !== baseline_epoch) {
      writeJson(file, { context_generation, prompt_versions: {}, harness, history_root: root, baseline_epoch }, true);
      syncDirectory(s.dir);
    }
    return context_generation;
  }

  private nativeMemberSystemPrompt(s: ManagedSession): string {
    if (!this.hasEmbeddedPrompt(s, 'native')) {
      const local = readJson(s.file('embedded-system.json'))?.station_local_prompt;
      this.bindEmbeddedPrompt(s.dir, s.meta.agent, s.meta.session_id, typeof local === 'string' ? local : undefined,
        true, 'native');
    }
    const fixed = readSnapshotObject(embeddedPromptRef(readJson(s.file('embedded-system.json')))).toString('utf8');
    const { blocks, context_generation } = this.freezeContextSnapshot(s);
    return `${fixed}\n\n<${MEMBER_CONTEXT_SECTION} context_generation="${context_generation}">\n${blocks.map(renderBlock).join('\n')}\n</${MEMBER_CONTEXT_SECTION}>`;
  }

  private async upgradePromptAtBoundary(s: ManagedSession) {
    if (!this.needsPromptUpgrade(s)) return;
    await this.stopProcess(s);
    const local = readJson(s.file('embedded-system.json'))?.station_local_prompt;
    this.bindEmbeddedPrompt(s.dir, s.meta.agent, s.meta.session_id, typeof local === 'string' ? local : undefined, true);
  }

  private versionedContextBlocks(s: ManagedSession, snapshot: ContextSnapshot) {
    const sequenceFile = s.file('context-sequence.json');
    const last = readJson(sequenceFile);
    const metaSeq = (last?.seq ?? 0) + Number(last?.revision !== snapshot.revision);
    if (last?.revision !== snapshot.revision) writeJson(sequenceFile, { revision: snapshot.revision, seq: metaSeq }, true);
    return snapshotBlocks(snapshot, s.meta.session_id, metaSeq);
  }

  private scheduleCompaction(s: ManagedSession) {
    if (!s.host || s.meta.status !== 'idle' || !s.meta.context_compaction_due || s.compactionScheduled ||
        paused(s.meta) || resumingQueue(s.meta) || s.meta.explicitly_closed || s.steering || s.meta.active_batch || s.cueWaking) return;
    const done = this.admission.tryEnter(`history_compaction:${s.meta.session_id}`);
    if (!done) return;
    s.compactionScheduled = true;
    queueMicrotask(() => void s.run(async () => {
      await this.refresh(s);
      if (paused(s.meta) || resumingQueue(s.meta) || s.meta.explicitly_closed) return;
      await this.alignContext(s);
    }).catch(error => console.error('Compacting history', s.meta.session_id, error)).finally(() => {
      s.compactionScheduled = false;
      this.scheduleDrain(s);
      done();
    }));
  }

  private recordCompactionReset(s: ManagedSession, blocks: ContextBlock[], entries = s.entries()) {
    const current = branch(entries, entries.at(-1)?.id ?? null);
    const own = new Set(this.ownEntries(s, entries).map(entry => entry.id));
    const reset = current.findLast(entry => entry.type === 'compaction' && own.has(entry.id));
    if (!reset) return;
    const file = s.file('context-baseline.json');
    const previous = readJson(file)?.context_baseline_reset;
    if (previous?.compaction_entry === reset.id) return;
    this.recordContextReset(file, (previous?.baseline_epoch ?? 0) + 1, reset, blocks);
  }

  private recordContextReset(file: string, epoch: number, reset: any, blocks: ContextBlock[]) {
    const previous = readJson(file);
    if (previous?.context_baseline_reset?.baseline_epoch === epoch) return;
    const reason = reset ? 'compaction' : 'duplicate';
    const summaryTokens = reset ? Math.ceil(Buffer.byteLength(reset.summary) / 4) : 0;
    const rebuiltTokens = Math.ceil(blocks.reduce((bytes, block) => bytes + (block.payload === null ? 0 : Buffer.byteLength(renderBlock(block))), 0) / 4);
    const boundary = { baseline_epoch: epoch, reason, compaction_entry: reset?.id,
      deleted: blocks.filter(block => block.payload === null).map(ackBlock) };
    atomic(file, JSON.stringify({ context_baseline_reset: boundary,
      history_baseline_events: [...(previous?.history_baseline_events ?? []), { ...boundary,
        ...(reset ? { prev_context_tokens: reset.tokensBefore, summary_tokens: summaryTokens, cache_write_est: summaryTokens + rebuiltTokens } : {}) }] }));
  }

  activityAwaitingDispatch(sessionId: string) {
    const s = this.sessions.get(sessionId);
    return Boolean(s && this.preparingDispatchActivity.has(s));
  }

  private async withDispatchActivity<T>(s: ManagedSession, master: boolean | undefined, action: () => Promise<T>) {
    if (!master || !s.meta.station) return action();
    this.preparingDispatchActivity.add(s);
    try { return await action(); }
    finally {
      if (this.preparingDispatchActivity.delete(s) && s.meta.station) this.onActivityStateChanged?.(s.meta.station);
    }
  }

  private committedDispatchActivity(s: ManagedSession, turnId: string, op: ActivityStartOp) {
    if (!s.meta.station) return;
    this.onActivityStart?.(s.meta.station, s.meta.agent, s.meta.session_id, turnId, op);
    this.preparingDispatchActivity.delete(s);
  }

  private async alignContext(s: ManagedSession) {
    if (!s.meta.station || !isPiSessionSource(s.meta.source)) return;
    if (!s.meta.context_compaction_due || !s.host || s.meta.status !== 'idle' || !this.readContext) return;
    s.set({ context_compaction_due: false });
    const id = randomUUID();
    await s.host.type(`/jaxon-compact ${id}`);
    const file = s.file('inbox/context-compaction.json');
    const complete = await this.waitFor(s, () => s.host?.closed || readJson(file)?.id === id, 30 * 60_000);
    const receipt = complete && !s.host?.closed ? readJson(file) : null;
    if (!receipt || receipt.reason === 'history_flush_error') {
      await this.stopProcess(s);
      const code = receipt ? 'CONTEXT_HISTORY_FLUSH_FAILED' : 'CONTEXT_COMPACTION_FAILED';
      s.set({ status: 'failed', error_code: code, last_error: code });
      fail(code);
    }
    this.syncDisk(s);
    if (receipt.state !== 'committed') return;
    const blocks = this.versionedContextBlocks(s, this.readContext(s.meta.station, s.meta.agent, s.meta.session_id));
    this.recordCompactionReset(s, blocks);
    this.persistContextGeneration(s);
  }

  private scheduleDrain(s: ManagedSession) {
    if (paused(s.meta) || s.meta.explicitly_closed || s.steering || s.meta.active_batch || s.drainRetry || s.drainScheduled || s.compactionScheduled ||
        !s.meta.queue?.length || (s.meta.status !== "idle" && !(resumingQueue(s.meta) && !BUSY.includes(s.meta.status)))) return;
    // Reserve the lease before scheduling: a handoff must not find the host
    // quiet between an idle transition and delivery of its next queued turn.
    const done = this.admission.tryEnter(`session_queue:${s.meta.session_id}`);
    if (!done) return;
    s.drainScheduled = true;
    queueMicrotask(() => {
      void s.run(() => this.drainNext(s))
        .then(commit => commit && s.run(commit))
        .catch(error => {
          console.error("Draining session queue", s.meta.session_id, error);
          s.drainRetry = setTimeout(() => { s.drainRetry = undefined; this.scheduleDrain(s); }, 1000);
          s.drainRetry.unref();
        })
        .finally(() => {
          s.drainScheduled = false;
          try { this.scheduleDrain(s); }
          finally { done(); }
        });
    });
  }

  private async drainNext(s: ManagedSession) {
    if (paused(s.meta) || s.meta.explicitly_closed || s.meta.active_batch || !s.meta.queue?.length) return;
    if (resumingQueue(s.meta) && !BUSY.includes(s.meta.status)) return this.resumeQueueHead(s);
    if (s.meta.status !== "idle") return;
    const queue = [...s.meta.queue];
    if (this.finalizeRejectedQueue(s, queue.filter(item => readJson(s.turnState(item.turn_id))?.error_code === RETRY_CAPABILITY_BLOCK))) return;
    await this.applyNativeBoundarySwitch(s);
    if (s.meta.source?.switch?.state === "pending") await this.runPendingSwitch(s);
    if (this.rejectUnqualifiedQueue(s, queue)) return;
    if (s.meta.station && !this.nativeSelection(s)) await this.alignContext(s);
    await this.stopProcess(s);
    if (!paused(s.meta) && !s.meta.explicitly_closed && !this.rejectUnqualifiedQueue(s, queue))
      s.lastAutoAdvance = this.commitBatch(s, queue, { active: s.meta.segment_transition?.turn_id }).absorbed_turn_ids;
  }

  private finalizeRejectedQueue(s: ManagedSession, queue: { turn_id: string }[]) {
    if (!queue.length) return false;
    const ids = new Set(queue.map(item => item.turn_id));
    const failure = failureForReason("runtime_exit", null);
    for (const id of ids) this.recordOutcome(s, id, "failed", RETRY_CAPABILITY_BLOCK, null, failure);
    const remaining = s.meta.queue.filter((item: { turn_id: string }) => !ids.has(item.turn_id));
    s.set({ queue: remaining, ...(remaining.length ? {} : { abort_resume_queue: false }), recovery_attempt: null });
    return true;
  }

  private rejectUnqualifiedQueue(s: ManagedSession, queue: { turn_id: string }[]) {
    try { this.gateRetrySnapshot(s); }
    catch (error) {
      if (!retryCapabilityDenied(error)) throw error;
      return this.finalizeRejectedQueue(s, queue);
    }
    return false;
  }

  private async resumeQueueHead(s: ManagedSession) {
    const head = s.meta.queue[0];
    if (readJson(s.turnState(head.turn_id))?.error_code === RETRY_CAPABILITY_BLOCK) { this.finalizeRejectedQueue(s, [head]); return; }
    const session_id = s.meta.session_id;
    const params = { session_id };
    const attempt = this.beginRecovery(s, "queue");
    let release: (() => void) | undefined;
    const previous = { status: s.meta.status, last_turn_outcome: s.meta.last_turn_outcome,
      error_code: s.meta.error_code, last_error: s.meta.last_error };
    const hadHost = Boolean(s.host);
    const validate = () => {
      this.gatePreset(s.meta.agent, "session_send", params);
      this.gateSnapshot(s, "session_send", params);
    };
    const failed = async (error: unknown) => {
      if (!hadHost && s.host) await this.stopProcess(s).catch(() => {});
      s.set({ ...previous, ...(s.host ? {} : { instance_id: null, pids: [] }) });
      if (retryCapabilityDenied(error)) { this.finalizeRejectedQueue(s, [head]); return; }
      if (!this.recordRecoveryGate(s, attempt, error)) throw error;
    };
    try {
      if (s.meta.station) release = await this.admitCueWake?.(s.meta.station, s.meta.agent, session_id, true);
      this.gatePreset(s.meta.agent, "session_send", params);
      if (s.archive) await s.restore();
      await this.applyNativeBoundarySwitch(s);
      if (s.meta.source?.switch?.state === "pending") await this.runPendingSwitch(s);
      validate();
      if (s.meta.error_code === "DELIVERY_UNKNOWN") fail("DELIVERY_UNKNOWN", "", { retryable: false });
      const input = this.batchInput(s, head.turn_id);
      await this.checkSessionMedia(s, input.attachments ?? []);
      const native = this.nativeSelection(s);
      if (native) await this.connections.native.dispatch(native.connection, native.kind, async (_view, current) => {
        if (!current()) fail("BACKEND_UNAVAILABLE", "", { retryable: true });
      });
      else {
        if (!s.host) await this.launch(s);
        await this.confirmSourceBeforeTurn(s, "session_send", params);
        s.set({ status: "idle" });
        await this.alignContext(s);
      }
      const host = s.host;
      return async () => {
        try {
          if (paused(s.meta) || s.meta.explicitly_closed || s.meta.recovery_attempt?.id !== attempt.id ||
              s.meta.queue?.[0]?.turn_id !== head.turn_id || s.meta.active_batch || BUSY.includes(s.meta.status)) return;
          if (host !== s.host || (host && (host.closed || !s.ready))) fail("START_FAILED", "", { retryable: true });
          validate();
          this.commitBatch(s, [head], { resume: true });
        } catch (error) { await failed(error); }
        finally { release?.(); }
      };
    } catch (error) {
      try { await failed(error); }
      finally { release?.(); }
    }
  }

  private batchInput(s: ManagedSession, id: string): BatchInput {
    const envelope = readJson(s.file(`inbox/${id}.json`));
    if (envelope?.content === undefined) fail("QUEUE_ENVELOPE_MISSING");
    return envelope;
  }

  private checkImmediateContext(s: ManagedSession) {
    if (s.meta.station && isPiSessionSource(s.meta.source) && s.host && !this.lazyMemberContext(s))
      fail("UNKNOWN_OPERATION", "session_send");
  }

  private async commitUnknownResolution(s: ManagedSession, params: any, content: Content, rec: Rec,
    authorize: PromiseCommit, master?: boolean, accepted?: () => void) {
    const unknown = s.meta.unknown_turn?.turn_id as string | undefined;
    const resolution = params.resolve_unknown_turn as BatchCommit["resolves_unknown"];
    if (s.meta.error_code !== "DELIVERY_UNKNOWN" || !unknown) return fail("INVALID_ARGUMENT");
    if (resolution?.turn_id !== unknown) return fail("DELIVERY_UNKNOWN", "", { turn_id: unknown });
    if (paused(s.meta) || resumingQueue(s.meta) || BUSY.includes(s.meta.status) || s.nativeRun || s.steering || s.cueWaking)
      return fail("SESSION_BUSY");
    const host = s.host;
    const instance = s.meta.instance_id;
    if (host && !instance) return fail("SESSION_BUSY");
    this.gatePreset(s.meta.agent, "session_send", params);
    this.checkImmediateContext(s);
    const release = s.meta.station ? await this.admitCueWake?.(s.meta.station, s.meta.agent, s.meta.session_id, true) : undefined;
    const retry = resolution.action === "retry";
    let published = false;
    let stagedEnvelope: string | undefined;
    let batch!: BatchCommit;
    let attachments: AttachmentRecord[] | undefined;
    let handoff: { ready: string; scratch: string } | undefined;
    const commit: PromiseCommit = effect => {
      const result = authorize(effect);
      published = true;
      return result;
    };
    const prepare = (draft: ManagedSession, publication?: PromiseCommit) => {
      this.gateSnapshot(draft, "session_send", params);
      let seq = draft.meta.turn_seq;
      let id = unknown;
      let dispatchMeta: DispatchMeta | undefined;
      if (!retry) {
        do { seq++; id = `turn_${seq}`; } while (fs.existsSync(draft.file(`inbox/${id}.json`)) || fs.existsSync(draft.turnState(id)));
        stagedEnvelope = draft.file(`inbox/${id}.json`);
        dispatchMeta = this.writeBusinessEnvelope(draft, id, content, params, master, true);
        syncDirectory(path.dirname(stagedEnvelope));
      }
      const input = this.batchInput(draft, id);
      attachments = input.attachments;
      batch = this.commitBatch(draft, [], { instructionId: id, input, authorize: publication, useOriginalInput: retry,
        afterPublication: host ? () => { s.piHistoryReturning = true; } : undefined,
        immediate: { seq, turnId: id, dispatchMeta, reopensClosed: draft.meta.explicitly_closed === true, resolvesUnknown: resolution } });
    };
    try {
      if (retry) await this.checkSessionMedia(s, this.batchInput(s, unknown).attachments ?? []);
      if (s.archive) {
        await s.restore(undefined, { prepare: dir => {
          const draft = new ManagedSession(dir, structuredClone(s.meta), () => {});
          prepare(draft);
          return draft.meta;
        }, commit });
      } else if (host) handoff = await this.withPiHistoryHandoff(s, instance, () => {
        if (s.host !== host || s.meta.error_code !== "DELIVERY_UNKNOWN" || s.meta.unknown_turn?.turn_id !== unknown || paused(s.meta))
          return fail("SESSION_BUSY");
        prepare(s, commit);
      });
      else prepare(s, commit);
    } catch (error) {
      if (!published) {
        if (stagedEnvelope) for (const file of [stagedEnvelope, `${stagedEnvelope}.tmp`]) fs.rmSync(file, { force: true });
      }
      s.piHistoryReturning = false;
      throw error;
    } finally { release?.(); }
    try {
      if (handoff) await this.finishPiHistoryHandoff(s, handoff);
      this.scheduleBatch(s);
    } catch {
      this.settleBatch(s, "failed", "DELIVERY_UNKNOWN", failureForRecordedOutcome("failed", "DELIVERY_UNKNOWN"), false);
    }
    if (master && !retry) {
      this.committedDispatchActivity(s, batch.turn_id, "session_send");
      this.noteDispatch(s, { queued: false, chain: true, follows: Boolean(params.follows) });
    }
    if (!retry) accepted?.();
    const media = mediaResult(attachments);
    rec({ turn_id: batch.turn_id, ...media });
    return { session_id: s.meta.session_id, turn_id: batch.turn_id, ...statusFields(s.meta), leaf_id: s.meta.leaf_id,
      delivery: "started", recovered: true, ...media };
  }

  private async commitArchivedSend(s: ManagedSession, params: any, content: Content, queued: boolean, rec: Rec,
    authorize: PromiseCommit, master?: boolean, accepted?: () => void) {
    let turnId!: string;
    let attachments: AttachmentRecord[] | undefined;
    let position: number | undefined;
    const recovered = s.meta.status === "failed";
    await s.restore(undefined, {
      prepare: dir => {
        const draft = new ManagedSession(dir, structuredClone(s.meta), () => {});
        this.gateSnapshot(draft, "session_send", params);
        if (queued) {
          const item = this.enqueueTurn(draft, params, content, { master, staged: true });
          turnId = item.turn_id;
          attachments = readJson(draft.file(`inbox/${turnId}.json`))?.attachments;
          position = item.position;
        } else {
          const seq = draft.meta.turn_seq + 1;
          turnId = `turn_${seq}`;
          const dispatchMeta = this.writeBusinessEnvelope(draft, turnId, content, params, master, true);
          const input = this.batchInput(draft, turnId);
          attachments = input.attachments;
          writeJson(draft.turnState(turnId), { state: "staged", topic_input: this.topicUserInput(content, dispatchMeta), updated_at: Date.now() }, true);
          this.commitBatch(draft, [], { instructionId: turnId, input, immediate: { seq, dispatchMeta, reopensClosed: draft.meta.explicitly_closed === true } });
        }
        return draft.meta;
      },
      commit: authorize,
    });
    const media = mediaResult(attachments);
    rec({ turn_id: turnId, ...media });
    if (queued) this.scheduleDrain(s);
    else this.scheduleBatch(s);
    if (master && s.meta.station) {
      if (queued) this.onActivityDispatch?.(s.meta.station, s.meta.agent, s.meta.session_id, turnId, "queued");
      else this.committedDispatchActivity(s, turnId, "session_send");
    }
    if (master) this.noteDispatch(s, { queued, chain: !queued, follows: Boolean(params.follows) });
    accepted?.();
    return { session_id: s.meta.session_id, turn_id: turnId, ...statusFields(s.meta), leaf_id: s.meta.leaf_id, ...media,
      ...(queued ? { delivery: "queued", queued: true, queue_position: position, queue_notice: QUEUE_NOTICE }
        : { delivery: "started", ...(recovered ? { recovered: true } : {}) }) };
  }

  private async commitImmediateInput(s: ManagedSession, params: any, content: Content, rec: Rec,
    authorize: PromiseCommit, master?: boolean, accepted?: () => void, reopening = false) {
    const host = reopening ? s.host : undefined;
    const instance = s.meta.instance_id;
    if (host && !instance) return fail("SESSION_BUSY");
    let handoff: { ready: string; scratch: string } | undefined;
    let seq = s.meta.turn_seq + 1;
    while (fs.existsSync(s.file(`inbox/turn_${seq}.json`)) || fs.existsSync(s.turnState(`turn_${seq}`))) seq++;
    const turnId = `turn_${seq}`;
    const envelope = s.file(`inbox/${turnId}.json`);
    const state = s.turnState(turnId);
    let published = false;
    let attachments: AttachmentRecord[] | undefined;
    try {
      const dispatchMeta = this.writeBusinessEnvelope(s, turnId, content, params, master, true);
      const input = this.batchInput(s, turnId);
      attachments = input.attachments;
      writeJson(state, { state: "staged", topic_input: this.topicUserInput(content, dispatchMeta), updated_at: Date.now() }, true);
      syncDirectory(path.dirname(envelope));
      const publish = () => {
        if (host && (s.host !== host || BUSY.includes(s.meta.status) || paused(s.meta) || s.meta.error_code === "DELIVERY_UNKNOWN"))
          return fail("SESSION_BUSY");
        return this.commitBatch(s, [], { instructionId: turnId, input,
          immediate: { seq, dispatchMeta, reopensClosed: s.meta.explicitly_closed === true }, masterDispatch: master,
          afterPublication: host ? () => { s.piHistoryReturning = true; } : undefined,
          authorize: effect => {
            const result = authorize(effect);
            published = true;
            return result;
          },
        });
      };
      if (host) handoff = await this.withPiHistoryHandoff(s, instance, publish);
      else publish();
    } catch (error) {
      if (!published) {
        for (const file of [envelope, state, `${envelope}.tmp`, `${state}.tmp`]) fs.rmSync(file, { force: true });
      }
      s.piHistoryReturning = false;
      throw error;
    }
    try {
      if (handoff && !(await this.finishPiHistoryHandoff(s, handoff))) await this.stopProcess(s, "close_pty");
      this.scheduleBatch(s);
    } catch {
      this.settleBatch(s, "failed", "START_FAILED", failureForRecordedOutcome("failed", "START_FAILED"), false);
    }
    if (master) this.noteDispatch(s, { queued: false, chain: true, follows: Boolean(params.follows) });
    accepted?.();
    const media = mediaResult(attachments);
    rec({ turn_id: turnId, ...media });
    return { session_id: s.meta.session_id, turn_id: turnId, ...statusFields(s.meta), leaf_id: s.meta.leaf_id, delivery: "started", ...media };
  }

  private readonly piHistoryHandoffs = new Map<string, () => boolean>();

  acceptPiHistoryHandoff(nonce: unknown) {
    if (typeof nonce !== "string" || !/^[a-f0-9]{64}$/.test(nonce)) return false;
    const receive = this.piHistoryHandoffs.get(nonce);
    if (!receive) return false;
    this.piHistoryHandoffs.delete(nonce);
    return receive();
  }

  private async withPiHistoryHandoff<T>(s: ManagedSession, instance: string, publish: () => T) {
    const nonce = randomBytes(32).toString("hex");
    const file = s.file("inbox/history-handoff.json");
    const claimed = `${file}.${nonce}.claimed`;
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = new Promise<T>((resolve, reject) => {
        timer = setTimeout(() => reject(new OpError("SESSION_BUSY")), 5_000);
        this.piHistoryHandoffs.set(nonce, () => {
          try {
            fs.renameSync(file, claimed);
            if (!s.host || s.meta.instance_id !== instance) return fail("SESSION_BUSY");
            this.pump(s);
            resolve(publish());
            return true;
          } catch (error) {
            reject(error);
            return false;
          }
        });
      });
      try {
        writeJson(file, { instance, nonce });
      } catch (error) {
        void result.catch(() => {});
        throw error;
      }
      return { value: await result, ready: `${file}.${nonce}.ready`, scratch: `${file}.${nonce}.previous.jsonl` };
    } finally {
      clearTimeout(timer);
      this.piHistoryHandoffs.delete(nonce);
      fs.rmSync(file, { force: true });
    }
  }

  private async finishPiHistoryHandoff(s: ManagedSession, handoff: { ready: string; scratch: string }) {
    try {
      const ready = await this.waitFor(s, () => fs.existsSync(handoff.ready), STEER_TIMEOUT_MS);
      this.pump(s);
      if (!ready) {
        await this.stopProcess(s, "close_pty");
        fs.rmSync(handoff.scratch, { force: true });
      }
      fs.rmSync(handoff.ready, { force: true });
      return !ready;
    } finally { s.piHistoryReturning = false; }
  }

  private unsubmittedSteerInput(s: ManagedSession, active: string): BatchInput {
    const batch = s.meta.active_batch as BatchCommit | undefined;
    if (!batch || batch.turn_id !== active || batch.independent || s.execution || s.meta.segment_transition)
      return fail("SESSION_BUSY");
    const state = this.batchState(s, batch);
    if (state.terminal || state.batch_retry_state !== "eligible" || state.first_dispatch_state !== "not_sent")
      return fail("SESSION_BUSY");
    const entries = s.entries();
    const intent = entries.find(entry => entry.customType === "mcp_turn_intent" && entry.data?.merged_batch?.batch_id === batch.batch_id);
    const user = intent && entries.find(entry => entry.parentId === intent.id && entry.message?.role === "user");
    if (!user || !intent) return fail("BATCH_HISTORY_MISSING");
    return { content: user.message.content, outbound: intent.data.batchOutboundParts, attachments: committedMedia(s.file, intent.data.attachments ?? []) };
  }

  private async commitAuthorizedSteer(s: ManagedSession, params: any, content: Content | undefined, rec: Rec,
    authorize: PromiseCommit, master?: boolean, accepted?: () => void, promoteId?: string) {
    const native = s.nativeRun;
    const active = s.meta.active_turn_id;
    const host = s.host;
    const instance = s.meta.instance_id;
    if (!active || (native ? native.turn !== active : host && !instance) || !BUSY.includes(s.meta.status) || s.steering || s.cueWaking || s.meta.member_abort_stop)
      return fail("SESSION_BUSY");
    const prior = !native && !host ? this.unsubmittedSteerInput(s, active) : undefined;
    if (!native) this.checkImmediateContext(s);
    this.gateSnapshot(s, "session_send", params);
    let seq = s.meta.turn_seq + 1;
    while (fs.existsSync(s.file(`inbox/turn_${seq}.json`)) || fs.existsSync(s.turnState(`turn_${seq}`))) seq++;
    const instructionId = promoteId ?? `turn_${seq}`;
    const envelope = s.file(`inbox/${instructionId}.json`);
    let published = false;
    let result: BatchCommit;
    let input: BatchInput | undefined;
    let handoff: { ready: string; scratch: string } | undefined;
    try {
      const dispatchMeta = content === undefined ? undefined : this.writeBusinessEnvelope(s, instructionId, content, params, master, true);
      if (content !== undefined) {
        input = this.batchInput(s, instructionId);
        syncDirectory(path.dirname(envelope));
      }
      const publish = () => {
        if (s.meta.active_turn_id !== active || !BUSY.includes(s.meta.status) || s.meta.last_turn_outcome ||
            s.meta.member_abort_stop || s.steering || s.cueWaking || s.host !== host || s.nativeRun !== native)
          return fail("SESSION_BUSY");
        return this.commitBatch(s, [...(s.meta.queue ?? [])], { active, instructionId, input, prior,
          immediate: { seq, dispatchMeta }, masterDispatch: master,
          authorize: effect => {
            const value = authorize(effect);
            published = true;
            return value;
          },
          afterPublication: () => {
            s.nativeRun = undefined;
            if (host) s.piHistoryReturning = true;
            s.cueSteer?.abort();
            this.finishExecution(s, active, "cancelled");
          },
        });
      };
      if (!host || native) result = publish();
      else {
        const commit = await this.withPiHistoryHandoff(s, instance, publish);
        result = commit.value;
        handoff = commit;
      }
    } catch (error) {
      if (!published) {
        if (content !== undefined) for (const file of [envelope, `${envelope}.tmp`]) fs.rmSync(file, { force: true });
      }
      s.piHistoryReturning = false;
      throw error;
    }
    const media = mediaResult(input?.attachments);
    const receipt = promoteId ? result.turn_id : instructionId;
    rec({ turn_id: receipt, ...media });
    accepted?.();
    let forced = false;
    try {
      const stopped = native ? await native.route.stop(native.execution, "steer") : undefined;
      if (handoff) forced = await this.finishPiHistoryHandoff(s, handoff);
      if (stopped?.state === "unknown") this.settleBatch(s, "failed", stopped.failure.code, failureForRecordedOutcome("failed", stopped.failure.code), false);
      else this.scheduleBatch(s);
    } catch {
      this.settleBatch(s, "failed", "DELIVERY_UNKNOWN", failureForRecordedOutcome("failed", "DELIVERY_UNKNOWN"), false);
    } finally { s.piHistoryReturning = false; }
    return { session_id: s.meta.session_id, turn_id: receipt, ...statusFields(s.meta), leaf_id: s.meta.leaf_id,
      ...media, ...(promoteId ? { promoted: true } : {}), ...this.steerReceipt(result, forced) };
  }

  private commitBatch(s: ManagedSession, queue: Array<{ turn_id: string }>, options: { active?: string; instructionId?: string;
    input?: BatchInput; prior?: BatchInput; cue?: (turnId: string) => CueCommit; resume?: true; masterDispatch?: boolean;
    immediate?: { seq: number; turnId?: string; dispatchMeta?: DispatchMeta; reopensClosed?: boolean; resolvesUnknown?: BatchCommit["resolves_unknown"] };
    authorize?: PromiseCommit; afterPublication?: () => void; useOriginalInput?: boolean } = {}) {
    const absorbed_turn_ids = queue.map(item => item.turn_id);
    const turn_id = options.resume ? queue[0]!.turn_id : options.active ?? options.immediate?.turnId ?? (options.immediate ? `turn_${options.immediate.seq}` : `turn_${++s.meta.turn_seq}`);
    const cue = options.cue?.(turn_id);
    const inputs = [...(options.prior ? [options.prior] : []), ...absorbed_turn_ids.map(id => this.batchInput(s, id)),
      ...(options.input ? [options.input] : [])];
    if (cue) inputs.push({ content: cueWakeContent(cue.cues, turn_id, isPiSessionSource(s.meta.source)), control: true });
    const merged = mergeInputs(inputs);
    const { projection, outbound, attachments } = merged;
    const content = options.resume || options.useOriginalInput ? inputs[0]!.content : merged.content;
    const at = Date.now();
    const transition = options.active ? s.meta.segment_transition : undefined;
    const event: SteerEvent | undefined = options.active ? { event_id: randomUUID(), turn_id, type: "steer", at,
      ...(options.instructionId ? { instruction_turn_id: options.instructionId } : {}),
      ...(transition?.segment_leaf_id ? { segment_leaf_id: transition.segment_leaf_id } : {}), absorbed_turn_ids } : undefined;
    const commit: BatchCommit = { batch_id: randomUUID(), turn_id, allocated_seq: options.immediate?.seq ?? s.meta.turn_seq, absorbed_turn_ids,
      ...(event ? { event, transition_id: transition?.transition_id } : {}), retry_attempt_id: randomUUID(),
      ...(options.resume ? { resumed_queue: true as const } : {}),
      ...(options.immediate ? { committed_input: true as const } : {}),
      ...(options.immediate?.reopensClosed ? { reopens_closed: true as const } : {}),
      ...(options.immediate?.resolvesUnknown ? { resolves_unknown: options.immediate.resolvesUnknown } : {}),
      authorization: { turn_ids: [...absorbed_turn_ids, ...(options.instructionId && options.input ? [options.instructionId] : [])], committed_at: at } };
    const media_token = attachments.length ? randomUUID() : undefined;
    this.commitHistory(s, [{ type: "custom", customType: "mcp_turn_intent", data: {
      session_id: s.meta.session_id, turn_id, content_sha256: contentSha256(content), merged_batch: commit,
      ...(attachments.length ? { attachments, media_token } : {}), dispatchProjectionParts: projection, batchOutboundParts: outbound,
      ...(cue ? { origin: "cue", cue_commit: cue } : {}),
      ...(options.immediate?.dispatchMeta ? { dispatch_meta: options.immediate.dispatchMeta } : {}),
    } }, { type: "message", message: { role: "user", content, timestamp: at, ...(media_token ? { jaxonMediaToken: media_token } : {}) } }], options.authorize);
    options.afterPublication?.();
    if (options.masterDispatch && s.meta.station) {
      if (event && options.instructionId)
        this.onActivityDispatch?.(s.meta.station, s.meta.agent, s.meta.session_id, options.instructionId, "steered");
      else this.onActivityStart?.(s.meta.station, s.meta.agent, s.meta.session_id, turn_id, "session_send");
    }
    if (s.jaxonCallers) {
      const ids = [...absorbed_turn_ids, ...(options.instructionId && options.input ? [options.instructionId] : []), ...(options.active ? [options.active] : [])];
      const groups = ids.map(id => s.jaxonCallers!.get(id));
      const callers = groups.every(group => group?.length) ? [...new Set(groups.flatMap(group => group ?? []))] : [];
      for (const id of ids) s.jaxonCallers.delete(id);
      s.jaxonCallers.set(turn_id, callers);
    }
    this.installBatch(s, commit, cue);
    if (cue) this.recordCueCommit(s, cue, commit.batch_id);
    return commit;
  }

  private commitHistory(s: ManagedSession, entries: Record<string, unknown>[], commit?: PromiseCommit) {
    const file = s.file("session.jsonl");
    let head = fs.existsSync(file) ? fs.readFileSync(file) : null;
    if (!head?.length) head = Buffer.from(JSON.stringify(SessionManager.open(file, s.dir, s.meta.workspace).getHeader()) + "\n");
    const prefix = head.subarray(0, head.lastIndexOf(0x0a) + 1);
    let parentId = s.entries().at(-1)?.id ?? null;
    const rows = entries.map(entry => {
      const row = { ...entry, parentId, id: randomUUID(), timestamp: new Date().toISOString() };
      parentId = row.id;
      return JSON.stringify(row);
    });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, Buffer.concat([prefix, Buffer.from(rows.join("\n") + "\n")]), { mode: platform.privateFileMode, flush: true });
      if (commit) commit(() => fs.renameSync(tmp, file));
      else fs.renameSync(tmp, file);
      if (commit) syncDirectory(path.dirname(file));
    } finally { fs.rmSync(tmp, { force: true }); }
    s.meta.leaf_id = parentId;
  }

  private installBatch(s: ManagedSession, commit: BatchCommit, cue?: CueCommit) {
    const absorbed = new Set(commit.absorbed_turn_ids);
    const events: SteerEvent[] = s.meta.turn_events ?? [];
    const byTurn = new Set<string>([commit.turn_id, ...Object.keys(s.meta.turn_outcomes ?? {}).slice(-32)]);
    const retained = events.filter(event => byTurn.has(event.turn_id) || !(s.meta.read_steer_events ?? []).includes(event.event_id));
    if (commit.event && !retained.some(event => event.event_id === commit.event!.event_id)) retained.push(commit.event);
    Object.assign(s.meta, { segment_transition: null, turn_seq: Math.max(s.meta.turn_seq, commit.allocated_seq), queue: (s.meta.queue ?? []).filter((item: any) => !absorbed.has(item.turn_id)), turn_events: retained });
    if (commit.reopens_closed) s.meta.explicitly_closed = false;
    if (commit.resolves_unknown && s.meta.unknown_turn?.turn_id === commit.resolves_unknown.turn_id) s.meta.unknown_turn = null;
    if (commit.resumed_queue) Object.assign(s.meta, { recovery_attempt: null, abort_resume_queue: Boolean(s.meta.queue.length) });
    s.set({ active_batch: commit, ...(!commit.independent ? { cue_group: null } : {}), batch_ack: null, active_turn_id: commit.turn_id, turn_origin: commit.independent?.origin ?? (cue ? "cue" : null), cue_hop: cue?.cue_hop ?? s.meta.cue_group?.hop ?? null,
      turn_started_at: null, turn_event_at: null, status: "running", abort_reason: null, last_turn_outcome: null,
      pending_request: null, error_code: null, last_error: null, turn_retry: { retries: null }, turn_failure: null,
      turn_error_raw: null, delivery: { turn_id: commit.turn_id, stage: "persisted" }, pending_media: undefined, pending_text: undefined });
  }

  private batchJournal(s: ManagedSession, id: string) { return s.file(`inbox/batch-${id}.json`); }

  private batchState(s: ManagedSession, batch: BatchCommit): BatchState {
    return readJson(this.batchJournal(s, batch.batch_id)) ?? { first_dispatch_state: "not_sent", batch_retry_state: "eligible", retry_dispatch_state: "not_sent" };
  }

  private saveBatchState(s: ManagedSession, batch: BatchCommit, state: BatchState) {
    writeJson(this.batchJournal(s, batch.batch_id), state, true);
  }

  private scheduleBatch(s: ManagedSession) {
    if (!s.meta.active_batch || s.meta.segment_transition || s.steering || s.cueWaking || s.batchScheduled || s.meta.member_abort_stop) return;
    const batch: BatchCommit = s.meta.active_batch;
    const state = this.batchState(s, batch);
    if (state.terminal || !(state.batch_retry_state === "eligible" && state.first_dispatch_state === "not_sent" ||
      state.batch_retry_state === "running" && state.retry_dispatch_state === "not_sent")) return;
    const done = this.admission.tryEnter(`session_batch:${s.meta.session_id}`);
    if (!done) return;
    s.batchScheduled = true;
    queueMicrotask(() => void s.run(async () => {
      if (s.meta.active_batch?.batch_id !== batch.batch_id || s.meta.segment_transition || s.meta.member_abort_stop) return;
      await this.runBatch(s, batch);
    }).catch(console.error).finally(() => {
      s.batchScheduled = false;
      try { this.scheduleBatch(s); } finally { done(); }
    }));
  }

  private authorizeBatchExecution(s: ManagedSession) {
    const native = this.nativeSelection(s);
    if (native) this.connections.native.assertEnabled(native.connection, native.kind);
    else {
      this.requirePiSession(s);
      const connection = store.snapshotConnection(s.file("preset-snapshot"));
      if (connection && this.connections.getStatus(connection) !== "active") fail("AUTH_EXPIRED");
    }
    this.gateRetrySnapshot(s);
  }

  private async runBatch(s: ManagedSession, batch: BatchCommit) {
    const state = this.batchState(s, batch);
    const retry = state.batch_retry_state === "running";
    const attempt = retry ? batch.retry_attempt_id : batch.batch_id;
    const turn = batch.turn_id;
    try {
      await s.deadlineCleanup;
      if (batch.committed_input && !batch.event && !retry && !s.execution && !s.nativeRun && s.meta.source?.switch?.state === "pending") {
        const target = s.meta.source.switch.target as SessionSource;
        const nativeBoundary = !isPiSessionSource(s.meta.source) || !isPiSessionSource(target);
        await this.runPendingSwitch(s, batch);
        if (nativeBoundary && !sameSourceFields(s.meta.source, target))
          fail(s.meta.source?.switch?.error_code ?? "BACKEND_UNAVAILABLE");
      }
      const entries = s.entries();
      const intent = entries.find(entry => entry.customType === "mcp_turn_intent" && entry.data?.merged_batch?.batch_id === batch.batch_id);
      const user = entries.find(entry => entry.parentId === intent?.id && entry.message?.role === "user");
      if (!user || !intent) fail("BATCH_HISTORY_MISSING");
      const attachments = committedMedia(s.file, intent.data.attachments ?? []);
      await this.checkSessionMedia(s, attachments);
      this.authorizeBatchExecution(s);
      const native = this.nativeSelection(s);
      if (!native) {
        if (!s.host) await this.launch(s);
        await this.confirmSourceBeforeTurn(s, "session_send", { session_id: s.meta.session_id });
        this.authorizeBatchExecution(s);
        s.privateTerminal ||= hasPrivateDispatch(user.message.content) || Boolean(attachments.length);
      }
      if (retry) state.retry_dispatch_state = "sent_or_unknown";
      else state.first_dispatch_state = "sent_or_unknown";
      this.saveBatchState(s, batch, state);
      s.lastStop = null;
      s.set({ status: "running", last_turn_outcome: null, abort_reason: null, error_code: null, last_error: null,
        turn_error_raw: null, turn_started_at: null, turn_event_at: null });
      if (native) {
        await this.deliverNative(s, native, intent.data.batchOutboundParts ?? user.message.content, () => {}, {}, undefined, turn, undefined, undefined, undefined, undefined, attempt);
      } else {
        await s.host!.type(`/jaxon-execute-batch ${batch.batch_id} ${attempt}`);
        if (!(await this.waitFor(s, () => s.meta.active_batch?.batch_id !== batch.batch_id || s.meta.batch_ack === attempt ||
          (!retry && this.batchState(s, batch).batch_retry_state !== "eligible"), ACK_TIMEOUT_MS))) {
          await this.stopProcess(s, "close_pty");
          fail("SUBMIT_NOT_ACKNOWLEDGED");
        }
      }
    } catch (error) {
      if (s.meta.active_batch?.batch_id !== batch.batch_id) return;
      const current = this.batchState(s, batch);
      if (!retry && current.batch_retry_state !== "eligible") return;
      const reason = (error as { code?: string })?.code ?? "START_FAILED";
      const code = retryCapabilityDenied(error) ? RETRY_CAPABILITY_BLOCK
        : reason === "ATTACHMENT_UNSUPPORTED" ? "ATTACHMENT_DELIVERY_FAILED" : reason;
      const failure = code === "ATTACHMENT_DELIVERY_FAILED" ? failureForReason("attachment_delivery_failed", this.currentRetries(s))
        : failureForRecordedOutcome("failed", code, this.currentRetries(s))!;
      this.settleBatch(s, "failed", code, failure, !retryCapabilityDenied(error));
    }
  }

  private settleBatch(s: ManagedSession, outcome: "completed" | "failed" | "stopped", error_code?: string, failure?: TurnFailure,
    retry = true, stop = stopReason(s.meta.abort_reason)) {
    const batch: BatchCommit = s.meta.active_batch;
    const state = this.batchState(s, batch);
    if (retry && batch.resolves_unknown?.action !== "retry" && !batch.independent && !batch.resumed_queue && !state.terminal && outcome === "failed" && state.batch_retry_state === "eligible") {
      this.finishExecution(s, batch.turn_id, "failed");
      this.saveBatchState(s, batch, { ...state, batch_retry_state: "running", retry_dispatch_state: "not_sent" });
      s.set({ status: "running", pending_request: null, abort_reason: null, last_turn_outcome: null, error_code: null, last_error: null });
      return;
    }
    const terminal = state.terminal ?? { outcome, error_code, failure, ...(outcome === "stopped" ? { stop_reason: stop } : {}) };
    this.saveBatchState(s, batch, { ...state, batch_retry_state: "consumed", retry_dispatch_state: "settled", terminal });
    this.recordOutcome(s, batch.turn_id, terminal.outcome, terminal.error_code, terminal.outcome === "stopped" ? terminal.stop_reason ?? stop : null, terminal.failure, !batch.independent);
    if (terminal.error_code === RETRY_CAPABILITY_BLOCK) {
      for (const id of batch.absorbed_turn_ids)
        if (id !== batch.turn_id) this.recordOutcome(s, id, "failed", RETRY_CAPABILITY_BLOCK, null, terminal.failure);
    }
    const group: { id: string; pending: BatchCommit[]; hop: number } | null = s.meta.cue_group ?? null;
    if (!paused(s.meta) && batch.independent && group?.pending.length && terminal.outcome === "completed") {
      const [next, ...pending] = group.pending;
      s.meta.cue_group = { ...group, pending };
      this.installBatch(s, next!);
      return;
    }
    if (batch.independent && group) {
      const skipped = failureForReason("runtime_exit", null);
      for (const unit of group.pending) {
        this.saveBatchState(s, unit, { ...this.batchState(s, unit), batch_retry_state: "consumed", retry_dispatch_state: "settled",
          terminal: { outcome: "failed", error_code: "CONTEXT_UPDATE_FAILED", failure: skipped } });
        s.meta.active_batch = unit;
        s.meta.turn_origin = unit.independent!.origin;
        this.recordOutcome(s, unit.turn_id, "failed", "CONTEXT_UPDATE_FAILED", null, skipped);
      }
    }
    s.set({ active_batch: null, cue_group: null, status: "idle", pending_request: null, last_activity: Date.now(), last_turn_outcome: terminal.outcome,
      error_code: terminal.error_code ?? null, last_error: terminal.failure?.message ?? null, turn_failure: terminal.failure ?? null,
      abort_reason: terminal.outcome === "stopped" ? terminal.stop_reason ?? stop : null,
      ...(s.meta.member_abort_stop === batch.turn_id ? { member_abort_stop: null } : {}) });
  }

  private commitCueWake(s: ManagedSession, cues: PersistedCue[]) {
    const group = randomUUID();
    const units: BatchCommit[] = [];
    const entries: Record<string, unknown>[] = [];
    const add = (origin: "context_update" | "cue", input: (id: string) => string, extra: (id: string) => Record<string, unknown>) => {
      const turn_id = `turn_${++s.meta.turn_seq}`;
      const content = input(turn_id);
      const batch: BatchCommit = { batch_id: randomUUID(), turn_id, allocated_seq: s.meta.turn_seq, retry_attempt_id: randomUUID(),
        absorbed_turn_ids: [], authorization: { turn_ids: [turn_id], committed_at: Date.now() }, independent: { origin, group, index: units.length } };
      units.push(batch);
      entries.push({ type: "custom", customType: "mcp_turn_intent", data: {
        session_id: s.meta.session_id, turn_id, origin, content_sha256: contentSha256(content), merged_batch: batch, ...extra(turn_id),
      } }, { type: "message", message: { role: "user", content, timestamp: Date.now() } });
    };
    let commit!: CueCommit;
    add("cue", id => cueWakeContent(cues, id, isPiSessionSource(s.meta.source)), id => {
      commit = { origin: "cue", turn_id: id, delivery: "woken", ...(s.meta.cue_new_pending ? { new_session: true } : {}),
        cue_hop: Math.max(0, ...cues.map(item => item.hop ?? 0)), cues };
      return { cue_commit: commit };
    });
    this.commitHistory(s, entries);
    s.meta.cue_group = { id: group, pending: units.slice(1), hop: commit.cue_hop };
    this.installBatch(s, units[0]!, units[0]!.independent?.origin === "cue" ? commit : undefined);
    this.recordCueCommit(s, commit, units.at(-1)!.batch_id);
    return commit;
  }

  private restoreCueGroup(s: ManagedSession, entries: ReturnType<ManagedSession["entries"]>) {
    const last = entries.findLast(entry => entry.data.merged_batch.independent && entry.data.cue_commit);
    if (!last) return false;
    const batch: BatchCommit = last.data.merged_batch;
    const group = batch.independent!.group;
    if (s.meta.segment_transition?.turn_id === batch.turn_id) return false;
    const units = entries.filter(entry => entry.data.merged_batch.independent?.group === group)
      .map(entry => entry.data.merged_batch as BatchCommit);
    if (s.meta.cue_group?.id !== group && (batch.allocated_seq < s.meta.turn_seq || this.batchState(s, batch).terminal)) return false;
    s.meta.instance_id = null;
    s.meta.pids = [];
    s.meta.turn_seq = Math.max(s.meta.turn_seq, batch.allocated_seq);
    const error = failureForReason("runtime_exit", null);
    for (const unit of units) {
      const terminal = this.batchState(s, unit).terminal;
      const memberStopped = unit.turn_id === s.meta.member_abort_stop;
      if (!terminal) this.saveBatchState(s, unit, { ...this.batchState(s, unit), batch_retry_state: "consumed", retry_dispatch_state: "settled",
        terminal: memberStopped ? { outcome: "stopped", stop_reason: MEMBER_ABORT }
          : { outcome: "failed", error_code: "HOST_RESTARTED", failure: error } });
      const result = this.batchState(s, unit).terminal!;
      s.meta.turn_origin = unit.independent!.origin;
      s.meta.active_batch = unit;
      this.recordOutcome(s, unit.turn_id, result.outcome, result.error_code,
        result.outcome === "stopped" ? result.stop_reason ?? "interrupt" : null, result.failure);
    }
    const final = this.batchState(s, batch).terminal!;
    s.set({ active_batch: null, cue_group: null, active_turn_id: batch.turn_id, pending_request: null, status: "idle",
      last_turn_outcome: final.outcome, abort_reason: final.stop_reason ?? null, member_abort_stop: null,
      error_code: final.error_code ?? null, last_error: final.failure?.message ?? null, turn_failure: final.failure ?? null });
    return true;
  }

  private restoreBatches(s: ManagedSession, entries: ReturnType<ManagedSession["entries"]>) {
    const batches = entries.filter(entry => !entry.data.merged_batch.independent);
    for (const entry of batches) {
      const batch: BatchCommit = entry.data.merged_batch;
      const ids = new Set(batch.absorbed_turn_ids);
      s.meta.queue = (s.meta.queue ?? []).filter((item: any) => !ids.has(item.turn_id));
      if (entry.data.cue_commit) this.recordCueCommit(s, entry.data.cue_commit, batch.batch_id);
    }
    const entry = batches.at(-1);
    if (!entry || entry !== entries.at(-1)) return false;
    const batch: BatchCommit = entry.data.merged_batch;
    const state = this.batchState(s, batch);
    const settled = s.meta.turn_outcomes?.[batch.turn_id];
    const installed = s.meta.active_batch?.batch_id === batch.batch_id;
    const boundary = s.meta.segment_transition;
    // The pre-commit marker can survive the history rename. Only a commit for this
    // exact segment consumes it; an older batch on the same turn cannot resume.
    if (boundary?.turn_id === batch.turn_id) {
      if (boundary.transition_id ? batch.transition_id !== boundary.transition_id :
        !batch.event || batch.event.at < boundary.at || batch.event.segment_leaf_id !== boundary.segment_leaf_id) return false;
    } else if (!installed && (batch.allocated_seq < s.meta.turn_seq || settled) &&
      (!batch.resolves_unknown || s.meta.unknown_turn?.turn_id !== batch.resolves_unknown.turn_id)) return false;
    const stopped = installed && stopping(s.meta.abort_reason);
    const stop = stopReason(s.meta.abort_reason);
    s.meta.instance_id = null;
    s.meta.pids = [];
    s.meta.leaf_id = s.entries().at(-1)?.id ?? s.meta.leaf_id;
    this.installBatch(s, batch, entry.data.cue_commit);
    if (state.terminal) this.settleBatch(s, state.terminal.outcome, state.terminal.error_code, state.terminal.failure);
    else if (stopped) this.settleBatch(s, "stopped", undefined, undefined, false, stop);
    else if (state.batch_retry_state === "consumed" || state.retry_dispatch_state === "settled") {
      this.settleBatch(s, "failed", "HOST_RESTARTED", failureForReason("runtime_exit", null), false);
    } else if (state.batch_retry_state === "running" && state.retry_dispatch_state !== "not_sent" ||
      state.batch_retry_state === "eligible" && state.first_dispatch_state !== "not_sent") {
      this.settleBatch(s, "failed", "HOST_RESTARTED", failureForReason("runtime_exit", null));
    }
    return true;
  }

  private async requestInterrupt(s: ManagedSession, turnId: string, reason: "interrupt" | "steer" | "member_abort") {
    if (s.meta.active_turn_id !== turnId || !BUSY.includes(s.meta.status)) return;
    if (this.expireTurnBudget(s)) return;
    if (s.meta.active_batch && stopping(reason) && !s.execution && !s.nativeRun &&
        (reason === "interrupt" || !s.host || !s.meta.batch_ack)) {
      this.settleBatch(s, "stopped", undefined, undefined, false, stopReason(reason));
      return;
    }
    this.finishExecution(s, turnId, "cancelled");
    s.set({ abort_reason: reason });
    if (s.nativeRun) {
      const active = s.nativeRun;
      await active.route.stop(active.execution, reason);
      this.pollNative(s);
      return;
    }
    if (s.meta.status === "stopping") return;
    if (reason === MEMBER_ABORT && !s.host) { this.finishMemberStop(s); return; }
    if (s.meta.status === "waiting_input") {
      await s.host!.keys(["escape"]);
      await this.waitFor(s, () => s.meta.status !== "waiting_input", REPLY_TIMEOUT_MS);
      if (s.meta.active_turn_id !== turnId || s.meta.status !== "running") {
        if (reason === MEMBER_ABORT && s.meta.pending_request) {
          await this.stopProcess(s, "close_pty");
          this.finishMemberStop(s);
        }
        return;
      }
    }
    await s.host!.keys(["escape"]);
    this.pump(s);
    if (s.meta.active_turn_id !== turnId || !BUSY.includes(s.meta.status) || s.meta.last_turn_outcome) return;
    s.set({ status: "stopping", pending_request: null, stop_deadline: Date.now() + STOP_TIMEOUT_MS });
  }

  private async settleSteer(s: ManagedSession, turnId: string, cueSignal?: AbortSignal) {
    const segment: NonNullable<ManagedSession["steering"]> = { turnId, transitionId: randomUUID(), boundary: false };
    const memberStopping = s.meta.member_abort_stop === turnId;
    s.steering = segment;
    try {
      if (s.meta.active_turn_id === turnId && BUSY.includes(s.meta.status) && !s.meta.last_turn_outcome) {
        if (memberStopping) await this.requestInterrupt(s, turnId, MEMBER_ABORT);
        else if (!s.host && !s.nativeRun && s.meta.active_batch) this.steerBoundary(s);
        else if (cueSignal && !s.nativeRun && s.meta.status === "running") await this.stopAtCueBoundary(s, turnId, cueSignal);
        else await this.requestInterrupt(s, turnId, "steer");
      }
      const settled = await this.waitFor(s, () => segment.boundary || s.meta.active_turn_id !== turnId || !BUSY.includes(s.meta.status), STEER_TIMEOUT_MS);
      if (!settled) {
        await this.stopProcess(s, "close_pty");
        s.meta.instance_id = null;
        if (memberStopping) this.finishMemberStop(s);
        else this.steerBoundary(s);
      }
      return { continuing: segment.boundary, forced: !settled };
    } catch (error) {
      s.steering = undefined;
      throw error;
    }
  }

  private steerBoundary(s: ManagedSession, segmentLeaf?: string) {
    if (!s.steering) return;
    s.steering.boundary = true;
    s.set({ segment_transition: { turn_id: s.steering.turnId, transition_id: s.steering.transitionId, segment_leaf_id: segmentLeaf, at: Date.now() },
      status: "running", pending_request: null, stop_deadline: null });
  }

  private async steer(s: ManagedSession, params: any, content: Content, rec: Rec, options: { master?: boolean; accepted?: () => void; jaxonBind?: (id: string) => void } = {}) {
    this.gateSnapshot(s, "session_send", params);
    const queue = [...(s.meta.queue ?? [])];
    const instructionId = `turn_${++s.meta.turn_seq}`;
    options.jaxonBind?.(instructionId);
    this.writeBusinessEnvelope(s, instructionId, content, params, options.master);
    const input = this.batchInput(s, instructionId);
    const active = s.meta.active_turn_id;
    const { continuing, forced } = await this.settleSteer(s, active);
    try {
      const commit = await this.commitSteer(s, queue, { active: continuing ? active : undefined, instructionId, input, masterDispatch: options.master });
      options.accepted?.();
      const receiptId = commit.event ? instructionId : commit.turn_id;
      rec({ turn_id: receiptId, ...mediaResult(input.attachments) });
      return { turn_id: receiptId, ...statusFields(s.meta), leaf_id: s.meta.leaf_id,
        ...mediaResult(input.attachments), ...this.steerReceipt(commit, forced) };
    } finally { this.releaseSteer(s); }
  }

  private async promoteTurn(s: ManagedSession, turnId: string, rec: Rec, options: { accepted?: () => void; commit?: PromiseCommit }) {
    if (paused(s.meta) || resumingQueue(s.meta)) fail("SESSION_BUSY");
    if (s.meta.active_turn_id === turnId && BUSY.includes(s.meta.status)) {
      options.commit?.(() => undefined);
      rec({ turn_id: turnId });
      return { session_id: s.meta.session_id, turn_id: turnId, ...statusFields(s.meta), leaf_id: s.meta.leaf_id,
        delivery: "started", promoted: false };
    }
    const queue = [...(s.meta.queue ?? [])];
    if (!queue.some(item => item.turn_id === turnId)) fail("INVALID_ARGUMENT", "", { turn_id: turnId, reason: "turn_not_found" });
    if (options.commit) {
      if (s.nativeRun || BUSY.includes(s.meta.status)) return this.commitAuthorizedSteer(s, { session_id: s.meta.session_id, promote_turn_id: turnId }, undefined,
        rec, options.commit, true, options.accepted);
      if (s.steering || s.cueWaking || !["idle", "closed", "failed"].includes(s.meta.status)) return fail("SESSION_BUSY");
      if (s.meta.error_code === "DELIVERY_UNKNOWN") return fail("DELIVERY_UNKNOWN", "", { turn_id: s.meta.unknown_turn?.turn_id });
      this.checkImmediateContext(s);
      const params = { session_id: s.meta.session_id, promote_turn_id: turnId };
      const reopening = s.meta.status !== "idle";
      if (reopening) this.gatePreset(s.meta.agent, "session_send", params);
      const release = reopening && s.meta.station ? await this.admitCueWake?.(s.meta.station, s.meta.agent, s.meta.session_id, true) : undefined;
      let commit!: BatchCommit;
      const publish = (draft: ManagedSession, authorize?: PromiseCommit, handingOff = false) => {
        this.gateSnapshot(draft, "session_send", params);
        let seq = draft.meta.turn_seq + 1;
        while (fs.existsSync(draft.file(`inbox/turn_${seq}.json`)) || fs.existsSync(draft.turnState(`turn_${seq}`))) seq++;
        commit = this.commitBatch(draft, queue, { instructionId: turnId, immediate: { seq, reopensClosed: draft.meta.explicitly_closed === true }, authorize,
          afterPublication: handingOff ? () => { s.piHistoryReturning = true; } : undefined });
      };
      try {
        if (s.archive) await s.restore(undefined, { prepare: dir => {
          const draft = new ManagedSession(dir, structuredClone(s.meta), () => {});
          publish(draft);
          return draft.meta;
        }, commit: options.commit });
        else if (reopening && s.host) {
          const instance = s.meta.instance_id;
          if (!instance) return fail("SESSION_BUSY");
          const handoff = await this.withPiHistoryHandoff(s, instance, () => {
            if (BUSY.includes(s.meta.status) || paused(s.meta) || s.meta.error_code === "DELIVERY_UNKNOWN") return fail("SESSION_BUSY");
            publish(s, options.commit, true);
          });
          try {
            if (!(await this.finishPiHistoryHandoff(s, handoff))) await this.stopProcess(s, "close_pty");
          } catch {
            this.settleBatch(s, "failed", "START_FAILED", failureForRecordedOutcome("failed", "START_FAILED"), false);
          }
        } else publish(s, options.commit);
      } finally { s.piHistoryReturning = false; release?.(); }
      this.scheduleBatch(s);
      options.accepted?.();
      rec({ turn_id: commit.turn_id });
      return { session_id: s.meta.session_id, turn_id: commit.turn_id, ...statusFields(s.meta), leaf_id: s.meta.leaf_id,
        promoted: true, ...this.steerReceipt(commit, false) };
    }
    const active = s.meta.active_turn_id;
    const { continuing, forced } = BUSY.includes(s.meta.status) ? await this.settleSteer(s, active) : { continuing: false, forced: false };
    try {
      const commit = await this.commitSteer(s, queue, { active: continuing ? active : undefined, instructionId: turnId });
      options.accepted?.();
      rec({ turn_id: commit.turn_id });
      return { session_id: s.meta.session_id, turn_id: commit.turn_id, ...statusFields(s.meta), leaf_id: s.meta.leaf_id,
        promoted: true, ...this.steerReceipt(commit, forced) };
    } finally { this.releaseSteer(s); }
  }

  private steerReceipt(commit: BatchCommit, forced: boolean) {
    return commit.event ? { delivery: "steered" as const, active_turn_id: commit.turn_id,
      steer_event_id: commit.event.event_id, absorbed_turn_ids: commit.absorbed_turn_ids, ...(forced ? { steer_forced: true } : {}) }
      : { delivery: "started" as const };
  }

  private releaseSteer(s: ManagedSession) {
    const boundary = s.steering?.boundary;
    s.steering = undefined;
    if (s.meta.active_batch && !s.meta.segment_transition) { this.scheduleBatch(s); return; }
    if (!boundary || s.meta.status === "failed") { this.scheduleDrain(s); return; }
    s.set({ status: "idle", active_batch: null, active_turn_id: s.meta.segment_transition?.turn_id ?? s.meta.active_turn_id,
      ...(!s.meta.queue?.length ? { segment_transition: null } : {}),
      last_turn_outcome: null, pending_request: null, abort_reason: null });
  }

  private async commitSteer(s: ManagedSession, queue: any[], options: { active?: string; instructionId?: string;
    input?: BatchInput; cue?: (turnId: string) => CueCommit; masterDispatch?: boolean }) {
    if (s.meta.station && !this.nativeSelection(s)) {
      const existingBatch = s.meta.active_batch;
      s.meta.active_batch = null;
      s.meta.status = "idle";
      try { await this.withDispatchActivity(s, options.masterDispatch, () => this.alignContext(s)); }
      finally { s.meta.active_batch = existingBatch; }
    }
    await this.stopProcess(s);
    if (paused(s.meta)) fail("SESSION_BUSY");
    return this.commitBatch(s, queue, options);
  }

  private cueExhaustion(s: ManagedSession): Omit<CueSkip, "target" | "session_id"> | undefined {
    const facts = this.cueFacts(s.meta.session_id, true);
    if (cueContextExhausted(facts)) return { reason: "context_exhausted", detail: cueExhaustedDetail(facts) };
  }

  cueHop(sessionId: string): number {
    // A committed [NEW] recipient may issue its first tool call before the daemon's flush watcher
    // clears cue_new_pending. Member identity was already authenticated by OperationsCore.
    const s = this.get(sessionId, true);
    const turnId = s.meta.active_turn_id;
    if (!turnId || s.meta.turn_origin !== "cue" || s.meta.last_turn_outcome) return 0;
    const hop = s.meta.cue_hop ?? readJson(s.turnState(turnId))?.cue_hop;
    return Number.isInteger(hop) && hop >= 0 ? hop + 1 : 1;
  }

  cueClosedFailure(sessionId: string): CueRefusal | undefined {
    const meta = this.sessions.get(sessionId)?.meta;
    if (!meta || publicStatus(meta) !== "closed" || !["failed", "not_delivered"].includes(meta.last_turn_outcome) ||
        !(meta.error_code || meta.last_error)) return;
    return { reason: "not_runnable", ...(meta.error_code ? { error_code: meta.error_code } : {}) };
  }

  private cueNotRunnable(s: ManagedSession): CueRefusal | undefined {
    const m = s.meta;
    if (m.status === "failed" || m.error_code === "DELIVERY_UNKNOWN" || (m.status === "closed" &&
        (m.error_code || ["failed", "not_delivered"].includes(m.last_turn_outcome))))
      return { reason: "not_runnable", ...(m.error_code ? { error_code: m.error_code } : {}) };
  }

  private cueBlocked(s: ManagedSession): CueRefusal | undefined {
    const m = s.meta;
    if (paused(m) || resumingQueue(m) || this.admission.closed || this.cueWakePaused?.() || ["waiting_input", "stopping"].includes(m.status) ||
        (m.status === "starting" && !s.cueWaking))
      return { reason: "blocked" };
  }

  triggerCueWake(sessionId: string, cue: Cue, cyclic: boolean,
    target: { target: string; agent: string; session_id: string },
    options: { reservation: CoordinationReservation; newSession?: boolean; skipPendingBarrier?: boolean; onStage?: () => void }): { waits: boolean; result: Promise<CueResult> } {
    const s = this.get(sessionId, true);
    const immediate = (result: CueResult) => ({ waits: false, result: Promise.resolve(result) });
    const { reservation } = options;
    if (s.meta.status === "closed" && !s.meta.cue_new_pending && !this.hasHistory(sessionId)) return immediate({ reason: "not_found" });
    const closedFailure = this.cueClosedFailure(sessionId);
    if (closedFailure) return immediate(closedFailure);
    if ((cue.hop ?? 0) >= reservation.settings.cue_hop_limit) return immediate({ reason: "hop_limit" });
    const exhausted = this.cueExhaustion(s);
    if (exhausted) return immediate(exhausted);
    const notRunnable = this.cueNotRunnable(s);
    if (notRunnable) return immediate(notRunnable);
    const blocked = this.cueBlocked(s);
    if (blocked) return immediate(blocked);
    if (cyclic || s.cueSteer?.signal.aborted) return immediate({ reason: "blocked" });
    if (reservation.settings.cue_permission === "active_only" && !["running", "idle"].includes(s.meta.status))
      return immediate({ reason: "blocked" });
    const queuedAtBoundary = (s.meta.status === "idle" || s.meta.turn_origin === "context_update" ||
      s.drainScheduled && !s.meta.active_batch)
      ? (s.meta.queue ?? []).filter((item: any) => item.master !== false).map((item: any) => item.turn_id as string) : [];
    const existing = s.cueBatch;
    if ((existing && existing.reservation.version !== reservation.version) || s.meta.cue_group ||
        (BUSY.includes(s.meta.status) && s.meta.turn_origin === "cue" && !s.meta.last_turn_outcome))
      return immediate({ reason: "reentrant" });
    if (existing && !existing.cues.has(cue.from.session_id) && existing.cues.size >= MAX_STAGED_CUES_PER_TURN)
      return immediate({ reason: "blocked", detail: { limit: MAX_STAGED_CUES_PER_TURN } });
    if (s.cueWaking && !existing) return immediate({ reason: "reentrant" });
    if (queuedAtBoundary.length && reservation.settings.coordination_priority === "master_first") return immediate({ reason: "priority" });
    if (existing) {
      let resolve!: (result: CueResult) => void;
      const result = new Promise<CueResult>(done => { resolve = done; });
      const previous = existing.cues.get(cue.from.session_id);
      existing.cues.set(cue.from.session_id, {
        cue, target, newSession: previous?.newSession || options.newSession, resolve,
      });
      previous?.resolve({ reason: "superseded" });
      return { waits: true, result };
    }
    const cues = new Map<string, CueBatchEntry>();
    let resolve!: (result: CueResult) => void;
    const result = new Promise<CueResult>(done => { resolve = done; });
    cues.set(cue.from.session_id, { cue, target, newSession: options.newSession, resolve });
    s.cueBatch = { cues, reservation };
    // Each caller owns a deferred. The shared turn only supplies the delivery facts; replacement
    // resolves the old caller as superseded instead of accidentally resolving it as delivered.
    void this.wakeCue(s, cues, options, queuedAtBoundary).then(status => {
      for (const entry of cues.values()) entry.resolve("delivery" in status
        ? { ...status, ...(entry.newSession !== undefined ? { new_session: entry.newSession } : {}) } : status);
    }).catch(error => {
      for (const entry of cues.values()) entry.resolve({ reason: "blocked", error_code: error?.code ?? "START_FAILED" });
    });
    return { waits: true, result };
  }

  private async stopAtCueBoundary(s: ManagedSession, turnId: string, signal: AbortSignal) {
    if (s.meta.status === "stopping") {
      await this.waitFor(s, () => signal.aborted || s.meta.status !== "stopping", STEER_TIMEOUT_MS);
      return !signal.aborted && s.meta.status === "idle";
    }
    if (s.nativeRun) {
      await this.requestInterrupt(s, turnId, "steer");
      return !signal.aborted && s.meta.status === "idle";
    }
    if (!s.host || s.meta.status !== "running") return false;
    const file = s.file('inbox/cue-steer.json');
    const previous = s.meta.abort_reason;
    s.set({ abort_reason: "steer" });
    try {
      writeJson(file, { instance_id: s.meta.instance_id, turn_id: turnId });
      const deadline = Date.now() + STEER_TIMEOUT_MS;
      while (!signal.aborted && !this.admission.closed && !this.cueWakePaused?.() &&
          s.meta.active_turn_id === turnId && s.meta.status === "running" && !s.steering?.boundary && Date.now() < deadline) {
        await sleep(100);
        this.pump(s);
        if (s.host?.closed) await this.refresh(s);
      }
      this.syncDisk(s);
      return !signal.aborted && s.meta.active_turn_id === turnId && (s.meta.status === "idle" || Boolean(s.steering?.boundary));
    } finally {
      fs.rmSync(file, { force: true });
      if (s.meta.active_turn_id === turnId && !s.meta.last_turn_outcome && s.meta.abort_reason === "steer") s.set({ abort_reason: previous });
    }
  }

  private async wakeCue(s: ManagedSession, cues: Map<string, CueBatchEntry>,
    options: { reservation: CoordinationReservation; skipPendingBarrier?: boolean; onStage?: () => void }, queuedAtBoundary: string[]): Promise<CueResult> {
    s.cueWaking = true;
    const controller = new AbortController();
    s.cueSteer = controller;
    try {
      return await s.run(async (): Promise<CueResult> => {
        const ref: StationRef = s.meta.station;
        const params = { session_id: s.meta.session_id };
        const blocked = (error_code?: string): CueRefusal => ({ reason: "blocked", ...(error_code ? { error_code } : {}) });
        const done = this.admission.tryEnter(`cue_wake:${params.session_id}`);
        if (!done) return blocked();
        let release: (() => void) | undefined;
        let steeredTurnId: string | undefined;
        let reopening = false;
        const delivery = (turn_id: string): CueResult => steeredTurnId
          ? { delivery: "steered", turn_id, steered_turn_id: steeredTurnId } : { delivery: "woken", turn_id };
        try {
          await this.refresh(s);
          const closedFailure = this.cueClosedFailure(s.meta.session_id);
          if (closedFailure) return closedFailure;
          if (paused(s.meta) || resumingQueue(s.meta)) return blocked();
          await this.applyNativeBoundarySwitch(s);
          const native = this.nativeSelection(s);
          if (!native) this.requirePiSession(s);
          const exhausted = this.cueExhaustion(s);
          if (exhausted) return exhausted;
          if (controller.signal.aborted) return blocked();
          const refusal = this.cueNotRunnable(s) ?? this.cueBlocked(s);
          if (refusal) return refusal;
          if (queuedAtBoundary.some(id => s.lastAutoAdvance.includes(id))) return { reason: "priority" };
          const busy = s.meta.status === "running";
          const boundaryQueue = !busy ? [...(s.meta.queue ?? [])] : [];
          if (boundaryQueue.length) {
            if (!boundaryQueue.some(item => item.master !== false)) return blocked();
            if (options.reservation.settings.coordination_priority === "master_first") return { reason: "priority" };
          }
          if (busy && this.needsPromptUpgrade(s)) return blocked();
          const interrupted = busy ? s.meta.active_turn_id : undefined;
          if (busy && !interrupted) return blocked();
          reopening = s.meta.status === "closed";
          if (options.reservation.settings.cue_permission === "active_only" && !["running", "idle"].includes(s.meta.status)) return blocked();
          release = await this.admitCueWake?.(ref, s.meta.agent, params.session_id, reopening, options.skipPendingBarrier);
          if (reopening) this.gatePreset(s.meta.agent, "session_send", params);
          if (reopening) await s.restore(controller.signal);
          if (!busy && s.meta.source?.switch?.state === "pending") await this.runPendingSwitch(s);
          this.gateSnapshot(s, "session_send", params);
          if (interrupted) {
            const queue = [...(s.meta.queue ?? [])];
            options.onStage?.();
            s.cueBatch = undefined;
            const batch: PersistedCue[] = [...cues.values()].map(entry => ({ ...entry.cue, to: entry.target,
              ...(entry.newSession !== undefined ? { new_session: entry.newSession } : {}) }));
            try {
              const { continuing } = await this.settleSteer(s, interrupted, controller.signal);
              if (controller.signal.aborted) return blocked();
              if (continuing) steeredTurnId = interrupted;
              const instructionId = `turn_${++s.meta.turn_seq}`;
              const commit = await this.commitSteer(s, queue, { active: steeredTurnId, instructionId, cue: turn_id => ({
                origin: "cue", turn_id, delivery: steeredTurnId ? "steered" : "woken",
                ...(steeredTurnId ? { steered_turn_id: steeredTurnId } : {}),
                cue_hop: Math.max(...batch.map(item => item.hop ?? 0)), cues: batch,
              }) });
              return delivery(commit.turn_id);
            } finally { this.releaseSteer(s); }
          }
          if (!native) await this.upgradePromptAtBoundary(s);
          if (!native && !s.host) {
            s.set({ cue_starting: true });
            await this.launch(s);
          }
          if (!native) await this.confirmSourceBeforeTurn(s, "session_send", params);
          if (controller.signal.aborted) return blocked();
          options.onStage?.();
          s.cueBatch = undefined;
          if (!native) {
            s.meta.status = "idle";
            await this.alignContext(s);
          }
          if (controller.signal.aborted) return blocked();
          await this.stopProcess(s);
          const batch: PersistedCue[] = [...cues.values()].map(entry => ({ ...entry.cue, to: entry.target,
            ...(entry.newSession !== undefined ? { new_session: entry.newSession } : {}) }));
          if (paused(s.meta)) return blocked();
          let turnId: string;
          if (boundaryQueue.length) {
            turnId = this.commitBatch(s, boundaryQueue, { cue: turn_id => ({ origin: "cue", turn_id, delivery: "woken",
              cue_hop: Math.max(...batch.map(item => item.hop ?? 0)), cues: batch }) }).turn_id;
          } else turnId = this.commitCueWake(s, batch).turn_id;
          s.set({ cue_starting: false, explicitly_closed: false });
          return delivery(turnId);
        } catch (error) {
          const code = (error as { code?: string })?.code ?? "START_FAILED";
          return s.meta.status === "failed" ? { reason: "not_runnable", error_code: code } : blocked(code);
        } finally {
          try {
            if (s.meta.cue_starting) {
              if (reopening && s.meta.status !== "failed") {
                await this.stopProcess(s).catch(console.error);
                s.set({ cue_starting: false, status: "closed", instance_id: null });
              } else {
                s.set({ cue_starting: false, ...(s.meta.status === "starting" && s.ready && s.host ? { status: "idle" } : {}) });
              }
            }
          } finally {
            try { release?.(); }
            finally { done(); }
          }
        }
      });
    } finally {
      s.cueBatch = undefined;
      s.cueSteer = undefined;
      s.cueWaking = false;
      this.scheduleBatch(s);
      this.scheduleCompaction(s);
      this.scheduleDrain(s);
    }
  }

  /** Starts a new turn; handles busy rejection, wake-up and explicit DELIVERY_UNKNOWN resolution. */
  private async deliver(s: ManagedSession, content: Content, resolve: { turn_id: string; action: "retry" | "abandon" } | undefined,
    rec: Rec, operation: string, originalParams: unknown, started?: () => void, validateMembership?: () => void, queuedId?: string,
    dispatch?: { master?: boolean; follows?: boolean }, accepted?: () => void) {
    if (s.archive) await s.restore();
    await this.refresh(s);
    if (paused(s.meta)) fail("SESSION_BUSY");
    if (validateMembership) {
      try { validateMembership(); }
      catch (e) { s.set({ status: "closed" }); throw e; }
    }
    if (BUSY.includes(s.meta.status)) fail("SESSION_BUSY", publicStatus(s.meta));
    await this.applyNativeBoundarySwitch(s);
    const records = queuedId ? readJson(s.file(`inbox/${queuedId}.json`))?.attachments ?? [] : recordsFor(originalParams);
    const activityStart = dispatch?.master && !queuedId && (operation === "session_start" || operation === "session_send")
      ? operation : undefined;
    const native = this.nativeSelection(s);
    if (native) {
      await this.checkSessionMedia(s, records);
      if (s.meta.error_code === "DELIVERY_UNKNOWN") return fail("DELIVERY_UNKNOWN", "", { turn_id: s.meta.unknown_turn?.turn_id });
      return this.deliverNative(s, native, content, rec, originalParams, started, queuedId, dispatch, accepted, validateMembership, activityStart);
    }
    const hadHost = Boolean(s.host);
    const priorStatus = s.meta.status;
    const prior = { last_turn_outcome: s.meta.last_turn_outcome ?? null, error_code: s.meta.error_code ?? null,
      last_error: s.meta.last_error ?? null, abort_reason: s.meta.abort_reason ?? null, delivery: s.meta.delivery ?? null };
    let assignedTurn: string | undefined = queuedId;
    try {
      // A switch that became due at this boundary runs before the turn that is about to start.
      this.requirePiSession(s);
      if (s.meta.source?.switch?.state === "pending") await this.runPendingSwitch(s);
      await this.checkSessionMedia(s, records);
      this.gateSnapshot(s, operation, originalParams);
      await this.upgradePromptAtBoundary(s);
      if (s.meta.error_code === "DELIVERY_UNKNOWN") {
        const unknown = s.meta.unknown_turn.turn_id;
        if (resolve?.turn_id !== unknown) fail("DELIVERY_UNKNOWN", `resolve turn ${unknown} with resolve_unknown_turn first`);
        if (resolve!.action === "retry") {
          const attachments: AttachmentRecord[] = readJson(s.file(`inbox/${unknown}.json`))?.attachments ?? [];
          await this.checkSessionMedia(s, attachments);
        }
        s.set({ error_code: null, unknown_turn: null, last_error: null });
        if (resolve!.action === "retry") {
          writeJson(s.turnState(unknown), { ...readJson(s.turnState(unknown)), state: "staged", updated_at: Date.now() });
          if (!s.host) await this.launch(s, started);
          await this.alignContext(s);
          rec({ turn_id: unknown });
          assignedTurn = unknown;
          accepted?.();
          await this.submit(s, unknown, started);
          return unknown;
        }
        writeJson(s.turnState(unknown), { state: "abandoned", updated_at: Date.now() });
      }
      if (!s.host) await this.launch(s, started);
      // A recorded switch is confirmed on the new source before the first input is delivered (§16.14.4).
      await this.confirmSourceBeforeTurn(s, operation, originalParams);
      this.gateRetrySnapshot(s);
      await this.alignContext(s);
    } catch (error) {
      // A queued turn already has an ID and is settled by its owner. An unassigned rejection
      // restores the previous projection without creating a turn or rewriting its outcome.
      await this.rejectedDelivery(s, error, { hadHost, priorStatus, prior, queued: Boolean(queuedId), turnId: assignedTurn });
      throw error;
    }
    const turnId = queuedId ?? `turn_${++s.meta.turn_seq}`;
    const dispatchMeta = queuedId ? undefined : this.writeBusinessEnvelope(s, turnId, content, originalParams, dispatch?.master);
    writeJson(s.turnState(turnId), { ...(queuedId ? readJson(s.turnState(turnId)) : { topic_input: this.topicUserInput(content, dispatchMeta), activity_start: activityStart }), state: "staged", updated_at: Date.now() });
    if (!queuedId && (s.meta.pending_media || s.meta.pending_text)) s.set({ pending_media: undefined, pending_text: undefined });
    rec({ turn_id: turnId, ...mediaResult(records) });
    accepted?.();
    await this.submit(s, turnId, started);
    if (dispatch?.master && s.meta.turn_outcomes?.[turnId]?.outcome !== "not_delivered")
      this.noteDispatch(s, { queued: false, chain: !queuedId, follows: dispatch.follows });
    return turnId;
  }

  /** The MCP equivalent of the Pi member extension, launched by the ACP host. */
  private nativeMemberMcp(s: ManagedSession): NativeMcpServer[] | undefined {
    if (!s.meta.station) return undefined;
    const tokenFile = s.file("native-member-token");
    const stored = fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, "utf8").trim() : "";
    const hash = s.meta.station.member_token_sha256;
    let token = stored !== "" && typeof hash === "string" && tokenHash(stored).toString("hex") === hash ? stored : "";
    if (token === "") {
      token = randomBytes(32).toString("base64url");
      fs.writeFileSync(tokenFile, token, { mode: 0o600, flush: true });
      s.set({ station: { ...s.meta.station, member_token_sha256: tokenHash(token).toString("hex") } });
    }
    if (!s.meta.instance_id) s.set({ instance_id: `inst_${randomUUID().slice(0, 8)}` });
    return [{
      name: "jaxon-station-member",
      command: process.execPath,
      args: [path.join(CODE_ROOT, "dist/stations/station-member-mcp.entry.js")],
      env: {
        MCP_DAEMON_SOCKET: daemonSocketPath(),
        MCP_SESSION_ID: s.meta.session_id,
        MCP_INSTANCE_ID: s.meta.instance_id!,
        MCP_MEMBER_TOKEN: token,
        MCP_STATION_MEMBER_LANGUAGE: stationMemberLanguage(),
      },
    }];
  }

  private appendNativeHistory(s: ManagedSession, entries: Record<string, unknown>[]) {
    let parentId = s.meta.leaf_id;
    const rows = entries.map(entry => {
      const row = { ...entry, parentId, id: randomUUID(), timestamp: new Date().toISOString() };
      parentId = row.id;
      return JSON.stringify(row);
    });
    fs.appendFileSync(s.file("session.jsonl"), rows.join("\n") + "\n", { mode: platform.privateFileMode, flush: true });
    return parentId;
  }

  private async deliverNative(s: ManagedSession, native: NonNullable<ReturnType<SessionSupervisor["nativeSelection"]>>,
    content: Content, rec: Rec, params: unknown, started?: () => void, existing?: string,
    dispatch?: { master?: boolean; follows?: boolean }, accepted?: () => void, validate?: () => unknown, activityStart?: ActivityStartOp, batchAttempt?: string) {
    this.gateRetrySnapshot(s);
    const seq = s.meta.turn_seq + 1;
    const turn = existing ?? `turn_${seq}`;
    const previousStatus = s.meta.status;
    const { connection, kind, source } = native;
    const failure = (code: string, details: Record<string, unknown> = {}) => new OpError(code, code, {
      connection_id: connection, console_url: `${this.connections.consoleUrl}/connections?connection=${encodeURIComponent(connection)}#${encodeURIComponent(connection)}`, ...details,
    });
    const text = typeof content === "string" ? content : content.map(part => {
      if (part.type !== "text") throw failure("BACKEND_PROTOCOL_UNSUPPORTED", { outcome: "not_executed" });
      return part.text;
    }).join("\n");
    let staged = false;
    const stage = () => {
      if (staged) return;
      staged = true;
      if (!existing) {
        s.meta.turn_seq = seq;
        const meta = this.writeBusinessEnvelope(s, turn, content, params, dispatch?.master);
        writeJson(s.turnState(turn), { state: "staged", topic_input: this.topicUserInput(content, meta), updated_at: Date.now() });
      }
      s.set({ status: "starting", active_turn_id: turn, delivery: { turn_id: turn, stage: "sent_to_terminal" },
        turn_started_at: null, turn_event_at: null, last_turn_outcome: null, error_code: null, last_error: null,
        turn_retry: { retries: null }, turn_failure: null, abort_reason: null, turn_origin: batchAttempt ? s.meta.turn_origin : readJson(s.turnState(turn))?.origin ?? null });
    };
    const bound = s.meta.native_backend;
    if (bound && (bound.connection !== connection || bound.kind !== kind)) throw failure("BACKEND_SESSION_MISMATCH", { outcome: "not_executed" });
    try {
      const { route, handle } = await this.connections.native.dispatch(connection, kind, async (view, current, revoke) => {
        const executable = view.native_cli.resolved_executable_path;
        if (!executable) throw failure("BACKEND_UNAVAILABLE", { outcome: "not_executed" });
        const route = createConnectionAdapter({ kind, executable, workingDirectory: s.meta.workspace, journalDirectory: s.file("native-journal"),
          admission: {
            observe: observation => {
              if (!observation.route_verified) revoke("route_unverified", "BACKEND_ROUTE_UNVERIFIED");
              else if (observation.state === "signed_out") revoke("sign_in_required", "NEEDS_HUMAN_AUTH");
            },
            commit: resolved => {
              const refuse = (reason_code: string) => ({ code: "BACKEND_UNAVAILABLE", phase: "routing", outcome: "not_executed", reason_code } as const);
              if (!current() || resolved.executable !== executable || resolved.cli_version !== view.native_cli.cli_version)
                return refuse("connection_admission_changed");
              try { this.gateRetrySnapshot(s); }
              catch { return refuse("harness_retry_capability"); }
              try { if (validate?.() === false) return refuse("dispatch_membership_changed"); }
              catch { return refuse("dispatch_membership_changed"); }
              stage();
              this.beginExecution(s, turn);
              return null;
            },
          },
        });
        const model = view.model_id === undefined ? source.model :
          view.model_id && nativeModelCatalog.selectable(kind, view.model_id) ? view.model_id : undefined;
        const memberMcp = this.nativeMemberMcp(s);
        const request: SendRequest = {
          jaxon_session_id: s.meta.session_id, turn_id: batchAttempt ?? turn, client_request_id: `${s.meta.session_id}:${batchAttempt ?? turn}`,
          input: text, working_directory: s.meta.workspace, ...(model ? { model } : {}),
          ...(memberMcp ? { mcpServers: memberMcp } : {}),
          ...(s.meta.station && (kind === "claude_code" || kind === "antigravity")
            ? { freezeSystemPrompt: () => this.nativeMemberSystemPrompt(s) } : {}),
          ...(source.thinking ? { thinking: source.thinking } : {}),
        };
        const handle = bound?.backend_session_id ? await route.resume({ ...request, backend_session_id: bound.backend_session_id }) : await route.send(request);
        return { route, handle };
      });
      if (s.meta.active_turn_id === turn && s.meta.error_code === TURN_DEADLINE_EXCEEDED) {
        if (handle.accepted) void route.stop(handle.execution_id, "deadline").catch(() => {});
        return turn;
      }
      if (!handle.accepted) {
        if (handle.failure?.outcome === "unknown") {
          stage();
          if (!batchAttempt) this.markUnknown(s, turn, handle.failure.code);
          throw failure("DELIVERY_UNKNOWN", { turn_id: turn });
        }
        if (handle.failure?.reason_code === "harness_retry_capability")
          fail("BACKEND_UNAVAILABLE", "", { reason: "harness_retry_capability", blocker: RETRY_CAPABILITY_BLOCK });
        throw failure(handle.failure?.code ?? "BACKEND_UNAVAILABLE", { outcome: "not_executed", reason_code: handle.failure?.reason_code });
      }
      stage();
      s.nativeRun = { route, execution: handle.execution_id, turn };
      s.set({ native_backend: { kind, connection, execution_id: handle.execution_id,
        backend_session_id: handle.backend_session_id ?? bound?.backend_session_id } });
      if (batchAttempt) { this.pollNative(s); return turn; }
      const envelope = readJson(s.file(`inbox/${turn}.json`));
      const intent = { turn_id: turn, content_sha256: contentSha256(content), ...(envelope?.origin ? { origin: envelope.origin } : {}),
        ...(envelope?.cue_commit ? { cue_commit: envelope.cue_commit } : {}), ...(envelope?.dispatch_meta ? { dispatch_meta: envelope.dispatch_meta } : {}) };
      const leaf = this.appendNativeHistory(s, [{ type: "custom", customType: "mcp_turn_intent", data: intent },
        { type: "message", message: { role: "user", content, timestamp: Date.now() } }]);
      s.set({ status: "running", leaf_id: leaf, delivery: { turn_id: turn, stage: "persisted" },
        source: { ...s.meta.source, confirmed: true } });
      if (activityStart) this.committedDispatchActivity(s, turn, activityStart);
      rec({ turn_id: turn });
      accepted?.();
      started?.();
      if (dispatch?.master) this.noteDispatch(s, { queued: false, chain: !existing, follows: dispatch.follows });
      this.pollNative(s);
      return turn;
    } catch (error) {
      if (batchAttempt) throw error;
      if (s.nativeRun && s.meta.status === "starting") this.markUnknown(s, turn, "BACKEND_RESULT_UNKNOWN");
      if (staged && s.meta.error_code !== "DELIVERY_UNKNOWN" && !s.nativeRun) {
        const code = (error as { code?: string }).code ?? "BACKEND_UNAVAILABLE";
        if (!existing) this.recordOutcome(s, turn, "not_delivered", code, null, this.deliveryFailure(error));
        else this.finishExecution(s, turn, "not_delivered");
        s.set({ status: previousStatus, delivery: null, last_turn_outcome: "not_delivered", error_code: code });
      }
      throw error;
    }
  }

  private pollNative(s: ManagedSession) {
    if (this.expireTurnBudget(s)) return;
    const active = s.nativeRun;
    if (!active) return;
    const observation = active.route.observe(active.execution);
    if (observation.state === "running" || this.expireTurnBudget(s)) return;
    s.nativeRun = undefined;
    const backend = { ...s.meta.native_backend, backend_session_id: observation.backend_session_id ?? s.meta.native_backend?.backend_session_id };
    if (s.meta.member_abort_stop === active.turn) {
      s.meta.native_backend = backend;
      this.finishMemberStop(s);
      return;
    }
    if (observation.state === "unknown") {
      if (s.steering?.turnId === active.turn && s.meta.abort_reason === "steer") { this.steerBoundary(s); return; }
      s.set({ native_backend: backend });
      if (s.meta.active_batch) { this.settleBatch(s, "failed", observation.failure.code, failureForReason("runtime_exit", this.currentRetries(s))); return; }
      this.markUnknown(s, active.turn, observation.failure.code);
      return;
    }
    const stopped = observation.state !== "completed" && Boolean(s.meta.abort_reason);
    if (stopped && s.steering?.turnId === active.turn && s.meta.abort_reason === "steer") {
      this.steerBoundary(s);
      s.set({ native_backend: backend, pending_request: null });
      return;
    }
    const code = stopped ? "TURN_STOPPED" : observation.state === "failed" ? observation.failure.code : null;
    const outcome = code === "TURN_STOPPED" ? "aborted" : code ? "model_error" : "completed";
    const leaf = outcome === "completed" && observation.state === "completed" ? this.appendNativeHistory(s, [{ type: "message",
      message: { role: "assistant", content: [{ type: "text", text: observation.final_result.text }], timestamp: Date.now() } }]) : s.meta.leaf_id;
    if (s.meta.active_batch) {
      s.meta.native_backend = backend;
      s.meta.leaf_id = leaf;
      this.settleBatch(s, code === "TURN_STOPPED" ? "stopped" : code ? "failed" : "completed",
        code === "TURN_STOPPED" ? undefined : code ?? undefined, code && code !== "TURN_STOPPED" ? failureForRecordedOutcome("failed", code) : undefined);
      return;
    }
    this.recordOutcome(s, active.turn, outcome, stopped ? null : code, stopped ? s.meta.abort_reason : null);
    s.set({ status: "idle", leaf_id: leaf, native_backend: backend, last_turn_outcome: code === "TURN_STOPPED" ? "stopped" : code ? "failed" : "completed", error_code: stopped ? null : code });
  }

  /**
   * Records a delivery that was refused before its turn was staged: the caller keeps the error
   * (e.g. NEEDS_HUMAN_AUTH), while the session reports `not_delivered` and returns to a state a
   * later call can start from instead of staying `starting` (16.9.1, 16.14.4).
   */
  private async rejectedDelivery(s: ManagedSession, error: unknown,
    context: { hadHost: boolean; priorStatus: string; prior: Record<string, unknown>; queued: boolean; turnId?: string }) {
    const code = (error as { code?: string })?.code ?? "START_FAILED";
    const message = error instanceof Error ? error.message : String(error);
    // A refusal before turn allocation is only a direct error: it must not rewrite the previous
    // turn's outcome, failure banner or ledger (§26.2).
    if (!context.turnId) {
      if (!context.hadHost) {
        try { await this.stopProcess(s); } catch { /* already gone */ }
      }
      s.set({ ...context.prior, status: context.priorStatus, pending_request: null,
        ...(!context.hadHost ? { instance_id: null, pids: [], delivery: null } : {}) });
      return;
    }
    // A queued turn is settled by the queue owner.
    if (context.queued) return;
    this.recordOutcome(s, context.turnId, "not_delivered", code, null, this.deliveryFailure(error));
    const patch: Record<string, unknown> = {
      last_turn_outcome: "not_delivered", error_code: code, last_error: message, abort_reason: null, pending_request: null,
    };
    if (!context.hadHost) {
      // This delivery woke the session; leave it as a retry expects, with no orphan process.
      try { await this.stopProcess(s); } catch { /* already gone */ }
      const restore = s.meta.status === "failed" || context.priorStatus === "failed" ? "failed"
        : context.priorStatus === "closed" ? "closed" : "idle";
      s.set({ ...patch, status: restore, instance_id: null, pids: [], delivery: null });
      return;
    }
    // An already running session keeps its process; a rollback relaunch must not leave it starting.
    s.set({ ...patch, ...(["starting", "stopping"].includes(s.meta.status) ? { status: "idle", delivery: null } : {}) });
  }

  private recordCueWake(s: ManagedSession, turnId: string, state: any) {
    const entries = this.ownEntries(s);
    const intent = entries.find(entry => entry.customType === "mcp_turn_intent" && entry.data?.turn_id === turnId &&
      entry.data?.origin === "cue");
    if ((state?.origin !== "cue" && !intent) || !findPersistedUser(entries, turnId)) return;
    const persisted = intent?.data?.cue_commit;
    const steeredTurnId = persisted?.steered_turn_id ?? state?.steered_turn_id;
    const cues: PersistedCue[] = (persisted?.cues ?? state?.cues ?? []).map((cue: any) => ({
      ...cue, to: cue.to ?? { target: s.meta.session_id, agent: s.meta.agent, session_id: s.meta.session_id },
    }));
    const commit: CueCommit = persisted ?? state?.cue_commit ?? {
      origin: "cue", turn_id: turnId, delivery: steeredTurnId ? "steered" : "woken",
      ...(steeredTurnId ? { steered_turn_id: steeredTurnId } : {}),
      ...(state?.new_session || s.meta.cue_new_pending ? { new_session: true } : {}),
      cue_hop: state?.cue_hop ?? Math.max(0, ...cues.map(cue => cue.hop ?? 0)), cues,
    };
    this.recordCueCommit(s, commit, turnId);
  }

  private recordCueCommit(s: ManagedSession, commit: CueCommit, key: string) {
    if (s.meta.cue_recorded_turn_id !== key || s.meta.cue_new_pending)
      s.set({ cue_recorded_turn_id: key, ...(s.meta.cue_new_pending ? { cue_new_pending: false } : {}) });
    // The journal itself is the idempotency boundary. In particular, clearing cue_new_pending or
    // setting cue_recorded_turn_id before a crash must not suppress creation/delivery recovery.
    try { this.onCueWoken?.(s.meta.station, s.meta.session_id, commit); }
    catch (error) { console.error("Recording committed cue", s.meta.session_id, commit.turn_id, error); }
  }

  private beginExecution(s: ManagedSession, turnId: string, start?: number, startedAt?: number) {
    this.discardStaleExecution(s);
    if (s.execution || s.meta.explicitly_closed || s.meta.active_turn_id !== turnId ||
        !BUSY.includes(s.meta.status) || s.meta.turn_outcomes?.[turnId] || s.meta.abort_reason) return;
    const call = { ...this.executions.start("chat", start, startedAt),
      ...(s.meta.network_recovery_unverified === true ? { network_recovery_unverified: true as const } : {}) };
    const tick = () => {
      const active = s.execution;
      if (!active || active.call !== call) return;
      const remaining = call.deadline - monotonicMs();
      if (remaining > 0) active.timer = setTimeout(tick, Math.ceil(remaining)).unref();
      else this.expireTurnBudget(s);
    };
    s.execution = { turnId, call, timer: setTimeout(tick, Math.max(1, Math.ceil(call.deadline - monotonicMs()))).unref() };
    s.set({ turn_started_at: call.started_at });
  }

  private finishExecution(s: ManagedSession, turnId: string, outcome: Parameters<ExecutionDiagnostics["finish"]>[1]) {
    const active = s.execution;
    if (!active || active.turnId !== turnId) return;
    s.execution = undefined;
    clearTimeout(active.timer);
    this.executions.finish(active.call, outcome, this.currentRetries(s));
  }

  private discardStaleExecution(s: ManagedSession) {
    const active = s.execution;
    if (active && (s.meta.explicitly_closed || s.meta.active_turn_id !== active.turnId ||
        !BUSY.includes(s.meta.status) || s.meta.last_turn_outcome || s.meta.turn_outcomes?.[active.turnId]))
      this.finishExecution(s, active.turnId, "cancelled");
  }

  private expireTurnBudget(s: ManagedSession) {
    this.discardStaleExecution(s);
    const active = s.execution;
    if (!active || monotonicMs() < active.call.deadline) return false;
    const { turnId } = active;
    const done = this.admission.enter(`session_deadline:${s.meta.session_id}`);
    try { killOwned(s.meta.instance_id, registeredChildren(STATE), s.meta.pids); }
    catch { console.error("TURN_DEADLINE_STOP_FAILED"); }
    const native = s.nativeRun;
    s.nativeRun = undefined;
    const cleanup = native ? native.route.stop(native.execution, "deadline") : this.stopProcess(s, "close_pty");
    const retries = this.currentRetries(s);
    const failure = failureForReason("deadline_exceeded", retries);
    if (s.meta.active_batch) {
      s.deadlineCleanup = cleanup.then(() => { this.syncDisk(s); }).catch(console.error).finally(() => { s.deadlineCleanup = undefined; done(); });
      this.settleBatch(s, "failed", TURN_DEADLINE_EXCEEDED, failure);
      return true;
    }
    this.recordOutcome(s, turnId, "model_error", TURN_DEADLINE_EXCEEDED, null, failure);
    s.set({ status: s.meta.queue?.length ? "stopping" : "failed", last_turn_outcome: "failed", error_code: TURN_DEADLINE_EXCEEDED,
      last_error: failure.message, abort_reason: null, pending_request: null, turn_retry: { retries } });
    s.deadlineCleanup = cleanup.then(() => {
      this.syncDisk(s);
      if (s.meta.active_turn_id === turnId && s.meta.error_code === TURN_DEADLINE_EXCEEDED)
        s.set({ ...(s.meta.status === "stopping" ? { status: s.meta.queue?.length ? "idle" : "failed" } : {}), instance_id: null });
    }).catch(() => console.error("TURN_DEADLINE_CLEANUP_FAILED")).finally(() => { s.deadlineCleanup = undefined; done(); });
    return true;
  }

  /**
   * Delivery has three recorded stages: sent_to_terminal (PTY got the command), accepted (bridge
   * dispatched it) and persisted (verified in session.jsonl on disk). An unacknowledged command is
   * cancelled while still staged, so it can never run later.
   */
  private async submit(s: ManagedSession, turnId: string, started?: () => void) {
    this.requirePiSession(s);
    await s.deadlineCleanup;
    const file = s.turnState(turnId);
    const state = readJson(file);
    const envelope = readJson(s.file(`inbox/${turnId}.json`));
    if (!s.privateTerminal && (envelope?.attachments?.length || hasPrivateDispatch(envelope?.content))) {
      s.privateTerminal = true;
      s.lastScreen = undefined;
    }
    s.lastStop = null;
    s.set({ turn_origin: state?.origin ?? null, cue_hop: state?.cue_hop ?? null, cue_starting: false,
      status: "running", active_turn_id: turnId, turn_started_at: null, turn_event_at: null, last_turn_outcome: null,
      turn_retry: { retries: null }, turn_failure: null, turn_error_raw: null,
      abort_reason: null, error_code: null, last_error: null, pending_request: null, delivery: { turn_id: turnId, stage: "sent_to_terminal" } });
    started?.();
    try { await s.host!.submit(turnId); }
    catch (error) {
      if (s.meta.error_code === TURN_DEADLINE_EXCEEDED && s.meta.active_turn_id === turnId) return;
      this.finishExecution(s, turnId, "failed");
      throw error;
    }
    if (await this.waitFor(s, () => s.meta.delivery.stage !== "sent_to_terminal" || s.meta.status !== "running", ACK_TIMEOUT_MS)) return;
    if (readJson(s.turnState(turnId))?.state !== "staged") {
      s.set({ delivery: { turn_id: turnId, stage: "accepted" } });
      return;
    }
    writeJson(s.turnState(turnId), { ...readJson(s.turnState(turnId)), state: "abandoned", reason: "SUBMIT_NOT_ACKNOWLEDGED", updated_at: Date.now() });
    await s.host!.keys(["ctrl+u"]).catch(() => {});
    this.recordOutcome(s, turnId, "not_delivered", "SUBMIT_NOT_ACKNOWLEDGED", null);
    await this.stopProcess(s);
    s.set({ status: "failed", last_turn_outcome: "not_delivered", error_code: "SUBMIT_NOT_ACKNOWLEDGED", last_error: "Pi did not accept the submit command; the turn was not executed" });
  }

  private async waitFor(s: ManagedSession, cond: () => boolean, ms: number) {
    for (const end = Date.now() + ms; !cond() && Date.now() < end; ) {
      await sleep(100);
      this.pump(s);
    }
    return cond();
  }

  private configureMemberCompaction(s: ManagedSession) {
    const window = this.continuityMeta(s).window;
    if (!Number.isFinite(window) || window <= 0) return;
    const snapshot = s.file("preset-snapshot");
    const settings = store.settingsOf(snapshot) ?? {};
    const source = sourceOfMeta(s.meta);
    if (!source) return;
    const key = `${source.provider}/${source.model}`;
    const compaction = settings.compaction ?? {};
    const overrides = compaction.modelOverrides ?? {};
    if (compaction.keepRecentTokens !== undefined || overrides[key]?.keepRecentTokens !== undefined) return;
    // Pi's default retained token budget can exceed the entire window of a small model.
    const ratio = Number(process.env.JAXON_CONTEXT_COMPACTION_RATIO ?? '0.55');
    if (!Number.isFinite(ratio) || ratio <= 0) return;
    writeSnapshotConfig(snapshot, "settings.json", JSON.stringify({ ...settings, compaction: { ...compaction, modelOverrides: { ...overrides,
      [key]: { ...overrides[key], keepRecentTokens: Math.max(1, Math.min(20_000, Math.floor(window * ratio / 4))) },
    } } }, null, 2) + "\n");
  }

  private async launch(s: ManagedSession, started?: () => void) {
    if (s.archive) await s.restore();
    const route = this.requirePiSession(s);
    const instanceId = `inst_${randomUUID().slice(0, 8)}`;
    const member = s.meta.station ? { session_id: s.meta.session_id, token: randomBytes(32).toString("base64url") } : undefined;
    // The source record is authoritative: the derived layer is rewritten before Pi reads it.
    const record = sourceOfMeta(s.meta);
    if (record) {
      try { syncSnapshotSource(s.dir, s.meta.agent, record); }
      catch (error) {
        s.set({ status: "failed", error_code: "SOURCE_LAYER_FAILED", last_error: String(error) });
        throw error;
      }
    }
    await this.resolveWindow(s).catch((error) => console.error("Resolving the model window", s.meta.session_id, error));
    if (member && !this.lazyMemberContext(s)) {
      const local = readJson(s.file('embedded-system.json'))?.station_local_prompt;
      this.bindEmbeddedPrompt(s.dir, s.meta.agent, s.meta.session_id,
        typeof local === 'string' ? local : undefined, fs.existsSync(s.file('embedded-system.txt')));
    }
    if (member) this.configureMemberCompaction(s);
    sealSnapshotConfigs(s.file("preset-snapshot"));
    const spec = route.launchSpec(s.dir, s.meta.agent, s.meta.workspace, instanceId, member);
    if (s.meta.agent === JAXON) {
      const token = randomBytes(32).toString("base64url");
      s.jaxonControl = { instanceId, tokenDigest: tokenHash(token) };
      spec.mcpServerEnv.MCP_JAXON_ADMIN_TOKEN = token;
      spec.mcpServerEnv.MCP_SESSION_ID = s.meta.session_id;
    }
    truncatePartialTail(spec.eventFile);
    s.ready = false;
    s.lastScreen = undefined;
    s.privateTerminal = s.entries().some(entry => entry.data?.media_token || (entry.message?.role === "user" && hasPrivateDispatch(entry.message.content)));
    const effective = member ? this.beforeMemberLaunch?.(s.meta.station) : undefined;
    const station = member ? { ...(effective ?? stationRef(s.meta.station)),
      member_token_sha256: tokenHash(member.token).toString("hex") } : undefined;
    s.set({ status: "starting", instance_id: instanceId, turn_started_at: null, turn_event_at: null,
      ...(station ? { station } : {}), ...(RELEASE ? { last_runtime_release: RELEASE.id } : {}), event_offset: fs.existsSync(spec.eventFile) ? fs.statSync(spec.eventFile).size : 0, error_code: null, last_error: null });
    started?.();
    this.watch(s);
    try {
      s.host = route.createHost(spec);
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
    s.jaxonControl = undefined;
    if (s.nativeRun) {
      await s.nativeRun.route.stop(s.nativeRun.execution, s.meta.abort_reason ?? "close");
      this.pollNative(s);
    }
    const host = s.host;
    s.host = undefined;
    s.watcher?.close();
    s.watcher = undefined;
    // Closing a pending dialog must never type /quit into its input field.
    if (mode === "close_pty") await host?.terminate();
    else await host?.gracefulTerminate(5_000);
    if (s.meta.instance_id) killOwned(s.meta.instance_id, registeredChildren(STATE), s.meta.pids);
    fs.rmSync(runtimeAgentPath(s.dir), { force: true, recursive: true });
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
    if (m.member_abort_stop) { this.finishMemberStop(s); return true; }
    if (m.active_batch) { this.settleBatch(s, "failed", "INPUT_TIMEOUT", failureForReason("input_timeout", this.currentRetries(s))); return true; }
    this.recordOutcome(s, m.active_turn_id, "failed", "INPUT_TIMEOUT", null);
    s.set({
      status: "closed", instance_id: null, pending_request: null,
      last_turn_outcome: "failed", error_code: "INPUT_TIMEOUT",
      last_error: "No reply to the input request within 72 hours.",
    });
    return true;
  }

  /** Applies new events and disk state, then checks liveness. A failed screen read alone is not a death. */
  private async refresh(s: ManagedSession, sync = true): Promise<string | undefined> {
    if (s.archive) return;
    this.pollNative(s);
    this.pump(s);
    if (sync) this.syncDisk(s);
    if (await this.expirePendingInput(s)) return undefined;
    if (!s.host || !LIVE.includes(s.meta.status) || s.meta.status === "starting") return undefined;
    const host = s.host;
    const scr = await host.screen().catch(() => null);
    if (s.host !== host) return undefined;
    if (scr && !s.privateTerminal) s.lastScreen = scr.screen;
    if (scr ? !scr.alive : s.host.closed) {
      this.pump(s);
      await this.stopProcess(s);
      this.syncDisk(s);
      await this.recover(s, "PROCESS_EXITED");
    } else if (s.meta.status === "stopping" && Date.now() > s.meta.stop_deadline) {
      await this.stopProcess(s);
      if (s.steering && s.meta.abort_reason === "steer") this.steerBoundary(s);
      else if (s.meta.member_abort_stop) this.finishMemberStop(s);
      else if (s.meta.active_batch) this.settleBatch(s, "stopped");
      else {
        this.recordOutcome(s, s.meta.active_turn_id, "stopped", null, "interrupt");
        s.set({ status: "idle", last_turn_outcome: "stopped", abort_reason: "interrupt", error_code: null, last_error: null });
      }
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
      const state = readJson(s.turnState(d.turn_id));
      writeJson(s.turnState(d.turn_id), { ...state, state: state?.state === 'finished' ? 'finished' : 'persisted',
        user_entry_id: userId, updated_at: Date.now() });
      this.recordCueWake(s, d.turn_id, state);
      if (s.meta.station && this.onActivityStart && (state?.activity_start === "session_start" || state?.activity_start === "session_send")) {
        try {
          const fd = fs.openSync(s.file("session.jsonl"), "r+");
          try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
          this.committedDispatchActivity(s, d.turn_id, state.activity_start);
        } catch (error) { console.error("Recording committed activity start", s.meta.session_id, d.turn_id, error); }
      }
    }
    const leaf = entries.at(-1)?.id ?? s.meta.leaf_id;
    if (userId || leaf !== s.meta.leaf_id) s.set({ leaf_id: leaf });
  }

  private clearResumedTurnError(s: ManagedSession) {
    const m = s.meta;
    if (!BUSY.includes(m.status) || m.last_turn_outcome) return;
    m.error_code = m.last_error = m.turn_error_raw = null;
    if (s.lastStop === "error") s.lastStop = null;
  }

  private pump(s: ManagedSession) {
    if (this.expireTurnBudget(s)) return;
    const { events, offset } = readFromByteOffset(s.file("events.jsonl"), s.meta.event_offset);
    const m = s.meta;
    if (offset === m.event_offset) return;
    if (s.piHistoryReturning) { m.event_offset = offset; return; }
    let changed = false;
    for (const ev of events) {
      if (ev.batch_id && ev.batch_id !== m.active_batch?.batch_id) continue;
      if (ev.attempt_id && ev.type !== "batch_started" && ev.type !== "batch_error" && ev.attempt_id !== m.batch_ack) continue;
      if (ev.instance_id !== m.instance_id || (ev.turn_id === m.active_turn_id && m.error_code === TURN_DEADLINE_EXCEEDED)) continue;
      // The heartbeat updates progress without advancing the history cursor or ending a change wait.
      if (ev.type === "stream_activity") {
        if (ev.turn_id && ev.turn_id === m.active_turn_id && BUSY.includes(m.status) && Number.isFinite(ev.ts) && ev.ts > (m.turn_event_at ?? 0)) {
          m.turn_event_at = ev.ts;
          m.last_activity = Math.max(m.last_activity ?? 0, ev.ts);
          this.clearResumedTurnError(s);
          changed = true;
        }
        continue;
      }
      changed = true;
      m.event_seq = (m.event_seq ?? 0) + 1;
      const mine = !ev.turn_id || ev.turn_id === m.active_turn_id; // drop late events of earlier turns
      if (!mine) continue;
      if (ev.turn_id && (ev.type === "tool_execution_start" || ev.type === "tool_execution_end") && typeof ev.tool === "string") {
        s.checkpoints.tool(ev.turn_id, ev, Boolean(m.station));
        this.clearResumedTurnError(s);
      }
      if (ev.type === "assistant_message_end" && ev.turn_id && ev.has_text) s.checkpoints.text(ev.turn_id);
      if (["dispatched", "user_message_appended", "ui_prompt_start", "ui_prompt_end", "tool_execution_start", "tool_execution_end"].includes(ev.type))
        m.turn_event_at = Math.max(m.turn_event_at ?? 0, ev.ts ?? 0);
      if (ev.type === "ready") {
        s.ready = true;
        m.pids = [...new Set([...(m.pids ?? []), ev.pid])];
      } else if ((ev.type === "source_switched" || ev.type === "source_reconciled") && ev.result !== "recorded") {
        // The bridge confirms the live model; the record already holds the target source.
        if (m.source) {
          m.source.confirmed = true;
          const path = typeof ev.path === "string" ? ev.path as SwitchPath : undefined;
          if (m.source.switch && ["pending", "applying", "recorded"].includes(m.source.switch.state))
            m.source.switch = { ...m.source.switch, state: "switched", ...(path ? { path } : {}) };
        }
      } else if (["dispatched", "duplicate_in_flight", "user_message_appended"].includes(ev.type)) {
        if (m.delivery?.stage === "sent_to_terminal") m.delivery.stage = "accepted";
      } else if (ev.type === "ui_prompt_start") {
        m.status = "waiting_input";
        m.pending_request = { request_id: `req_${m.instance_id}_${ev.seq}`, kind: ev.kind, title: ev.title, expires_at: ev.ts + INPUT_TIMEOUT_MS };
        if (typeof ev.title === "string" && ev.title.trim() && Number.isSafeInteger(ev.seq))
          m.pending_request.source_ref = { type: "system_event", id: `${m.session_id}:${m.pending_request.request_id}` };
        s.save(); // Observe waiting_input even if the prompt opens and closes in the same disk batch.
      } else if (ev.type === "ui_prompt_end" && m.status === "waiting_input") {
        m.status = "running";
        m.pending_request = null;
      } else if (ev.type === "model_execution_start" && ev.turn_id === m.active_turn_id && BUSY.includes(m.status)) {
        if (!m.last_turn_outcome && Number.isFinite(ev.monotonic_ms)) this.beginExecution(s, ev.turn_id, ev.monotonic_ms, ev.ts);
      } else if (ev.type === "auto_retry_start") {
        m.turn_retry = { retries: this.currentRetries(s),
          retry: { attempt: ev.attempt, max_attempts: ev.max_attempts, delay_ms: ev.delay_ms } };
      } else if (ev.type === "retry_attempt_start") {
        m.turn_retry = { retries: (this.currentRetries(s) ?? 0) + 1 };
        this.clearResumedTurnError(s);
      } else if (ev.type === "auto_retry_end") {
        if (m.turn_retry) m.turn_retry = { retries: this.currentRetries(s), exhausted: ev.success === false };
      } else if (ev.type === "assistant_message_end") {
        if (ev.has_text) m.turn_event_at = Math.max(m.turn_event_at ?? 0, ev.ts ?? 0);
        s.lastStop = ev.stop_reason;
        if (ev.error_message) { m.turn_error_raw = ev.error_message; m.last_error = null; }
        else if (ev.stop_reason !== "error") this.clearResumedTurnError(s);
      } else if (ev.type === "batch_started" && m.active_batch && ev.batch_id === m.active_batch.batch_id) {
        m.batch_ack = ev.attempt_id;
      } else if ((ev.type === "settled" || ev.type === "batch_error") && BUSY.includes(m.status) && m.active_batch) {
        if (s.steering?.turnId === m.active_turn_id && m.abort_reason === "steer" && ev.aborted) {
          this.steerBoundary(s, ev.leaf_id);
        } else if (stopping(m.abort_reason)) this.settleBatch(s, "stopped");
        else if (s.lastStop === "length") this.settleBatch(s, "failed", "TURN_OUTPUT_LIMIT", failureForReason("output_limit", this.currentRetries(s)));
        else if (m.error_code === "ATTACHMENT_DELIVERY_FAILED") this.settleBatch(s, "failed", m.error_code, failureForReason("attachment_delivery_failed", this.currentRetries(s)));
        else if (ev.type === "batch_error" || ev.aborted || s.lastStop === "error") {
          const failure = modelFailure(m.turn_error_raw, this.currentRetries(s));
          this.settleBatch(s, "failed", `TURN_${failure.reason.toUpperCase()}`, failure);
        } else this.settleBatch(s, "completed");
      } else if (ev.type === "settled" && BUSY.includes(m.status) && m.error_code === "ATTACHMENT_DELIVERY_FAILED") {
        Object.assign(m, { status: "idle", pending_request: null, last_activity: Date.now() });
      } else if (ev.type === "settled" && BUSY.includes(m.status) && !m.last_turn_outcome) {
        if (this.expireTurnBudget(s)) break;
        if (m.abort_reason === "steer" && ev.aborted) {
          if (s.steering?.turnId === m.active_turn_id) this.steerBoundary(s, ev.leaf_id);
          else {
            this.finishExecution(s, m.active_turn_id, "cancelled");
            Object.assign(m, { status: "idle", pending_request: null, abort_reason: null, last_activity: Date.now() });
          }
          continue;
        }
        const outcome = m.abort_reason === MEMBER_ABORT || (m.abort_reason === "interrupt" && ev.aborted) ? "stopped" : ev.aborted ? "model_error" : s.lastStop === "error" ? "model_error" : s.lastStop === "length" ? "max_tokens" : "completed";
        if (outcome !== "model_error") m.last_turn_outcome = outcome === "max_tokens" ? "failed" : outcome;
        if (m.turn_retry) m.turn_retry = { retries: this.currentRetries(s), exhausted: m.turn_retry.exhausted };
        if (ev.compaction_due) m.context_compaction_due = true;
        if (outcome !== "stopped") m.abort_reason = null;
        if (outcome === "model_error" && m.turn_origin === 'context_update') {
          const failure = modelFailure(m.turn_error_raw, this.currentRetries(s));
          this.recordOutcome(s, m.active_turn_id, outcome, `TURN_${failure.reason.toUpperCase()}`, null, failure);
          Object.assign(m, { status: 'idle', pending_request: null, last_turn_outcome: 'failed', last_error: failure.message });
        } else if (outcome === "model_error") {
          this.finishExecution(s, m.active_turn_id, "failed");
          // Do not expose a final idle state until the connection check has decided AUTH_EXPIRED.
          m.pending_request = null;
          const key = `${m.session_id}:${m.active_turn_id}`;
          if (!this.verifying.has(key)) {
            const done = this.admission.enter(`session_verify:${m.session_id}`);
            this.verifying.add(key);
            const turnId = m.active_turn_id;
            queueMicrotask(() => void this.finalizeModelError(s, turnId, key).finally(done).catch(console.error));
          }
        } else {
          const failure = outcome === "max_tokens" ? failureForReason("output_limit", this.currentRetries(s)) : undefined;
          const code = outcome === "max_tokens" ? "TURN_OUTPUT_LIMIT" : null;
          this.recordOutcome(s, m.active_turn_id, outcome, code, m.abort_reason ?? null, failure);
          if (outcome === "completed" || outcome === "stopped")
            m.error_code = m.last_error = null;
          if (failure) { m.error_code = code; m.last_error = failure.message; }
          Object.assign(m, { status: "idle", pending_request: null, last_activity: Date.now() });
        }
      } else if (ev.type === "duplicate_ignored") {
        Object.assign(m, { status: "idle", last_turn_outcome: "failed", last_error: "TURN_ALREADY_PERSISTED", last_activity: Date.now() });
        this.recordOutcome(s, m.active_turn_id, "failed", "TURN_ALREADY_PERSISTED", m.abort_reason ?? null);
        if (m.delivery) m.delivery.stage = "persisted";
      } else if (ev.type === "attachment_delivery_failed" && BUSY.includes(m.status)) {
        if (m.active_batch) { m.error_code = "ATTACHMENT_DELIVERY_FAILED"; continue; }
        this.finishExecution(s, m.active_turn_id, "failed");
        const code = "ATTACHMENT_DELIVERY_FAILED";
        const failure = failureForReason("attachment_delivery_failed", this.currentRetries(s), { message: code });
        this.recordOutcome(s, m.active_turn_id, "failed", code, null, failure);
        Object.assign(m, { last_turn_outcome: "failed", error_code: code, last_error: code, turn_failure: failure });
      } else if (ev.type === "submit_error") {
        Object.assign(m, { status: "failed", error_code: "SUBMIT_ERROR", last_error: ev.error, last_turn_outcome: "not_delivered" });
        this.recordOutcome(s, m.active_turn_id, "not_delivered", "SUBMIT_ERROR", null);
      } else if (["delivery_unknown", "dispatch_exception"].includes(ev.type)) {
        this.markUnknown(s, ev.turn_id, ev.error ?? ev.type);
      }
    }
    m.event_offset = offset;
    if (changed) s.save();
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
      await s.run(async () => {
        if (s.meta.active_turn_id !== turnId || !BUSY.includes(s.meta.status)) return;
        const retries = this.currentRetries(s);
        const classified = errorCode === "AUTH_EXPIRED" ? failureForReason("authentication", retries)
          : modelFailure(s.meta.turn_error_raw ?? s.meta.last_error, retries);
        const console_url = ["authentication", "billing_or_quota"].includes(classified.reason) ? `${this.connections.consoleUrl}/connections`
          : classified.reason === "invalid_request" ? `${this.connections.consoleUrl}/agents/${encodeURIComponent(s.meta.agent)}` : undefined;
        const failure = console_url ? { ...classified, console_url } : classified;
        const code = errorCode ?? `TURN_${failure.reason.toUpperCase()}`;
        this.recordOutcome(s, turnId, "model_error", code, null, failure);
        // A settled CLI failure ends only this turn. Pi remains usable and queued work may start.
        s.set({ status: "idle", pending_request: null, last_activity: Date.now(),
          last_turn_outcome: "failed", error_code: code, last_error: failure.message,
          turn_retry: { retries }, ...(connectionId ? { connection_id: connectionId } : {}) });
      });
    }
  }

  /** After the Pi process disappeared: decide from disk whether the in-flight turn may be resent. */
  private async recover(s: ManagedSession, reason: string) {
    this.syncDisk(s);
    const m = s.meta;
    if (m.member_abort_stop) { this.finishMemberStop(s); return; }
    if (m.segment_transition && reason === "HOST_RESTARTED") {
      s.set({ status: "idle", active_batch: null, instance_id: null, pids: [], active_turn_id: m.segment_transition.turn_id,
        ...(!m.queue?.length ? { segment_transition: null } : {}),
        last_turn_outcome: null, pending_request: null, abort_reason: null });
      return;
    }
    if (m.active_batch) {
      if (m.abort_reason === "steer" && s.steering) { this.steerBoundary(s); return; }
      if (m.abort_reason === "interrupt") this.settleBatch(s, "stopped");
      else this.settleBatch(s, "failed", reason, failureForReason("runtime_exit", this.currentRetries(s)));
      return;
    }
    if (m.abort_reason === "steer" && s.steering) { this.steerBoundary(s); return; }
    if (m.cue_starting) {
      // No submit occurred; do not change the previous turn's outcome.
      return s.set({ cue_starting: false, status: "closed", instance_id: null, pending_request: null, pids: [] });
    }
    if (await this.expirePendingInput(s)) return;
    if (!BUSY.includes(m.status)) return s.set({ status: m.status === "idle" && !m.queue?.length ? "closed" : m.status, pids: [] });
    const turnId = m.active_turn_id;
    const state = turnId ? readJson(s.turnState(turnId)) : null;
    if (state?.origin === 'context_update') {
      const persisted = m.delivery?.stage === 'persisted';
      if (!persisted) writeJson(s.turnState(turnId), { ...state, state: 'abandoned', updated_at: Date.now() });
      const failure = persisted ? failureForReason("runtime_exit", this.currentRetries(s)) : undefined;
      this.recordOutcome(s, turnId, persisted ? 'model_error' : 'not_delivered', reason, null, failure);
      const resume = reason === 'HOST_RESTARTED';
      s.set({ status: resume ? 'idle' : 'failed', last_turn_outcome: persisted ? 'failed' : 'not_delivered',
        error_code: reason, last_error: failure?.message ?? reason, instance_id: null, pending_request: null, pids: [],
        turn_retry: { retries: this.currentRetries(s) } });
      return;
    }
    if (!isPiSessionSource(m.source)) {
      if (turnId) this.markUnknown(s, turnId, reason);
      else s.set({ status: "closed", pids: [] });
      return;
    }
    if (state?.state === "staged") {
      if (paused(m)) {
        this.recordOutcome(s, turnId, "not_delivered", reason, null);
        s.set({ status: "closed", instance_id: null, pids: [], pending_request: null, last_turn_outcome: "not_delivered" });
        return;
      }
      if (m.delivery?.turn_id === turnId) {
        this.recordOutcome(s, turnId, "not_delivered", reason, null);
        return s.set({ status: s.meta.queue?.length ? "idle" : "failed", instance_id: null, pids: [],
          pending_request: null, last_turn_outcome: "not_delivered", error_code: reason });
      }
      if (state.origin === "cue") {
        // An unaccepted cue is still in the inbox; re-run admission and queue priority after boot.
        this.recordOutcome(s, turnId, "not_delivered", reason, null);
        return s.set({ status: "idle", instance_id: null, pending_request: null, pids: [], last_turn_outcome: "not_delivered" });
      }
      try {
        await this.launch(s);
        // A staged turn is the first input after a restart: settle its source before submitting it.
        await this.confirmSourceBeforeTurn(s, "session_send", { session_id: s.meta.session_id });
        this.gateRetrySnapshot(s);
      } catch (error) {
        const denied = retryCapabilityDenied(error);
        const outcome = denied && state.queued ? "failed" : "not_delivered";
        const code = denied ? RETRY_CAPABILITY_BLOCK : (error as { code?: string })?.code ?? "START_FAILED";
        await this.stopProcess(s).catch(() => {});
        this.recordOutcome(s, turnId, outcome, code, null);
        s.set({ status: "failed", error_code: code, last_turn_outcome: outcome, last_error: error instanceof Error ? error.message : String(error),
          instance_id: null, pids: [], pending_request: null });
        return;
      }
      return this.submit(s, turnId);
    }
    if (state?.state === "dispatched" && m.delivery?.stage !== "persisted") return this.markUnknown(s, turnId, reason);
    if (state?.state === "persisted") this.recordCueWake(s, turnId, state);
    const failure = failureForReason("runtime_exit", this.currentRetries(s));
    this.recordOutcome(s, turnId, "model_error", reason, m.abort_reason ?? null, failure);
    const resumeQueued = reason === "HOST_RESTARTED" && Boolean(m.queue?.length);
    s.set({ status: resumeQueued ? "idle" : "failed", last_turn_outcome: "failed", error_code: reason,
      last_error: failure.message, pending_request: null, pids: [], turn_retry: { retries: this.currentRetries(s) } });
  }

  private markUnknown(s: ManagedSession, turnId: string, why: string) {
    this.finishExecution(s, turnId, "failed");
    const env = readJson(path.join(s.dir, "inbox", `${turnId}.json`));
    const text = typeof env?.content === "string" ? env.content : env?.content?.find((c: any) => c.type === "text")?.text ?? "";
    s.set({ status: "failed", error_code: "DELIVERY_UNKNOWN", last_error: why, pending_request: null, last_turn_outcome: "not_delivered",
      unknown_turn: { turn_id: turnId, prompt_preview: text.slice(0, 200), state: "dispatched_unverified" } });
  }

  // ---------- session continuity (§22.8–22.14) ----------

  /** Lazily created continuity counters on one session's metadata. */
  private continuityMeta(s: ManagedSession) {
    const meta = s.meta;
    if (!meta.continuity || typeof meta.continuity !== "object") meta.continuity = {};
    const continuity = meta.continuity;
    if (typeof continuity.dispatches !== "number") continuity.dispatches = 0;
    if (typeof continuity.follow_chain !== "number") continuity.follow_chain = 0;
    if (typeof continuity.recover_failures !== "number") continuity.recover_failures = 0;
    if (typeof continuity.board_writes !== "number") continuity.board_writes = 0;
    if (!continuity.proceed || typeof continuity.proceed !== "object") continuity.proceed = {};
    if (!continuity.work || typeof continuity.work !== "object") continuity.work = {};
    return continuity;
  }

  sessionTier(agent: string): SessionSwitch {
    const value = store.sessionSwitchFields(agent).session_switch;
    return isSessionSwitch(value) ? value : defaultSessionSwitch;
  }

  /** `load` and the completion fact of one session (§22.9.1), without reading board or file bodies. */
  factsOf(s: ManagedSession): ContinuityFacts {
    const meta = s.meta;
    const continuity = this.continuityMeta(s);
    const stats = (s.archive?.summary as ContinuityStats | undefined) ?? continuityStats(s.file("session.jsonl"));
    const window = typeof continuity.window === "number" && continuity.window > 0 ? continuity.window : undefined;
    const tokens = stats.lastTokens ?? stats.estimatedTokens;
    const now = Date.now();
    const config = readContinuityConfig();
    const queue = (meta.queue ?? []) as any[];
    const queued = queue.filter((item) => item?.master !== false).length;
    const lastOutcome = Object.values(meta.turn_outcomes ?? {})
      .filter((outcome: any) => !['cue', 'context_update'].includes(outcome?.origin)).sort((a: any, b: any) => b.at - a.at)[0] as any;
    const load: ContinuityLoad = {
      ...(tokens !== undefined ? { tokens, ...(stats.lastTokens === undefined ? { estimated: true } : {}) } : {}),
      ...(tokens !== undefined && window ? { window_pct: (tokens / window) * 100 } : {}),
      dispatches: continuity.dispatches,
      queued_dispatches: queued,
      compactions: stats.compactions,
      ...(stats.postCompactionTokens !== undefined && window ? { post_compaction_pct: (stats.postCompactionTokens / window) * 100 } : {}),
      ...(typeof meta.last_activity === "number"
        ? { idle_ms: Math.max(0, now - meta.last_activity), cache_warm: now - meta.last_activity < config.cache_ttl_ms }
        : {}),
      recover_failures: continuity.recover_failures,
      follow_chain: continuity.follow_chain,
      // §22.9.4: `master` and the session's own role board are not part of the work set.
      versions: versionCounts(filterWork(continuity.work ?? {}, meta.session_id)),
    };
    const last_dispatch_completed = Boolean(!meta.active_turn_id && !queue.length && lastOutcome?.outcome === "completed");
    return { load, last_dispatch_completed };
  }

  /**
   * Facts at a fork point (§22.11.7): the verdict for a copy must come from the bytes that are
   * actually copied, so an earlier `at_leaf` can pass while the source tail would be exhausted.
   */
  forkFacts(s: ManagedSession, atLeaf: string | undefined): ContinuityFacts {
    const base = this.factsOf(s);
    if (!atLeaf) return base;
    let fork: { bytes: Buffer };
    try {
      fork = readHistoryFork(s.file("session.jsonl"), atLeaf, s.meta.active_turn_id,
        Boolean(s.meta.active_turn_id && s.meta.turn_outcomes?.[s.meta.active_turn_id]));
    } catch {
      // A vanished history is reported by the duplication path itself (SESSION_NOT_FOUND).
      return base;
    }
    const stats = continuityStatsOf(parseForkEntries(fork.bytes));
    const continuity = this.continuityMeta(s);
    const window = typeof continuity.window === "number" && continuity.window > 0 ? continuity.window : undefined;
    const tokens = stats.lastTokens ?? stats.estimatedTokens;
    const load: ContinuityLoad = {
      ...(tokens !== undefined ? { tokens, ...(stats.lastTokens === undefined ? { estimated: true } : {}) } : {}),
      ...(tokens !== undefined && window ? { window_pct: (tokens / window) * 100 } : {}),
      dispatches: base.load.dispatches, queued_dispatches: base.load.queued_dispatches,
      compactions: stats.compactions,
      ...(stats.postCompactionTokens !== undefined && window ? { post_compaction_pct: (stats.postCompactionTokens / window) * 100 } : {}),
      ...(base.load.idle_ms !== undefined ? { idle_ms: base.load.idle_ms, cache_warm: base.load.cache_warm } : {}),
      recover_failures: base.load.recover_failures, follow_chain: base.load.follow_chain, versions: base.load.versions,
    };
    return { load, last_dispatch_completed: base.last_dispatch_completed };
  }

  /** State advice of one session (§22.9.3 without a dispatch), for lists and limits. */
  adviceOf(s: ManagedSession) {
    return evaluateContinuity({ tier: this.sessionTier(s.meta.agent), facts: this.factsOf(s) });
  }

  /** Off retains raw load facts while omitting advice and signals from the read surface. */
  continuityRead(s: ManagedSession) {
    const facts = this.factsOf(s);
    if (readContinuityConfig().gate === "off") return { load: facts.load };
    const evaluation = this.adviceOf(s);
    return { load: facts.load, advice: evaluation.advice,
      signals: evaluation.signals.map(({ code, fact }) => ({ code, fact })) };
  }

  /**
   * Target facts for `cue` (§16.10.1): recency, staleness and window usage of one unclosed session.
   * A session that never ran has no `last_activity`, so its age is measured from creation.
   */
  cueFacts(sessionId: string, includeCueNewPending = false): CueSessionFacts {
    const s = this.get(sessionId, includeCueNewPending);
    const { load } = this.factsOf(s);
    return {
      session_id: s.meta.session_id,
      status: this.effectiveStatus(s.meta),
      created_at: s.meta.created_at ?? 0,
      queued_turns: s.meta.queue?.length ?? 0,
      started: (s.meta.turn_seq ?? 0) > 0,
      ...(typeof s.meta.last_activity === "number" ? { last_activity: s.meta.last_activity } : {}),
      idle_ms: load.idle_ms ?? Math.max(0, Date.now() - (s.meta.last_activity ?? s.meta.created_at ?? Date.now())),
      ...(load.window_pct !== undefined ? { window_pct: load.window_pct } : {}),
      compactions: load.compactions,
      exhausted_signal: this.adviceOf(s).signals.some((signal) => signal.code === "exhausted"),
    };
  }

  /** The compact `session_list` shape; Off omits every advisory field. */
  private continuitySummary(s: ManagedSession) {
    const config = readContinuityConfig();
    if (config.gate === "off") return {};
    const facts = this.factsOf(s);
    const evaluation = evaluateContinuity({ tier: this.sessionTier(s.meta.agent), facts, config });
    const idle = facts.load.idle_ms;
    const lingering = evaluation.advice === "replace" && this.effectiveStatus(s.meta) === "idle" &&
      idle !== undefined && idle > config.linger_ms;
    return {
      advice: evaluation.advice,
      ...(evaluation.advice !== "continue" ? {
        signals: evaluation.signals.map(({ code, fact }) => ({ code, fact })),
        ...(facts.load.window_pct !== undefined ? { window_pct: Math.round(facts.load.window_pct) } : {}),
      } : {}),
      ...(lingering ? { lingering: true } : {}),
    };
  }

  /** A master dispatch was accepted: count it, keep the follows chain and its work set. */
  noteDispatch(s: ManagedSession, input: { queued: boolean; follows?: boolean; chain?: boolean; work?: readonly { object: string; version?: string }[] }) {
    const continuity = this.continuityMeta(s);
    if (input.chain !== false) continuity.follow_chain = input.follows ? continuity.follow_chain + 1 : 0;
    if (!input.queued) continuity.dispatches += 1;
    for (const { object, version } of input.work ?? []) recordVersion(continuity.work, object, version);
    s.save();
  }

  /** Work-set observations from a dispatch's refs (versions resolved by the caller). */
  noteDispatchWork(sessionId: string, work: readonly { object: string; version?: string }[]) {
    const s = this.sessions.get(sessionId);
    if (!s || !work.length) return;
    const continuity = this.continuityMeta(s);
    for (const { object, version } of work) {
      if (object === boardObject("master") || object === boardObject(s.meta.session_id)) continue;
      recordVersion(continuity.work, object, version);
    }
    s.save();
  }

  /** A read of another session's board joins the work set with the version actually seen. */
  noteBoardRead(sessionId: string, observedSessionId: string, version: number) {
    const s = this.sessions.get(sessionId);
    if (!s?.meta.station || !observedSessionId || observedSessionId === sessionId) return;
    this.noteDispatchWork(sessionId, [{ object: boardObject(observedSessionId), version: String(version) }]);
  }

  noteBoardReads(sessionId: string, entries: readonly { session_id: string; version: number }[]) {
    for (const entry of entries) this.noteBoardRead(sessionId, entry.session_id, entry.version);
  }

  /** The work-set object ids of one session (for dispatch/refs intersection). */
  workObjects(sessionId: string) {
    const s = this.sessions.get(sessionId);
    return s ? Object.keys(filterWork(this.continuityMeta(s).work ?? {}, s.meta.session_id)) : [];
  }

  /** Up to three reusable idle/closed siblings whose continue-advice work set intersects refs. */
  reuseCandidates(sessionId: string, refs: readonly string[]) {
    if (readContinuityConfig().gate === "off" || !refs.length) return [];
    const current = this.sessions.get(sessionId);
    if (!current?.meta.station) return [];
    const candidates: { session_id: string; shared_objects: string[] }[] = [];
    for (const other of this.sessions.values()) {
      if (other === current || other.meta.agent !== current.meta.agent ||
          other.meta.station?.station_id !== current.meta.station.station_id ||
          !["idle", "closed"].includes(this.effectiveStatus(other.meta)) || this.adviceOf(other).advice !== "continue") continue;
      const shared_objects = sharedObjects(refs, this.workObjects(other.meta.session_id), current.meta.session_id);
      if (shared_objects.length) candidates.push({ session_id: other.meta.session_id, shared_objects });
      if (candidates.length === 3) break;
    }
    return candidates;
  }

  /** Proceed uses already spent per signal. */
  proceedQuotas(sessionId: string): Record<string, number> {
    const s = this.sessions.get(sessionId);
    return s ? { ...(this.continuityMeta(s).proceed ?? {}) } : {};
  }

  noteBoardWrite(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    const continuity = this.continuityMeta(s);
    continuity.board_writes += 1;
    s.save();
  }

  noteRecoverSuccess(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    const continuity = this.continuityMeta(s);
    if (continuity.recover_failures === 0) return;
    continuity.recover_failures = 0;
    s.save();
  }

  noteRecoverFailure(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    const continuity = this.continuityMeta(s);
    continuity.recover_failures += 1;
    s.save();
  }

  /** `follows` must name an allocated turn of this session that was not cancelled or undelivered. */
  validateFollows(sessionId: string, turnId: unknown) {
    const s = this.get(sessionId);
    const unknown = () => fail("INVALID_ARGUMENT", "follows names no turn of this session",
      { field: "follows", reason: "follows_unknown_turn" });
    if (typeof turnId !== "string" || !turnId) unknown();
    const id = turnId as string;
    if ((s.meta.queue ?? []).some((item: any) => item?.turn_id === id)) return;
    if (s.meta.active_turn_id === id && BUSY.includes(s.meta.status)) return;
    const outcome = s.meta.turn_outcomes?.[id];
    if (outcome && !["cancelled", "not_delivered"].includes(outcome.outcome)) return;
    unknown();
  }

  /** How many proceed uses this session already spent on one signal. */
  proceedUsed(sessionId: string, code: string) {
    return this.continuityMeta(this.get(sessionId)).proceed?.[code] ?? 0;
  }

  /** Charge the healed signals after the dispatch actually started or queued (§22.11.3). */
  chargeProceed(sessionId: string, codes: readonly string[]) {
    const s = this.sessions.get(sessionId);
    if (!s || !codes.length) return;
    const continuity = this.continuityMeta(s);
    for (const code of codes) continuity.proceed[code] = (continuity.proceed?.[code] ?? 0) + 1;
    s.save();
  }

  /** The handoff facts of `session_close` (§22.10); board metadata is added by the caller. */
  handoffOf(sessionId: string) {
    const s = this.sessions.get(sessionId);
    const continuity = s ? this.continuityMeta(s) : { board_writes: 0, dispatches: 0 };
    return { board_written_by_session: continuity.board_writes > 0, dispatches: continuity.dispatches };
  }

  dispatchesOf(sessionId: string) {
    const s = this.sessions.get(sessionId);
    return s ? this.continuityMeta(s).dispatches : 0;
  }

  /** Resolve and persist the running model's context window for `window_pct`. */
  private async resolveWindow(s: ManagedSession) {
    this.requirePiSession(s);
    const source = sourceOfMeta(s.meta);
    if (!source?.provider || !source.model) return;
    const key = `${source.provider}/${source.model}`;
    const continuity = this.continuityMeta(s);
    if (continuity.window_key === key) return;
    const window = await modelContextWindow(source.provider, source.model, path.join(s.dir, "preset-snapshot"));
    continuity.window = window;
    continuity.window_key = key;
    s.save();
  }

  // ---------- source switching: model and connection (§16.14) ----------

  /** The exposed `source` object of one session, with the preset CURRENT for comparison. */
  private sourceViewOf(meta: any) {
    let current: SessionSource | null = null;
    try { current = sourceOfCurrent(meta.agent); } catch { /* a deleted preset has no CURRENT */ }
    const record: SourceRecord | undefined = meta.source
      ?? (() => { const source = sourceOfMeta(meta); return source ? { ...source, confirmed: true } : undefined; })();
    return sourceView(record, current);
  }

  /** `agent_get.sessions` (§16.14.7), counted over the preset's unclosed sessions. */
  sourceOverview(agent: string) {
    let current: SessionSource | null = null;
    try { current = sourceOfCurrent(agent); } catch { /* a deleted preset has no CURRENT */ }
    const live = [...this.sessions.values()].filter((s) => s.meta.agent === agent && s.meta.status !== "closed");
    const by_source_revision: Record<string, number> = {};
    let source_differs = 0, switch_pending = 0;
    for (const s of live) {
      const record = s.meta.source ?? sourceOfMeta(s.meta);
      const revision = record?.preset_revision ?? s.meta.preset_revision ?? "unknown";
      by_source_revision[revision] = (by_source_revision[revision] ?? 0) + 1;
      if (current && record && !sameSourceFields(record, current)) source_differs++;
      if (s.meta.source?.switch?.state === "pending") switch_pending++;
    }
    return { total: live.length, by_source_revision, source_differs, switch_pending };
  }

  /** Applies one target source to several sessions, in order, one recorded outcome each. */
  async applySources(sessionIds: string[], target: SessionSource, commit?: PromiseCommit): Promise<SwitchOutcome[]> {
    if (commit) {
      const head = sessionIds[0];
      if (!head) { commit(() => undefined); return []; }
      const owner = this.get(head);
      const first = await owner.run(async () => {
        await this.refresh(owner);
        owner.set({ source_apply_admission: { session_ids: sessionIds, target, committed_at: Date.now() } }, commit);
        try { return await this.switchSource(owner, target); }
        catch (error) {
          return this.outcome(owner, { state: "rejected", reason: "relaunch_failed", error_code: (error as { code?: string }).code ?? "START_FAILED" });
        }
      });
      const rest = await this.applySources(sessionIds.slice(1), target);
      await owner.run(async () => { owner.set({ source_apply_admission: undefined }); });
      return [first, ...rest];
    }
    const outcomes: SwitchOutcome[] = new Array(sessionIds.length);
    let cursor = 0;
    // A few sessions switch at once; results keep the caller's order.
    const worker = async () => {
      while (cursor < sessionIds.length) {
        const index = cursor++;
        const sessionId = sessionIds[index];
        try { outcomes[index] = await this.applySource(sessionId, target); }
        catch (error) {
          const s = this.sessions.get(sessionId);
          const code = (error as { code?: string })?.code ?? "START_FAILED";
          outcomes[index] = { session_id: sessionId, ...(s?.meta.station ? { station: stationRef(s.meta.station) } : {}),
            state: "rejected", reason: code === "SESSION_NOT_FOUND" ? "session_closed" : "relaunch_failed", error_code: code };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, sessionIds.length) }, worker));
    return outcomes;
  }

  /** Runs inside the session's serial queue, so every switch happens at a turn boundary. */
  async applySource(sessionId: string, target: SessionSource): Promise<SwitchOutcome> {
    const s = this.get(sessionId);
    return s.run(async () => {
      await this.refresh(s);
      return this.switchSource(s, target);
    });
  }

  private outcome(s: ManagedSession, fields: Omit<SwitchOutcome, "session_id" | "station">): SwitchOutcome {
    return { session_id: s.meta.session_id, ...(s.meta.station ? { station: stationRef(s.meta.station) } : {}), ...fields };
  }

  private async switchSource(s: ManagedSession, target: SessionSource): Promise<SwitchOutcome> {
    const from = sourceOfMeta(s.meta);
    if (!from) return this.rejectSwitch(s, target, null, "not_ready", "AGENT_NOT_READY");
    if (!isPiSessionSource(from) || !isPiSessionSource(target)) return this.switchNativeSource(s, target, from);
    if (sameSourceFields(from, target)) {
      s.set({ source: { ...from, confirmed: s.meta.source?.confirmed ?? true,
        switch: { state: "unchanged", target, from, since: Date.now() } } });
      return this.outcome(s, { state: "unchanged" });
    }
    const credential = this.sourceCredentialProblem(s, target);
    if (credential) return this.rejectSwitch(s, target, from, credential.reason, credential.error_code, credential.console_url);
    // Only a live process needs a reachable endpoint now; a recorded switch waits for its wake.
    if (s.host && await this.endpointUnreachable(s.meta.agent, target))
      return this.rejectSwitch(s, target, from, "provider_unavailable", "PROVIDER_UNREACHABLE");
    const readiness = this.sourceReadiness(s.meta.agent, target);
    if (readiness?.pending) return this.markSwitchPending(s, target, from, "awaiting_ready");
    if (readiness?.rejected) return this.rejectSwitch(s, target, from, readiness.rejected.reason, readiness.rejected.error_code);
    if (BUSY.includes(s.meta.status)) return this.markSwitchPending(s, target, from, "busy");
    return this.executeSwitch(s, target, from);
  }

  private async switchNativeSource(s: ManagedSession, target: SessionSource, from: SessionSource, atCommittedBoundary = false): Promise<SwitchOutcome> {
    const kind = sessionSourceKind(target);
    if (!kind || kind === "pi" || !target.connection || !isPiSessionSource(from) &&
      (kind !== sessionSourceKind(from) || target.connection !== from.connection))
      return this.outcome(s, { state: "rejected", reason: "provider_unavailable", error_code: "BACKEND_SESSION_MISMATCH" });
    if (sameSourceFields(from, target)) return this.outcome(s, { state: "unchanged" });
    try { this.connections.native.assertEnabled(target.connection, kind); }
    catch (error) {
      return this.rejectSwitch(s, target, from, "provider_unavailable", (error as { code?: string }).code ?? "BACKEND_UNAVAILABLE");
    }
    if (BUSY.includes(s.meta.status) && !atCommittedBoundary) return this.markSwitchPending(s, target, from, "busy");
    if (s.host) await this.stopProcess(s);
    return this.recordSourceSwitch(s, target, from);
  }

  /** The path table of §16.14.4: no process records, idle switches in place or restarts. */
  private async executeSwitch(s: ManagedSession, target: SessionSource, from: SessionSource): Promise<SwitchOutcome> {
    if (!s.host) return this.recordSourceSwitch(s, target, from);
    if (target.provider === from.provider && (target.connection ?? null) === (from.connection ?? null))
      return this.switchInPlace(s, target, from);
    return this.relaunchSource(s, target, from);
  }

  private markSwitchPending(s: ManagedSession, target: SessionSource, from: SessionSource, reason: string) {
    s.set({ source: { ...from, confirmed: s.meta.source?.confirmed ?? true,
      switch: { state: "pending", target, from, reason, since: Date.now() } } });
    this.emitSessionEvent(s, "source_switch_requested", { from: sourceFields(from), to: sourceFields(target), path: null,
      result: "pending", reason });
    return this.outcome(s, { state: "pending", reason });
  }

  private rejectSwitch(s: ManagedSession, target: SessionSource, from: SessionSource | null, reason: string,
    errorCode?: string, consoleUrl?: string): SwitchOutcome {
    const record = from ?? sourceOfMeta(s.meta);
    if (record) s.set({ source: { ...record, confirmed: s.meta.source?.confirmed ?? true,
      switch: { state: "rejected", target, from: record, reason, ...(errorCode ? { error_code: errorCode } : {}), since: Date.now() } } });
    this.emitSessionEvent(s, "source_switch_rejected", { from: record ? sourceFields(record) : null, to: sourceFields(target),
      path: null, result: "rejected", reason, ...(errorCode ? { error_code: errorCode } : {}) });
    return this.outcome(s, { state: "rejected", reason, ...(errorCode ? { error_code: errorCode } : {}), ...(consoleUrl ? { console_url: consoleUrl } : {}) });
  }


  private async recordSourceSwitch(s: ManagedSession, target: SessionSource, from: SessionSource): Promise<SwitchOutcome> {
    if (!s.archive) return this.writeRecordedSource(s, target, from);
    const old = s.archive;
    const temporary = archiveTemporary(s.dir, "restore");
    const pending = archiveTemporary(old.filename, "tmp");
    try {
      platform.createPrivateDirectory(temporary);
      await old.restore(temporary);
      const staged = new ManagedSession(temporary, structuredClone(s.meta), () => {});
      const outcome = this.writeRecordedSource(staged, target, from);
      if (outcome.state !== "recorded") return outcome;
      await writeArchive(temporary, pending, s.meta.session_id, old.summary);
      await new SessionArchive(pending, s.meta.session_id).verify();
      fs.renameSync(pending, old.filename);
      s.archive = new SessionArchive(old.filename, s.meta.session_id);
      s.meta = staged.meta;
      syncDirectory(sessionsDirectory());
      this.onSave(s, s.meta.status);
      s.notify();
      return outcome;
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
      fs.rmSync(pending, { force: true });
    }
  }

  private writeRecordedSource(s: ManagedSession, target: SessionSource, from: SessionSource): SwitchOutcome {
    try { syncSnapshotSource(s.dir, s.meta.agent, target); }
    catch (error) {
      console.error("Writing source layer", s.meta.session_id, error);
      return this.rejectSwitch(s, target, from, "relaunch_failed", "SOURCE_LAYER_FAILED");
    }
    s.set({ source: { ...target, confirmed: false,
      switch: { state: "recorded", target, from, path: "recorded", since: Date.now() } } });
    // A recorded switch is unconfirmed until the bridge reports it on the next wake.
    this.emitSessionEvent(s, "source_switched", { from: sourceFields(from), to: sourceFields(target), path: "recorded",
      result: "recorded", model_change_id: null });
    return this.outcome(s, { state: "recorded", path: "recorded" });
  }

  /** Same provider and connection: the bridge switches the running model in place. */
  private async switchInPlace(s: ManagedSession, target: SessionSource, from: SessionSource): Promise<SwitchOutcome> {
    // The layer goes first so a model declared only by the target revision can be resolved by the
    // live registry; a refused switch restores the previous declarations.
    let layerChanged = false;
    try { layerChanged = syncSnapshotSource(s.dir, s.meta.agent, target); }
    catch (error) {
      console.error("Writing source layer", s.meta.session_id, error);
      return this.rejectSwitch(s, target, from, "relaunch_failed", "SOURCE_LAYER_FAILED");
    }
    const applied = await this.requestSource(s, target, "in_place");
    if (!applied.ok) {
      if (layerChanged) {
        try { syncSnapshotSource(s.dir, s.meta.agent, from); }
        catch (error) { console.error("Restoring the source layer", s.meta.session_id, error); }
      }
      const reason = applied.error_code === "model_unavailable" ? "model_unavailable" : "relaunch_failed";
      return this.rejectSwitch(s, target, from, reason, applied.error_code ?? "model_unavailable");
    }
    s.set({ source: { ...target, confirmed: true,
      switch: { state: "switched", target, from, path: "in_place", since: Date.now() } } });
    return this.outcome(s, { state: "switched", path: "in_place" });
  }

  /** Credential or provider change: stop, swap the whole source layer, restart on the same history. */
  private async relaunchSource(s: ManagedSession, target: SessionSource, from: SessionSource): Promise<SwitchOutcome> {
    const switchOf = (state: "applying" | "switched" | "rejected", source: SessionSource, extra: Record<string, unknown>) =>
      ({ source: { ...source, confirmed: state === "switched", switch: { state, target, from, path: "relaunch" as SwitchPath, ...extra, since: Date.now() } } });
    try {
      s.set(switchOf("applying", target, {}));
      await this.stopProcess(s);
      this.pump(s);
      this.syncDisk(s);
      syncSnapshotSource(s.dir, s.meta.agent, target);
      await this.launch(s);
      if (s.meta.status === "starting") s.set({ status: "idle" });
      const applied = await this.requestSource(s, target, "relaunch");
      if (!applied.ok) throw new Error(applied.error_code ?? "SOURCE_UNAVAILABLE");
      s.set(switchOf("switched", target, {}));
      return this.outcome(s, { state: "switched", path: "relaunch" });
    } catch (error) {
      const code = (error as { code?: string })?.code ?? (error as Error)?.message?.split(":")[0] ?? "RELAUNCH_FAILED";
      const reason = code === "model_unavailable" ? "model_unavailable" : "relaunch_failed";
      console.error("Relaunching source for", s.meta.session_id, error);
      await this.stopProcess(s).catch(() => {});
      try {
        syncSnapshotSource(s.dir, s.meta.agent, from);
        s.set(switchOf("applying", from, {}));
        await this.launch(s);
        if (s.meta.status === "starting") s.set({ status: "idle" });
        await this.requestSource(s, from, "relaunch");
      } catch (rollback) {
        console.error("Restoring the previous source for", s.meta.session_id, rollback);
      }
      s.set({ source: { ...from, confirmed: Boolean(s.host),
        switch: { state: "rejected", target, from, path: "relaunch", reason, error_code: code, since: Date.now() } } });
      this.emitSessionEvent(s, "source_switch_rejected", { from: sourceFields(from), to: sourceFields(target), path: "relaunch",
        result: "rejected", reason, error_code: code });
      return this.outcome(s, { state: "rejected", reason, error_code: code });
    }
  }

  /** Revisions of pending switches that wait for readiness: the other half of a key's target set. */
  private pendingReadinessTargets(): { agent: string; revision: string }[] {
    const targets: { agent: string; revision: string }[] = [];
    const seen = new Set<string>();
    for (const s of this.sessions.values()) {
      const pending = s.meta.source?.switch;
      if (pending?.state !== "pending" || pending.reason !== "awaiting_ready") continue;
      const revision = pending.target?.preset_revision;
      if (typeof revision !== "string" || !revision) continue;
      const id = `${s.meta.agent}\u0000${revision}`;
      if (seen.has(id)) continue;
      seen.add(id);
      targets.push({ agent: s.meta.agent, revision });
    }
    return targets;
  }

  /** Re-evaluates pending switches at once, e.g. right after a readiness test settled. */
  async settlePendingSourceSwitches(agent?: string) {
    const pending = [...this.sessions.values()].filter((s) => s.meta.source?.switch?.state === "pending"
      && (agent === undefined || s.meta.agent === agent) && !BUSY.includes(s.meta.status));
    await Promise.all(pending.map((s) => s.run(() => this.runPendingSwitch(s))
      .catch((error) => console.error("Settling a pending source switch", s.meta.session_id, error))));
  }

  private async applyNativeBoundarySwitch(s: ManagedSession) {
    const pending = s.meta.source?.switch;
    if (pending?.state !== "pending" || BUSY.includes(s.meta.status) ||
      (isPiSessionSource(s.meta.source) && isPiSessionSource(pending.target))) return;
    await this.runPendingSwitch(s);
    if (!sameSourceFields(s.meta.source, pending.target))
      fail(s.meta.source?.switch?.error_code ?? "BACKEND_UNAVAILABLE");
  }

  /** Executes a persisted pending switch once its boundary arrives (or readiness turns ready). */
  private async runPendingSwitch(s: ManagedSession, batch?: BatchCommit): Promise<void> {
    const pending = s.meta.source?.switch;
    if (!pending || pending.state !== "pending") return;
    const from = sourceOfMeta(s.meta);
    if (!from) return;
    const atCommittedBoundary = Boolean(batch && batch === s.meta.active_batch && !s.execution && !s.nativeRun);
    if (BUSY.includes(s.meta.status) && !atCommittedBoundary) return;
    if (!isPiSessionSource(from) || !isPiSessionSource(pending.target)) {
      await this.switchNativeSource(s, pending.target, from, atCommittedBoundary);
      return;
    }
    const credential = this.sourceCredentialProblem(s, pending.target);
    if (credential) { this.rejectSwitch(s, pending.target, from, credential.reason, credential.error_code, credential.console_url); return; }
    if (s.host && await this.endpointUnreachable(s.meta.agent, pending.target)) {
      this.rejectSwitch(s, pending.target, from, "provider_unavailable", "PROVIDER_UNREACHABLE");
      return;
    }
    const readiness = this.sourceReadiness(s.meta.agent, pending.target);
    if (readiness?.pending) return;
    if (readiness?.rejected) { this.rejectSwitch(s, pending.target, from, readiness.rejected.reason, readiness.rejected.error_code); return; }
    await this.executeSwitch(s, pending.target, from);
  }

  private scheduleSourceSwitch(s: ManagedSession) {
    if (s.sourceSwitchScheduled || s.meta.source?.switch?.state !== "pending") return;
    if (BUSY.includes(s.meta.status)) return;
    const done = this.admission.tryEnter(`session_source:${s.meta.session_id}`);
    if (!done) return;
    s.sourceSwitchScheduled = true;
    queueMicrotask(() => {
      void s.run(() => this.runPendingSwitch(s))
        .catch((error) => console.error("Applying a session source", s.meta.session_id, error))
        .finally(() => {
          // Retries come from tick() every 500 ms; rescheduling here would spin while waiting.
          s.sourceSwitchScheduled = false;
          done();
        });
    });
  }

  /**
   * A recorded switch is confirmed after the process starts and before the first input is
   * delivered; a rejected confirmation rolls the record and layer back to the previous source,
   * which must still pass G1/G2 before the turn may start on it (§16.14.4, 16.9.1).
   */
  private async confirmSourceBeforeTurn(s: ManagedSession, operation: string, args: unknown) {
    const record = s.meta.source as SourceRecord | undefined;
    if (!record || record.confirmed !== false) return;
    const pending = record.switch;
    const route = pending?.path ?? "recorded";
    const applied = await this.requestSource(s, record, route);
    if (applied.ok) {
      s.set({ source: { ...record, confirmed: true, ...(pending ? { switch: { ...pending, state: "switched", path: route } } : {}) } });
      return;
    }
    const from = pending?.from;
    if (!from) {
      s.set({ status: "failed", error_code: "SOURCE_UNAVAILABLE", last_error: "The session source could not be applied" });
      fail("SOURCE_UNAVAILABLE", "The session source could not be applied");
      return;
    }
    // A provider or connection rollback needs the old credentials, which this process only has if
    // it starts from the previous source layer.
    const reload = from.provider !== record.provider || (from.connection ?? null) !== (record.connection ?? null);
    if (reload) {
      await this.stopProcess(s);
      this.pump(s);
      this.syncDisk(s);
    }
    try { syncSnapshotSource(s.dir, s.meta.agent, from); }
    catch (error) {
      s.set({ status: "failed", error_code: "SOURCE_LAYER_FAILED", last_error: String(error) });
      throw error;
    }
    s.set({ source: { ...from, confirmed: false,
      switch: { state: "applying", target: record, from, path: route, since: Date.now() } } });
    if (reload) {
      try { await this.launch(s); }
      catch (error) {
        s.set({ source: { ...from, confirmed: false,
          switch: { state: "rejected", target: record, from, path: route, reason: "model_unavailable",
            error_code: "SOURCE_UNAVAILABLE", since: Date.now() } } });
        throw error;
      }
    }
    const back = await this.requestSource(s, from, route);
    s.set({ source: { ...from, confirmed: back.ok,
      switch: { state: "rejected", target: record, from, path: route, reason: "model_unavailable",
        error_code: applied.error_code ?? "model_unavailable", since: Date.now() } } });
    if (!back.ok) {
      s.set({ status: "failed", error_code: "SOURCE_UNAVAILABLE", last_error: "Neither the new nor the previous source could be applied" });
      fail("SOURCE_UNAVAILABLE", "Neither the new nor the previous source could be applied");
      return;
    }
    this.emitSessionEvent(s, "source_switch_rejected", { from: sourceFields(record), to: sourceFields(from), path: route,
      result: "rejected", reason: "model_unavailable", error_code: applied.error_code ?? "model_unavailable" });
    // The previous source must still pass G1/G2; otherwise the turn is not delivered (16.9.1).
    this.gateSnapshot(s, operation, args);
  }

  /** Asks the bridge to put the live model on one source and waits for its answer. */
  private async requestSource(s: ManagedSession, source: SessionSource, route: SwitchPath) {
    this.sources.requirePi(source);
    const requestId = `src_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const requestFile = path.join(s.dir, "inbox", "source-request.json");
    const resultFile = path.join(s.dir, "inbox", "source-result.json");
    fs.rmSync(resultFile, { force: true });
    writeJson(requestFile, { request_id: requestId, path: route, source: { ...sourceFields(source), preset_revision: source.preset_revision } });
    let result: any = null;
    try {
      const arrived = await this.waitFor(s, () => readJson(resultFile)?.request_id === requestId, SOURCE_TIMEOUT_MS);
      result = arrived ? readJson(resultFile) : null;
    } finally {
      // A finished request never replays on the next launch, which could otherwise resurrect a
      // target that a rollback already abandoned.
      fs.rmSync(requestFile, { force: true });
    }
    if (!result) return { ok: false as const, error_code: "SOURCE_TIMEOUT" };
    return { ok: Boolean(result.ok), error_code: (result.error_code as string | undefined) ?? null,
      model_change_id: (result.model_change_id as string | null | undefined) ?? null };
  }

  private sourceCredentialProblem(s: ManagedSession, target: SessionSource):
    { reason: string; error_code: string; console_url?: string } | null {
    const base = this.connections.consoleUrl;
    if (target.connection) {
      let meta: { provider?: string; status?: string };
      try { meta = this.connections.get(target.connection); }
      catch { return { reason: "provider_unavailable", error_code: "CONNECTION_NOT_FOUND" }; }
      if (meta.provider !== target.provider) return { reason: "model_unavailable", error_code: "MODEL_NOT_IN_PROVIDER" };
      // An active connection may still lack its private credential file: never stop the old
      // process before this is known to be usable (0.3 I11, "先验后换").
      if (meta.status !== "active" || !fs.existsSync(store.connectionAuthFile(target.connection)))
        return { reason: "auth_required", error_code: "NEEDS_HUMAN_AUTH", console_url: `${base}/connections` };
      return null;
    }
    let dir = path.join(s.dir, "preset-snapshot");
    try { dir = store.current(s.meta.agent, target.preset_revision).dir; } catch { /* keep the snapshot */ }
    if (!hasLocalModelEndpoint(dir, target.provider, target.model))
      return { reason: "auth_required", error_code: "NEEDS_HUMAN_AUTH", console_url: `${base}/connections` };
    return null;
  }

  /** Readiness applies to the preset CURRENT; an older source revision keeps working as recorded. */
  private sourceReadiness(agent: string, target: SessionSource):
    { pending?: boolean; rejected?: { reason: string; error_code: string } } | null {
    let currentRevision: string;
    try { currentRevision = store.current(agent).rev; } catch { return null; }
    if (target.preset_revision !== currentRevision) return null;
    let status: { readiness: string; last_test?: { error?: string }; retry?: unknown };
    try { status = this.readiness.status(agent); } catch { return null; }
    if (status.readiness === "ready") return null;
    // A network retry chain keeps the target pending; it must never cancel `awaiting_ready`.
    if (status.readiness === "testing" || status.retry) return { pending: true };
    // A probe that failed because nothing answered the endpoint is an unreachable provider, not
    // an unready preset (§16.14.6). Endpoints we can probe directly are classified before this.
    const failure = status.last_test?.error;
    if (typeof failure === "string" && NETWORK_FAILURE.test(failure) && !this.sourceEndpoint(agent, target))
      return { rejected: { reason: "provider_unavailable", error_code: "PROVIDER_UNREACHABLE" } };
    return { rejected: { reason: "not_ready", error_code: "AGENT_NOT_READY" } };
  }

  /** The base URL the target source will actually call: the revision's models.json, else the connection. */
  private sourceEndpoint(agent: string, target: SessionSource): URL | null {
    let declared: unknown;
    try {
      const models = readJson(path.join(store.current(agent, target.preset_revision).dir, "models.json"));
      const provider = models?.providers?.[target.provider];
      const selected = Array.isArray(provider?.models) ? provider.models.find((entry: any) => entry?.id === target.model) : undefined;
      declared = selected?.baseUrl ?? provider?.baseUrl;
    } catch { /* the revision may be gone; fall back to the connection */ }
    if (typeof declared !== "string" || !declared) {
      if (target.connection) {
        try {
          const meta = this.connections.get(target.connection);
          declared = meta.base_url;
        } catch { /* a missing connection is reported as CONNECTION_NOT_FOUND */ }
      }
    }
    if (typeof declared !== "string" || !declared) return null;
    try { return new URL(declared); } catch { return null; }
  }

  /** True when the target endpoint refuses connections; cached briefly so several sessions do not all probe. */
  private async endpointUnreachable(agent: string, target: SessionSource): Promise<boolean> {
    const endpoint = this.sourceEndpoint(agent, target);
    if (!endpoint) return false;
    const key = endpoint.href;
    const cached = this.endpointProbes.get(key);
    if (cached && Date.now() - cached.at < ENDPOINT_PROBE_TTL_MS) return !cached.reachable;
    const reachable = await probeEndpoint(endpoint);
    this.endpointProbes.set(key, { at: Date.now(), reachable });
    return !reachable;
  }

  /** Source events share events.jsonl with the bridge; one line per event keeps appends atomic. */
  private emitSessionEvent(s: ManagedSession, type: string, data: Record<string, unknown>) {
    try {
      fs.appendFileSync(s.file("events.jsonl"), JSON.stringify({ ts: Date.now(), instance_id: s.meta.instance_id ?? null, type, ...data }) + "\n");
    } catch (error) { console.error("Recording a source event", s.meta.session_id, error); }
  }

  private toHistory(s: ManagedSession, e: any, inline: boolean, images: any[], thinking: "omit" | "include") {
    // Pi appends a model_change entry on setModel; readers see it as the moment the source changed.
    if (e.type === "model_change")
      return { id: e.id, type: "source_change", kind: "source_change", provider: e.provider ?? null, model: e.modelId ?? null,
        at: e.timestamp ?? null, summary: `${e.provider ?? ""}/${e.modelId ?? ""}` };
    const m = e.message;
    if (!m) return { id: e.id, type: e.type, summary: e.summary ?? null, timestamp: e.timestamp };
    let omitted = 0;
    const publicText = (text: unknown) => m.role === "user" && typeof text === "string" ? publicDispatchText(text) : text;
    const content = !Array.isArray(m.content) ? publicText(m.content) : m.content.flatMap((c: any, i: number) => {
      if (c.type === "thinking") {
        if (thinking === "include") return [thinkingPart(c)];
        omitted++;
        return [];
      }
      if (c.type === "text") { const { textSignature: _, ...text } = c; return [{ ...text, text: publicText(text.text) }]; }
      if (c.type === "toolCall") { const { thoughtSignature: _, ...call } = c; return [call]; }
      if (c.type !== "image") return [c];
      const buf = Buffer.from(c.data, "base64");
      const file = path.join(s.dir, "artifacts", `${e.id}_${i}${EXT[c.mimeType] ?? ".bin"}`);
      if (!s.archive && !fs.existsSync(file)) fs.writeFileSync(file, buf);
      if (inline && buf.length <= 2 * MB) images.push({ type: "image", data: c.data, mimeType: c.mimeType });
      return [{ type: "image_ref", artifact_path: file, mime_type: c.mimeType, byte_size: buf.length }];
    });
    return { id: e.id, type: e.type, role: m.role, content, timestamp: e.timestamp,
      ...(m.role === "toolResult" ? { tool_name: m.toolName ?? null, tool_call_id: m.toolCallId ?? null, is_error: Boolean(m.isError) } : {}),
      ...(m.role === "assistant" ? { stop_reason: (m.stopReason === "aborted" &&
        ((s.meta.turn_events ?? []).some((event: SteerEvent) => event.segment_leaf_id === e.id) ||
          s.meta.segment_transition?.segment_leaf_id === e.id)) ? "steer" : m.stopReason ?? null } : {}),
      ...(omitted ? { thinking_omitted: omitted } : {}) };
  }

  snapshotTextAttachments(attachments: any[] = [], workspace: string) {
    const text = new Map<number, { value: string; size: number }>();
    let total = 0;
    for (const [index, attachment] of attachments.entries()) {
      if (attachment.type !== "text_file") continue;
      try {
        if (!path.isAbsolute(workspace)) throw new Error();
        const file = this.resolveAttachment(attachment.path, workspace);
        const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
        try {
          const stat = fs.fstatSync(fd);
          if (!stat.isFile() || stat.size > MB) throw new Error();
          const bytes = Buffer.allocUnsafe(MB + 1);
          let size = 0;
          while (size <= MB) {
            const count = fs.readSync(fd, bytes, size, bytes.length - size, null);
            if (!count) break;
            size += count;
          }
          total += size;
          if (size > MB || total > 25 * MB) throw new Error();
          text.set(index, { value: bytes.toString("utf8", 0, size), size });
        } finally { fs.closeSync(fd); }
      } catch {
        fail("INVALID_ARGUMENT", "attachments", { field: `attachments[${index}]` });
      }
    }
    return text;
  }

  /** Turns prompt + attachments into one envelope. workspace=null (JaXon) accepts only absolute paths. */
  private buildContent(prompt: string, attachments: any[] = [], workspace: string | null,
    checked?: ReturnType<SessionSupervisor["snapshotTextAttachments"]>): Content {
    let text = prompt;
    const images: Exclude<Content, string> = [];
    let total = 0;
    for (const [index, a] of attachments.entries()) {
      if (a === null) continue;
      try {
        const snapshot = checked?.get(index);
        if (snapshot) {
          total += snapshot.size;
          text += `\n\n<attachment path="${a.path}">\n${snapshot.value}\n</attachment>`;
          continue;
        }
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
