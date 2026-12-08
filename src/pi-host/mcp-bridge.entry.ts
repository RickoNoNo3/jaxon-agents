import { randomUUID } from "node:crypto";
import { getCurrentSystemMessage, type UserMessage } from "@earendil-works/pi-ai";
import { readMedia } from "../sessions/attachment-object.ts";
import type { AttachmentRecord } from "../sessions/attachments.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import type { DispatchMeta } from "../dispatch/presentation.ts";
import { createHash } from "node:crypto";
import { forgetSelfOnExit, registerChild } from "../platform/children.ts";
import { AgentSession, type ContextEventResult, type ContextWithSystemEvent, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BATCH_TRIGGER, type BatchState } from "../sessions/merged-batch.ts";
import { ThinkingStream } from "./thinking-stream.ts";
import { assistantText, contentSha256, findPersistedUser } from "./history-reader.ts";
import { displayText, FREEZE_MEMBER_CONTEXT, LAZY_CONTEXT_PROMPT_VERSION, MEMBER_CONTEXT_SECTION, renderBlock, verifiedTurn, type ContextAck, type ContextBlock } from '../stations/context-blocks.ts';
import { operation } from '../stations/member-control.ts';
import { getBlockedTerms } from "../dispatch/settings.ts";
import { StationStore } from "../stations/station-store.ts";
import { blockedAssistantText, blockedTermPolicy, blockedToolText, blockedWarningLine,
  uniqueBlockedWarnings, warnBlockedOutput, type BlockedTermWarning } from "../dispatch/blocked-terms.ts";

let nativeRetryEvent: ((event: any) => void) | undefined;
const retryBridgedSessions = new WeakSet<AgentSession>();
const sessionsByFile = new Map<string, WeakRef<AgentSession>>();
// Observes native events without participating in the retry decision or changing stream options.
const subscribe = AgentSession.prototype.subscribe;
AgentSession.prototype.subscribe = function (listener) {
  if (this.sessionFile) sessionsByFile.set(this.sessionFile, new WeakRef(this));
  if (!retryBridgedSessions.has(this)) {
    retryBridgedSessions.add(this);
    subscribe.call(this, event => nativeRetryEvent?.(event));
  }
  return subscribe.call(this, listener);
};

/**
 * Injected by the harness into every Pi process. Reads prompt envelopes from the session inbox
 * and reports lifecycle events to events.jsonl. The turn state file only moves forward:
 * staged -> dispatched; it never falls back once sendUserMessage was called.
 * Whether the user message reached session.jsonl is decided by the host from the file on disk.
 */
export default function mcpBridge(pi: ExtensionAPI) {
  const provider = process.env.JAXON_READINESS_PROVIDER;
  const model = process.env.JAXON_READINESS_MODEL;
  if (provider && model) {
    const checkModel = (_event: unknown, ctx: ExtensionContext) => {
      const registered = ctx.modelRegistry.find(provider, model);
      const exact = registered?.provider === provider && registered.id === model;
      if (exact && ctx.model?.provider === provider && ctx.model.id === model) return;

      // Pi can start with a fallback model, and it catches ordinary extension errors.
      // Exit the dedicated one-shot probe before sending anything to the wrong model.
      const reason = exact ? "Pi did not select the configured model" : "Configured model was not found";
      try { fs.writeSync(process.stderr.fd, `${reason}: ${provider}/${model}\n`); }
      finally { process.exit(1); }
    };
    pi.on("session_start", checkModel);
    pi.on("before_agent_start", checkModel);
  }

  // Clerk is a stateless one-shot consumer: its explicit custom prompt is the complete system input.
  // Other Pi sessions retain the normal working-directory and structured prompt sections.
  if (process.env.JAXON_CLERK === "1") pi.on("before_agent_start", (event: any) => {
    const options = event.systemPromptOptions;
    if (typeof options.customPrompt === "string") options.forceSystemPrompt = options.customPrompt;
  });

  // Pi appends a system message whenever a structured prompt section changes. The harness `mcp_servers`
  // section alternates between with/without its one-line server descriptions while codemode
  // connections settle, which otherwise adds an empty system entry on every turn. Canonicalise it to
  // the stable name list: server names and their reach stay, only the advisory summary is dropped.
  pi.on("before_agent_start", (event: any) => {
    const sections = event?.systemPromptOptions?.sections;
    if (sections && typeof sections.mcp_servers === "string")
      sections.mcp_servers = sections.mcp_servers.split("\n")
        .map((line: string) => line.startsWith("- ") ? line.replace(/: [\s\S]*$/, "") : line).join("\n");
  });

  const eventFile = process.env.MCP_EVENT_FILE;
  const inboxDir = process.env.MCP_INBOX_DIR!;
  const instanceId = process.env.MCP_INSTANCE_ID ?? "inst_unknown";
  if (!eventFile) return;
  // The PTY protocol does not report a PID until Pi emits readiness.
  if (process.env.MCP_INSTANCE_ID) {
    const state = path.resolve(path.dirname(eventFile), "../..");
    forgetSelfOnExit(state, registerChild(state, process.pid, { kind: "pi", instance_id: instanceId }));
  }
  const activityPreview = process.env.MCP_MEMBER_TOKEN ? path.join(path.dirname(eventFile), 'activity-preview.json') : null;

  let seq = 0;
  let turnId: string | null = null;
  let retryWaiting: { attempt: number; maxAttempts: number; delayMs: number } | null = null;
  let lastStreamActivity = 0;
  let lastPreviewBucket = -1;
  let lastPreviewWrite = 0;
  let previewMessageTurn: string | null = null;
  let previewMessageIndex = -1;
  let lastCheckpointPreview = 0;
  const checkpointPreview = path.join(path.dirname(eventFile), 'checkpoint-preview.json');
  const clearCheckpointPreview = () => { try { fs.rmSync(checkpointPreview, { force: true }); } catch {} };
  type MediaDescriptor = Pick<AttachmentRecord, "attachment_id" | "media_type" | "bytes" | "sha256" | "display_name">;
  let activeMediaToken: string | undefined;
  let acceptedMedia = false;
  let mediaFailed = false;
  let pending: { attachments?: MediaDescriptor[]; media_token?: string; turnId: string; matchKey: string; origin?: 'cue' | 'context_update'; context_baseline_ack?: ContextAck;
    baseline_epoch?: number; dispatchProjection?: string; dispatch_meta?: DispatchMeta; cueCommit?: Record<string, unknown> } | null = null;
  let batchRun: { id: string; attempt: string; seenSettled: boolean } | undefined;
  let syncTurn = false;
  let syncToolBlocked = false;
  let flushedSyncTurn: string | null = null;
  let pendingCueFlush = false;
  const emit = (type: string, data: Record<string, unknown> = {}, ctx?: any) => {
    try {
      const rec = { seq: ++seq, ts: Date.now(), instance_id: instanceId, turn_id: turnId, ...(batchRun ? { batch_id: batchRun.id, attempt_id: batchRun.attempt } : {}), type, leaf_id: ctx?.sessionManager.getLeafId() ?? null, ...data };
      fs.appendFileSync(eventFile, JSON.stringify(rec) + "\n");
    } catch {}
  };
  nativeRetryEvent = (event: any) => {
    if (event?.type === "auto_retry_start") {
      retryWaiting = { attempt: event.attempt, maxAttempts: event.maxAttempts, delayMs: event.delayMs };
      emit("auto_retry_start", { attempt: event.attempt, max_attempts: event.maxAttempts, delay_ms: event.delayMs });
    } else if (event?.type === "auto_retry_end") {
      retryWaiting = null;
      emit("auto_retry_end", { success: Boolean(event.success), attempt: event.attempt });
    }
  };
  const writeState = (p: string, rec: Record<string, unknown>) => {
    fs.writeFileSync(`${p}.tmp.${process.pid}`, JSON.stringify({ ...rec, instance_id: instanceId, updated_at: Date.now() }));
    fs.renameSync(`${p}.tmp.${process.pid}`, p);
  };
  const thinking = new ThinkingStream(state => {
    const file = path.join(path.dirname(eventFile), 'thinking-stream.json');
    try {
      fs.writeFileSync(`${file}.tmp.${process.pid}`, JSON.stringify({ ...state, instance_id: instanceId }), {mode:0o600});
      fs.renameSync(`${file}.tmp.${process.pid}`, file);
    } catch {}
  });
  // The preview feeds coarse topic fingerprints: write it at most once a second, but always
  // the moment the streamed length crosses a 400-character bucket (chunks alone must not).
  const writePreview = (message: any) => {
    if (!activityPreview || !turnId) return;
    const raw = assistantText(message).trim();
    if (!raw) return;
    const bucket = Math.floor(raw.length / 400);
    const now = Date.now();
    if (bucket === lastPreviewBucket && now - lastPreviewWrite < 1_000) return;
    lastPreviewBucket = bucket;
    lastPreviewWrite = now;
    const full = [...raw];
    try { writeState(activityPreview, { active_turn_id:turnId, turn_id:turnId,
      ...(previewMessageTurn === turnId && previewMessageIndex >= 0 ? { message_index: previewMessageIndex } : {}),
      text:full.slice(-600).join(""), chars:raw.length }); } catch {}
  };

  const sessionDir = path.dirname(eventFile);
  const flushHistory = () => {
    const fd = fs.openSync(path.join(sessionDir, 'session.jsonl'), 'r+');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  };
  const desired = (source: any) => ({ provider: source.provider, model: source.model, thinking: source.thinking ?? "", connection: source.connection ?? null });

  // ---- source layer: model and connection (PLAN §16.14) ----
  // meta.json holds the authoritative record; this extension makes the live session match it and
  // answers daemon requests for an in-place switch through inbox/source-request.json.
  const sourceRequestFile = path.join(inboxDir, "source-request.json");
  const sourceResultFile = path.join(inboxDir, "source-result.json");
  const metaFile = path.join(sessionDir, "meta.json");
  let latestCtx: any = null;
  const cueSteerFile = path.join(inboxDir, 'cue-steer.json');
  const contextSteerFile = path.join(inboxDir, 'context-steer.json');
  const memberId = process.env.MCP_SESSION_ID;
  const compactRatio = Number(process.env.JAXON_CONTEXT_COMPACTION_RATIO ?? '0.55');
  const needsCompaction = (ctx: ExtensionContext) => Boolean(memberId && Number.isFinite(compactRatio) && compactRatio > 0 &&
    (ctx.getContextUsage()?.percent ?? 0) >= compactRatio * 100);
  let lazyMemberPrompt: string | undefined;
  if (memberId) {
    const binding = path.join(sessionDir, 'embedded-system.json');
    const current = fs.existsSync(binding) ? JSON.parse(fs.readFileSync(binding, 'utf8')) : null;
    if (current?.embedded_prompt_version === LAZY_CONTEXT_PROMPT_VERSION) {
      lazyMemberPrompt = current.system_prompt;
      if (typeof lazyMemberPrompt !== 'string' || !lazyMemberPrompt) throw new Error('MEMBER_CONTEXT_UNAVAILABLE');
      pi.on('before_agent_start', ({ systemPromptOptions }) => {
        // Returning systemPrompt installs Pi's post-transform forced projection,
        // which throws away the request-local managed section.
        systemPromptOptions.forceSystemPrompt = undefined;
        systemPromptOptions.customPrompt = lazyMemberPrompt;
        systemPromptOptions.appendSystemPrompt = '';
        systemPromptOptions.contextFiles = [];
        systemPromptOptions.skills = [];
        systemPromptOptions.sections = {};
      });
    } else {
      const systemPrompt = current?.embedded_prompt_version === 2 ? current.system_prompt : fs.readFileSync(path.join(sessionDir, 'embedded-system.txt'), 'utf8');
      pi.on('before_agent_start', () => ({ systemPrompt }));
    }
    let manual = false;
    pi.on('session_before_compact', () => manual ? undefined : { cancel: true });
    pi.registerCommand('jaxon-compact', {
      description: 'Internal',
      async handler(id, ctx) {
        const result = path.join(inboxDir, 'context-compaction.json');
        const finish = (state: string, reason?: string) => writeState(result, { id, state, reason });
        if (manual || !ctx.isIdle()) return finish('skipped', 'host_busy');
        if (!needsCompaction(ctx)) return finish('skipped', 'below_threshold');
        manual = true;
        const failed = () => { manual = false; finish('failed', 'compaction_error'); };
        try {
          ctx.compact({ onComplete: () => {
            manual = false;
            try { flushHistory(); }
            catch { return finish('failed', 'history_flush_error'); }
            finish('committed');
          }, onError: failed });
        } catch { failed(); }
      },
    });
  }
  pi.on('session_before_compact', () => batchRun ? { cancel: true } : undefined);
  pi.on('context', (event, ctx) => {
    if (!process.env.MCP_INSTANCE_ID) return;
    const entries = ctx.sessionManager.getBranch();
    let duplicate: { session_id: string; leaf: string } | undefined;
    try { duplicate = JSON.parse(fs.readFileSync(metaFile, 'utf8')).duplicated_from; } catch { /* no copied history */ }
    const copied = duplicate ? entries.findIndex(entry => entry.id === duplicate!.leaf) : -1;
    const copiedBoardCalls = new Set<string>();
    for (const entry of entries.slice(0, copied + 1)) {
      if (entry.type !== 'message' || entry.message.role !== 'assistant') continue;
      for (const part of entry.message.content) if (part.type === 'toolCall' && part.name === 'board_write') copiedBoardCalls.add(part.id);
    }
    const reset = entries.findLastIndex(entry => entry.type === 'compaction');
    const byKey = new Map<string, any>();
    const key = (message: any) => `${message.timestamp}:${contentSha256(message.content)}`;
    for (let i = 1; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.type !== 'message' || entry.message.role !== 'user') continue;
      const k = key(entry.message);
      const parent = entries[i - 1];
      const data = verifiedTurn(entry, parent, i <= copied ? duplicate!.session_id : path.basename(sessionDir)) && parent.type === 'custom'
        ? parent.data : null;
      byKey.set(k, byKey.has(k) ? null : data && { data, visible: i > reset && i > copied });
    }
    const mapText = (content: any, project: (value: string) => string) => typeof content === 'string' ? project(content)
      : Array.isArray(content) ? content.map(part => part.type === 'text' ? { ...part, text: project(part.text) } : part) : content;
    let pendingGroup: string | undefined;
    try { pendingGroup = JSON.parse(fs.readFileSync(metaFile, 'utf8')).cue_group?.id; } catch { /* no precommitted group */ }
    const triggered = new Set(entries.flatMap(entry => entry.type === 'custom_message' && entry.customType === BATCH_TRIGGER
      && typeof (entry.details as { batch_id?: unknown })?.batch_id === 'string' ? [(entry.details as { batch_id: string }).batch_id] : []));
    const deferred = new Map<string, UserMessage>();
    let skippingFailedAttempt = false;
    return { messages: event.messages.flatMap((message): typeof event.messages => {
      if (message.role === 'custom' && message.customType === BATCH_TRIGGER) {
        const details = message.details as { batch_id?: string; attempt_id?: string } | undefined;
        if (batchRun && details?.batch_id === batchRun.id) skippingFailedAttempt = details.attempt_id !== batchRun.attempt;
        const user = details?.batch_id ? deferred.get(details.batch_id) : undefined;
        if (user && details?.batch_id) deferred.delete(details.batch_id);
        return user ? [user] : [];
      }
      if (skippingFailedAttempt) return [];
      if (message.role === 'custom' && message.customType === 'jaxon.station_delta') return [];
      if (message.role === 'user') {
        const record = byKey.get(key(message));
        const batch = record?.data.merged_batch;
        const current = batch && batch.batch_id === batchRun?.id;
        let output: UserMessage;
        if (record?.visible && current && record.data.batchOutboundParts) output = { ...message, content: record.data.batchOutboundParts };
        else if (record?.visible && ((!lazyMemberPrompt && record.data.origin === 'context_update') ||
            (record.data.origin === 'cue' && (current || !batch && record.data.turn_id === turnId)))) output = message;
        else if (record?.data.batchOutboundParts) output = { ...message, content: mapText(record.data.batchOutboundParts, displayText) };
        else output = { ...message, content: mapText(message.content, record?.data.dispatchProjection !== undefined
          ? () => record.data.dispatchProjection : displayText) };
        if (record?.visible && batch?.independent && (batch.independent.group === pendingGroup || triggered.has(batch.batch_id))) {
          deferred.set(batch.batch_id, output);
          return [];
        }
        return [output];
      }
      const copiedText = (value: unknown): typeof event.messages => [{ role: 'user', timestamp: message.timestamp,
        content: [{ type: 'text', text: displayText(JSON.stringify({ session_id: duplicate?.session_id, board_write: value })) }] }];
      if (message.role === 'toolResult' && message.toolName === 'board_write' && copiedBoardCalls.has(message.toolCallId))
        return copiedText(message.content);
      if (message.role === 'toolResult' || message.role === 'custom') return [{ ...message, content: mapText(message.content, displayText) }];
      if (message.role === 'branchSummary' || message.role === 'compactionSummary') return [{ ...message, summary: displayText(message.summary) }];
      if (message.role === 'assistant') {
        const archived = message.content.filter(part => part.type === 'toolCall' && part.name === 'board_write' && copiedBoardCalls.has(part.id));
        const content = message.content.filter(part => !archived.includes(part)).map(part =>
          part.type === 'text' && !part.textSignature ? { ...part, text: displayText(part.text) } : part);
        return [...(content.length ? [{ ...message, content }] : []), ...(archived.length ? copiedText(archived) : [])];
      }
      return [message];
    }) };
  });
  const runningTools = new Set<string>();
  let stoppedForCue: string | null = null;
  let waitingForInput = false;
  const stopForCue = (ctx: ExtensionContext) => {
    if (!turnId || waitingForInput || runningTools.size || stoppedForCue === turnId || ctx.isIdle()) return false;
    try {
      const matches = [contextSteerFile, cueSteerFile].some(file => {
        try {
          const request = JSON.parse(fs.readFileSync(file, 'utf8'));
          return request.instance_id === instanceId && request.turn_id === turnId;
        } catch { return false; }
      });
      if (!matches) return false;
      ctx.abort();
      stoppedForCue = turnId;
      return true;
    } catch { return false; }
  };
  let answeredRequest: string | null = null;

  const recordSource = (): any | null => {
    try {
      const source = JSON.parse(fs.readFileSync(metaFile, "utf8"))?.source;
      return source && typeof source.provider === "string" && typeof source.model === "string" ? source : null;
    } catch { return null; }
  };
  const liveModel = (ctx: any) => ctx?.model ? { provider: ctx.model.provider, model: ctx.model.id } : null;
  const runsOn = (ctx: any, source: any) => {
    const live = liveModel(ctx);
    return Boolean(live && live.provider === source.provider && live.model === source.model);
  };
  const emitSource = (type: string, data: Record<string, unknown>, ctx?: any) => {
    try {
      const rec = { seq: ++seq, ts: Date.now(), instance_id: instanceId, turn_id: null, type, leaf_id: ctx?.sessionManager?.getLeafId?.() ?? null, ...data };
      fs.appendFileSync(eventFile, JSON.stringify(rec) + "\n");
    } catch {}
  };

  let sourceQueue: Promise<unknown> = Promise.resolve();
  const serialized = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = sourceQueue.then(fn, fn);
    sourceQueue = next.catch(() => {});
    return next;
  };

  /** The last native model_change the session file records, or null for a fresh session. */
  const lastModelChange = (ctx: any) => {
    const entries: any[] = ctx?.sessionManager?.getEntries?.() ?? [];
    return [...entries].reverse().find((entry: any) => entry?.type === "model_change") ?? null;
  };
  const historyOn = (ctx: any, source: any) => {
    const change = lastModelChange(ctx);
    return Boolean(change && change.provider === source.provider && change.modelId === source.model);
  };
  /**
   * The model the session file itself restores: the last model_change or assistant message.
   * Pi may come back on settings.json defaults while the history still names the old model,
   * so both must agree with the record before the source counts as applied (MS4/MS5/MS12).
   */
  const persistedModel = (ctx: any) => {
    const entries: any[] = ctx?.sessionManager?.getBranch?.() ?? ctx?.sessionManager?.getEntries?.() ?? [];
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index];
      if (entry?.type === "model_change" && typeof entry.provider === "string" && typeof entry.modelId === "string")
        return { provider: entry.provider, model: entry.modelId };
      const message = entry?.message;
      if (message?.role === "assistant" && typeof message.provider === "string" && typeof message.model === "string")
        return { provider: message.provider, model: message.model };
    }
    return null;
  };
  const persistedOn = (ctx: any, source: any) => {
    const persisted = persistedModel(ctx);
    // A session without history has nothing to restore, so only the live model has to match.
    return persisted === null || (persisted.provider === source.provider && persisted.model === source.model);
  };

  /**
   * Puts the live model on one source. `audit` makes the session file record the switch even when
   * Pi already restored the target model from settings: a relaunch or a recorded switch must leave
   * a model_change for the target before the first delivered turn (§16.14.4 step 6, MS4/MS5).
   * `from` is the persisted model, so an event never reports the switch as from === to.
   */
  const applySource = async (ctx: any, source: any, audit = false) => {
    const from = persistedModel(ctx) ?? liveModel(ctx);
    const find = () => ctx?.modelRegistry?.find?.(source.provider, source.model);
    let target = find();
    if (!target) {
      // A source change may rewrite models.json; reload before declaring the model missing.
      try { await ctx?.modelRegistry?.refresh?.(); } catch {}
      target = find();
    }
    if (!target) return { ok: false as const, error_code: "model_unavailable", from };
    const aligned = runsOn(ctx, source) && persistedOn(ctx, source);
    if (!aligned || (audit && !historyOn(ctx, source))) {
      let switched = false;
      try { switched = await pi.setModel(target); } catch { switched = false; }
      if (!switched) return { ok: false as const, error_code: "model_unavailable", from };
    }
    if (source.thinking) { try { pi.setThinkingLevel(source.thinking as any); } catch {} }
    if (!runsOn(ctx, source)) return { ok: false as const, error_code: "model_unavailable", from };
    return { ok: true as const, model_change_id: lastModelChange(ctx)?.id ?? null, from, to: liveModel(ctx) };
  };

  /** Answers one daemon request; true when this call answered it (the record catches up after). */
  const answerSourceRequest = async (ctx: any): Promise<boolean> => {
    let request: any;
    try { request = JSON.parse(fs.readFileSync(sourceRequestFile, "utf8")); } catch { return false; }
    if (!request?.request_id || !request.source || request.request_id === answeredRequest) return false;
    answeredRequest = request.request_id;
    const source = request.source;
    const route = request.path ?? null;
    emitSource("source_switch_requested", { from: liveModel(ctx), to: desired(source), path: route }, ctx);
    // The daemon asked for this source explicitly: always leave a model_change for it.
    const result = await applySource(ctx, source, true);
    writeState(sourceResultFile, { request_id: request.request_id, path: route, ok: result.ok,
      ...(result.ok ? { model_change_id: result.model_change_id, applied: result.to } : { error_code: result.error_code }) });
    emitSource(result.ok ? "source_switched" : "source_switch_rejected", { from: result.from,
      to: result.ok ? result.to : desired(source), path: route, result: result.ok ? "switched" : "rejected",
      model_change_id: result.ok ? result.model_change_id : null, ...(result.ok ? {} : { error_code: result.error_code }) }, ctx);
    try { fs.rmSync(sourceRequestFile, { force: true }); } catch {}
    return true;
  };

  /** Compares the persisted model with the record; a divergence is aligned before the next turn. */
  const reconcileSource = async (ctx: any) => {
    const source = recordSource();
    if (!source) return;
    // An unconfirmed record belongs to the daemon: it drives the switch through a request, so a
    // passive reconcile here would perform it first and report from === to (MS4/MS5).
    if (source.confirmed === false) return;
    if (runsOn(ctx, source) && persistedOn(ctx, source)) return;
    const result = await applySource(ctx, source);
    emitSource(result.ok ? "source_reconciled" : "source_switch_rejected", { from: result.from,
      to: result.ok ? result.to : desired(source), result: result.ok ? "reconciled" : "rejected",
      model_change_id: result.ok ? result.model_change_id : null, ...(result.ok ? {} : { error_code: result.error_code }) }, ctx);
  };

  const syncSource = async (ctx: any) => {
    latestCtx = ctx ?? latestCtx;
    // A just-answered request moves the live model before the daemon writes the new record;
    // reconciling in the same pass would revert it, so the next pass compares against the record.
    if (await answerSourceRequest(ctx)) return;
    await reconcileSource(ctx);
  };

  const attachmentObjects = path.resolve(inboxDir, "../../../attachment-objects");
  const failMedia = (ctx: ExtensionContext) => {
    if (mediaFailed) return;
    mediaFailed = true;
    ctx.abort();
    emit("attachment_delivery_failed", {}, ctx);
  };

  const hydrateMedia = (event: ContextWithSystemEvent, ctx: ExtensionContext): ContextEventResult | undefined => {
    const users = event.messages.filter((message): message is UserMessage & { jaxonMediaToken: string } =>
      message.role === "user" && typeof (message as UserMessage & { jaxonMediaToken?: unknown }).jaxonMediaToken === "string");
    if (activeMediaToken && !users.some(message => message.jaxonMediaToken === activeMediaToken)) {
      failMedia(ctx);
      return;
    }
    if (!users.length) return;
    const intents = new Map(ctx.sessionManager.getEntries().flatMap(entry => {
      if (entry.type !== "custom" || entry.customType !== "mcp_turn_intent") return [];
      const data = entry.data as { media_token?: string; attachments?: MediaDescriptor[] } | undefined;
      return data?.media_token && data.attachments ? [[data.media_token, data.attachments] as const] : [];
    }));
    try {
      if (!ctx.model?.input.includes("image")) throw new Error();
      const hydrated = new Map<UserMessage, UserMessage>(users.map(message => {
        const { jaxonMediaToken, ...clean } = message;
        const records = intents.get(jaxonMediaToken);
        if (!records?.length) throw new Error();
        const content = typeof clean.content === "string" ? [{ type: "text" as const, text: clean.content }] : clean.content;
        const images = records.map(record => ({ type: "image" as const, mimeType: record.media_type,
          data: readMedia(attachmentObjects, record).toString("base64") }));
        return [message, { ...clean, content: [...content.filter(part => part.type !== "text" || part.text.length), ...images] }] as const;
      }));
      if (users.some(message => message.jaxonMediaToken === activeMediaToken)) acceptedMedia = true;
      return { messages: event.messages.map(message => message.role === "user" ? hydrated.get(message) ?? message : message) };
    } catch {
      failMedia(ctx);
    }
  };
  pi.on("context_with_system", hydrateMedia);
  const fixedMemberPrompt = lazyMemberPrompt;
  if (fixedMemberPrompt) pi.on('context_with_system', async (event, ctx) => {
    try {
      const head = getCurrentSystemMessage(event.messages);
      if (!turnId || syncTurn || !head) throw new Error('MEMBER_CONTEXT_UNAVAILABLE');
      const snapshot = await operation<{ context_generation: number; blocks: ContextBlock[] }>(FREEZE_MEMBER_CONTEXT, { turn_id: turnId });
      const rendered = snapshot.blocks.map(renderBlock).join('\n');
      emit('member_context_frozen', { context_generation: snapshot.context_generation,
        blocks: snapshot.blocks.map(({ id, version, payload }) => ({ id, version, op: payload === null ? 'delete' : 'upsert' })) }, ctx);
      // A distinct generation also prevents an opaque provider continuation from
      // eliding this snapshot when the authoritative versions happen to match.
      const managed = `<${MEMBER_CONTEXT_SECTION} context_generation="${snapshot.context_generation}">\n${rendered}\n</${MEMBER_CONTEXT_SECTION}>`;
      return { messages: [{ ...head, content: fixedMemberPrompt, sections: { [MEMBER_CONTEXT_SECTION]: managed } },
        ...event.messages.filter(message => message.role !== 'system')] };
    } catch {
      emit('member_context_unavailable', {}, ctx);
      // Pi catches extension exceptions. A fatal host exit prevents an incomplete
      // request from escaping, and leaves turn settlement to the normal host-loss path.
      process.exit(1);
    }
  });

  const usedBatchAttempts = new Set<string>();
  pi.registerCommand("jaxon-execute-batch", {
    description: "Internal",
    handler: async (args, ctx) => {
      const [id, attempt] = args.trim().split(/\s+/);
      if (!id || !attempt || !/^[0-9a-f-]{36}$/.test(id) || !/^[0-9a-f-]{36}$/.test(attempt) || usedBatchAttempts.has(attempt)) return;
      const host = sessionsByFile.get(ctx.sessionManager.getSessionFile() ?? "")?.deref();
      if (!host) return;
      try {
        const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        if (meta.instance_id !== instanceId || meta.active_batch?.batch_id !== id) return;
        if (meta.active_batch.resumed_queue && !ctx.sessionManager.getBranch().some(entry => entry.type === 'custom' &&
            entry.customType === 'mcp_turn_intent' && (entry.data as any)?.merged_batch?.batch_id === id)) {
          await ctx.waitForIdle();
          const file = host.sessionFile;
          if (!file) return;
          host.sessionManager.setSessionFile(file);
          host.refreshContext();
        }
      } catch { return; }
      const entries = ctx.sessionManager.getBranch();
      const intent = entries.find(entry => entry.type === 'custom' && entry.customType === 'mcp_turn_intent' &&
        (entry.data as any)?.merged_batch?.batch_id === id);
      if (!intent || intent.type !== 'custom') return;
      const data = intent.data as any;
      if (attempt !== id && attempt !== data.merged_batch.retry_attempt_id) return;
      try {
        const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        const state: BatchState = JSON.parse(fs.readFileSync(path.join(inboxDir, `batch-${id}.json`), 'utf8'));
        if (meta.instance_id !== instanceId || meta.active_batch?.batch_id !== id || state.terminal ||
          (attempt === id ? state.batch_retry_state !== 'eligible' || state.first_dispatch_state !== 'sent_or_unknown'
            : state.batch_retry_state !== 'running' || state.retry_dispatch_state !== 'sent_or_unknown')) return;
      } catch { return; }
      const user = entries.find(entry => entry.parentId === intent.id && entry.type === 'message' && entry.message.role === 'user');
      if (!user || user.type !== 'message' || user.message.role !== 'user' || contentSha256(user.message.content) !== data.content_sha256) return;
      try {
        await ctx.waitForIdle();
        await serialized(() => syncSource(ctx));
        usedBatchAttempts.add(attempt);
        turnId = data.turn_id;
        batchRun = { id, attempt, seenSettled: false };
        activeMediaToken = data.media_token;
        acceptedMedia = false;
        mediaFailed = false;
        retryWaiting = null;
        stoppedForCue = null;
        syncTurn = data.origin === 'context_update';
        syncToolBlocked = false;
        emit('batch_started', {}, ctx);
        const run = batchRun;
        void host.sendCustomMessage({ customType: BATCH_TRIGGER, content: [], display: false, details: { batch_id: id, attempt_id: attempt } }, { triggerTurn: true })
          .catch(() => { if (batchRun === run && !run.seenSettled) emit('batch_error', {}, ctx); });
      } catch { emit('batch_error', { batch_id: id, attempt_id: attempt, turn_id: data.turn_id }, ctx); }
    },
  });

  const resumedContext = new Set<string>();
  pi.registerCommand('jaxon-resume-context', {
    description: 'Internal',
    async handler(args, ctx) {
      const id = args.trim();
      if (!memberId || !/^turn_\d+$/.test(id) || resumedContext.has(id)) return;
      const entries = ctx.sessionManager.getBranch();
      const i = entries.findIndex((entry, index) => verifiedTurn(entry, entries[index - 1], memberId) &&
        (entries[index - 1] as { data?: any })?.data?.origin === 'context_update' &&
        (entries[index - 1] as { data?: any })?.data?.turn_id === id);
      if (i < 1) return;
      try {
        const m = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        const record = JSON.parse(fs.readFileSync(path.join(sessionDir, 'context-pending.json'), 'utf8'));
        if (record.turn_id !== id || m.instance_id !== instanceId || m.active_turn_id !== id || m.turn_origin !== 'context_update') return;
        const host = sessionsByFile.get(ctx.sessionManager.getSessionFile() ?? '')?.deref();
        if (!host) return;
        await ctx.waitForIdle();
        await serialized(() => syncSource(ctx));
        resumedContext.add(id);
        turnId = id;
        syncTurn = true;
        syncToolBlocked = false;
        void host.sendCustomMessage({ customType: BATCH_TRIGGER, content: [], display: false, details: {} }, { triggerTurn: true })
          .catch(error => emit('submit_error', { error: String(error) }, ctx));
      } catch (error) { emit('submit_error', { error: String(error) }, ctx); }
    },
  });

  pi.registerCommand("jaxon-submit", {
    description: "Internal: submit a prompt envelope from the session inbox",
    handler: async (args: string, ctx: any) => {
      const id = args.trim();
      const statePath = path.join(inboxDir, `${id}.state.json`);
      let envelope: any, prev: any = null;
      try {
        envelope = JSON.parse(fs.readFileSync(path.join(inboxDir, `${id}.json`), "utf8"));
        if (envelope.turn_id !== id) throw new Error("TURN_ID_MISMATCH");
        if (fs.existsSync(statePath)) prev = JSON.parse(fs.readFileSync(statePath, "utf8"));
      } catch (e) {
        return emit("submit_error", { turn_id: id, error: String(e) }, ctx);
      }
      const userId = findPersistedUser(ctx.sessionManager.getEntries(), id);
      if (userId) return emit("duplicate_ignored", { turn_id: id, user_entry_id: userId }, ctx);
      if (prev?.state === "dispatched" && prev.instance_id === instanceId) return emit("duplicate_in_flight", { turn_id: id }, ctx);
      if (prev && prev.state !== "staged") return emit("delivery_unknown", { turn_id: id, previous: prev }, ctx);

      await serialized(() => syncSource(ctx));
      writeState(statePath, { ...prev, state: "dispatched", content_sha256: contentSha256(envelope.content) });
      turnId = id;
      previewMessageTurn = id;
      previewMessageIndex = -1;
      batchRun = undefined;
      stoppedForCue = null;
      const attachments: MediaDescriptor[] | undefined = envelope.attachments?.map(
        ({ attachment_id, media_type, bytes, sha256, display_name }: AttachmentRecord) => ({ attachment_id, media_type, bytes, sha256, display_name }));
      activeMediaToken = attachments?.length ? randomUUID() : undefined;
      acceptedMedia = false;
      mediaFailed = false;
      retryWaiting = null;
      lastStreamActivity = 0;
      lastPreviewBucket = -1;
      lastPreviewWrite = 0;
      syncTurn = envelope.origin === 'context_update';
      pendingCueFlush = envelope.origin === 'cue';
      syncToolBlocked = false;
      pending = { turnId: id, matchKey: contentSha256(envelope.content, false),
        ...(activeMediaToken ? { attachments, media_token: activeMediaToken } : {}),
        ...(envelope.origin === 'cue' || syncTurn ? { origin: envelope.origin } : {}),
        ...(syncTurn ? { context_baseline_ack: envelope.context_baseline_ack, baseline_epoch: envelope.baseline_epoch } : {}),
        ...(envelope.dispatch_meta !== undefined ? { dispatch_meta: envelope.dispatch_meta } : {}),
        ...(envelope.dispatchProjection !== undefined ? { dispatchProjection: envelope.dispatchProjection } : {}),
        ...(envelope.origin === 'cue' && envelope.cue_commit ? { cueCommit: envelope.cue_commit } : {}) };
      try {
        const token = activeMediaToken;
        if (!token) {
          pi.sendUserMessage(envelope.content, { expandPromptTemplates: false });
        } else {
          // The extension API returns void; only the session API can report a
          // submission that never reached the attachment hydration hook.
          const host = sessionsByFile.get(ctx.sessionManager.getSessionFile() ?? "")?.deref();
          if (!host) throw new Error("ATTACHMENT_DELIVERY_FAILED");
          void host.sendUserMessage(envelope.content, { expandPromptTemplates: false }).then(() => {
            if (activeMediaToken !== token || acceptedMedia || mediaFailed) return;
            failMedia(ctx);
            emit("settled", { aborted: true }, ctx);
          }, () => {
            if (activeMediaToken !== token || mediaFailed) return;
            failMedia(ctx);
            emit("settled", { aborted: true }, ctx);
          });
        }
        emit("dispatched", {}, ctx);
      } catch (e) {
        if (activeMediaToken) {
          failMedia(ctx);
          emit("settled", { aborted: true }, ctx);
        } else emit("dispatch_exception", { error: String(e) }, ctx);
      }
    },
  });

  pi.on("session_start", async (_e: any, ctx: any) => {
    latestCtx = ctx;
    emit("ready", { pid: process.pid }, ctx);
    // A restored session may come back on the last model_change; align it with the record first.
    await serialized(() => syncSource(ctx)).catch(() => {});
  });
  if (process.env.MCP_INSTANCE_ID) {
    // Idle in-place switches arrive as inbox requests; the daemon only asks at turn boundaries.
    const cueTimer = setInterval(() => { if (latestCtx) stopForCue(latestCtx); }, 100);
    cueTimer.unref();
    const timer = setInterval(() => {
      const ctx = latestCtx;
      if (!ctx || ctx.isIdle?.() === false || !fs.existsSync(sourceRequestFile)) return;
      void serialized(() => answerSourceRequest(ctx)).catch(() => {});
    }, 1_000);
    timer.unref?.();
  }
  pi.on("ui_prompt_start", async (e: any, ctx: any) => {
    waitingForInput = true;
    emit("ui_prompt_start", { kind: e.kind, title: e.title ?? null }, ctx);
  });
  pi.on("ui_prompt_end", async (_e: any, ctx: any) => {
    waitingForInput = false;
    emit("ui_prompt_end", {}, ctx);
  });
  pi.on("agent_start", (_event, ctx) => {
    if (turnId) emit("model_execution_start", { monotonic_ms: Number(process.hrtime.bigint()) / 1e6 }, ctx);
  });
  pi.on('before_provider_request', (_event, ctx) => {
    if (stopForCue(ctx)) return;
    // This hook marks the real continuation after native backoff, not a provider/SDK retry.
    if (retryWaiting) {
      const attempt = retryWaiting.attempt;
      retryWaiting = null;
      emit("retry_attempt_start", { attempt }, ctx);
    }
    if ((!syncTurn && !pendingCueFlush) || !turnId || flushedSyncTurn === turnId) return;
    try {
      const user_entry_id = findPersistedUser(ctx.sessionManager.getEntries(), turnId);
      if (!user_entry_id) throw new Error('CONTEXT_UPDATE_NOT_PERSISTED');
      flushHistory();
      flushedSyncTurn = turnId;
      if (syncTurn) emit('context_update_flushed', { user_entry_id }, ctx);
      pendingCueFlush = false;
    } catch (error) {
      ctx.abort();
      emit(batchRun ? 'batch_error' : 'submit_error', { error: String(error) }, ctx);
    }
  });
  pi.on('tool_call', (_event, ctx) => {
    if (syncTurn) {
      syncToolBlocked = true;
      ctx.abort();
      return { block: true };
    }
    if ((turnId !== null && stoppedForCue === turnId) || stopForCue(ctx)) return { block: true };
  });
  pi.on("agent_settled", async (e: any, ctx: any) => {
    latestCtx = ctx;
    retryWaiting = null;
    if (activityPreview) try { fs.rmSync(activityPreview, { force: true }); } catch {}
    clearCheckpointPreview();
    runningTools.clear();
    if (activeMediaToken && !acceptedMedia && !e.aborted) failMedia(ctx);
    if (batchRun) batchRun.seenSettled = true;
    emit("settled", { aborted: Boolean(e.aborted) && !syncToolBlocked,
      compaction_due: !syncTurn && needsCompaction(ctx) }, ctx);
    activeMediaToken = undefined;
    batchRun = undefined;
    syncTurn = syncToolBlocked = false;
  });
  pi.on("tool_execution_start", (e, ctx) => {
    runningTools.add(e.toolCallId);
    clearCheckpointPreview();
    const args = e.args;
    const command = typeof args?.command === 'string' ? args.command.trim().split(/\s+/, 1)[0] : undefined;
    const value = args?.path ?? args?.file_path ?? args?.owner ?? (command && !command.includes('=') ? command : undefined);
    const target = typeof value === 'string' ? Array.from(value.slice(0, 320).replace(/[\u0000-\u001f\u007f]/g, ' ')).slice(0, 160).join('') : undefined;
    // Fingerprints compare calls without persisting their arguments in the telemetry.
    const serialized = JSON.stringify(args ?? null, (_key, input) => input && typeof input === 'object' && !Array.isArray(input)
      ? Object.fromEntries(Object.keys(input).sort().map(key => [key, input[key]])) : input);
    const fingerprint = createHash('sha256').update(serialized).digest('hex');
    emit("tool_execution_start", { tool: e.toolName, tool_call_id: e.toolCallId, target, fingerprint }, ctx);
  });
  pi.on("tool_execution_end", (e, ctx) => {
    const exit = e.toolName === 'bash' ? e.result?.structuredContent?.exit_code ?? e.result?.details?.exitCode : undefined;
    emit("tool_execution_end", { tool: e.toolName, tool_call_id: e.toolCallId,
      is_error: Boolean(e.isError || e.result?.isError || (typeof exit === 'number' && exit !== 0)) }, ctx);
    runningTools.delete(e.toolCallId);
    // The provider hook also checks before a next request, after Pi records tool results.
    setImmediate(() => stopForCue(ctx));
  });
  pi.on("message_start", (e) => {
    if (!turnId || e.message.role !== "assistant") return;
    if (previewMessageTurn !== turnId) {
      previewMessageTurn = turnId;
      previewMessageIndex = 0;
    } else previewMessageIndex++;
  });
  pi.on("message_update", (e, ctx) => {
    // Lifecycle events remain text-free. The optional activity projection has its own bounded preview.
    if (!turnId || e.message.role !== "assistant") return;
    const update = e.assistantMessageEvent;
    const now = Date.now();
    if (update.type !== "thinking_start" && update.type !== "thinking_delta" && update.type !== "thinking_end") {
      writePreview(e.message);
      if (now - lastCheckpointPreview >= 250) {
        const text = Array.from(assistantText(e.message).trim()).slice(-160).join('');
        if (text) {
          lastCheckpointPreview = now;
          try { writeState(checkpointPreview, { turn_id: turnId, text }); } catch {}
        }
      }
    } else if (update.type !== "thinking_delta" || !update.delta) return;
    else {
      const part = e.message.content[update.contentIndex];
      if (part?.type === "thinking" && !part.redacted)
        thinking.delta(turnId, ctx.sessionManager.getLeafId(), update.contentIndex, update.delta);
    }
    if (now - lastStreamActivity < 1_000) return;
    lastStreamActivity = now;
    emit("stream_activity", {}, ctx);
  });

  const stations = new StationStore();
  let outputTurn: string | null = null;
  let outputs: unknown[] = [];
  let scanned = 0;
  let lastPolicy = "";
  let warned = new Set<string>();
  const refreshOutputTurn = () => {
    if (outputTurn !== turnId) {
      outputTurn = turnId;
      outputs = [];
      scanned = 0;
      lastPolicy = "";
      warned = new Set();
    }
  };
  pi.on("tool_result", (event) => {
    if (!turnId) return;
    refreshOutputTurn();
    let meta: { session_id: string; agent: string; station?: { name: string; station_id: string } };
    try { meta = JSON.parse(fs.readFileSync(metaFile, "utf8")); } catch { return; }
    if (!meta?.agent || meta.agent === "JaXon") return;
    let local: string[] = [];
    if (meta.station) {
      try {
        const ref = stations.resolve(meta.station.name);
        if (ref.station_id === meta.station.station_id) local = stations.version(ref).blocked_terms;
      } catch { /* A vanished Station must not block the tool result. */ }
    }
    const author = { session_id: meta.session_id, agent: meta.agent, station_id: meta.station?.station_id ?? null, turn_id: turnId };
    // The daemon owns policy change logging; session hosts only read the current list.
    const global = getBlockedTerms({ audit: false });
    const signature = JSON.stringify([global, local]);
    if (signature !== lastPolicy) {
      scanned = 0;
      lastPolicy = signature;
    }
    const policy = blockedTermPolicy(global, author.station_id, local);
    const details = event.details && typeof event.details === "object" ? event.details : {};
    const boardWarnings = event.toolName === "board_read"
      ? (details as { blocked_term_warnings?: BlockedTermWarning[] }).blocked_term_warnings ?? []
      : [];
    const selfWarnings: BlockedTermWarning[] = [];
    if (policy.length) {
      for (; scanned < outputs.length; scanned++) {
        for (const { source, text } of blockedAssistantText(outputs[scanned])) selfWarnings.push(...warnBlockedOutput(author, source, text, policy));
      }
      for (const { source, text } of blockedToolText(event.toolName, event.input))
        selfWarnings.push(...warnBlockedOutput(author, source, text, policy));
    }
    const warnings = uniqueBlockedWarnings([...selfWarnings, ...boardWarnings], warned);
    if (!warnings.length) {
      if (boardWarnings.length) {
        const { blocked_term_warnings: _, ...rest } = details as Record<string, unknown>;
        return { details: rest };
      }
      return;
    }
    return {
      details: { ...details, blocked_term_warnings: warnings },
      content: [...event.content, ...warnings.map(warning => ({ type: "text" as const,
        text: blockedWarningLine(warning, warning.session_id === author.session_id) }))],
      ...(event.structuredContent !== undefined ? { structuredContent: event.structuredContent } : {}),
    };
  });

  pi.on("message_end", async (e: any, ctx: any) => {
    const m = e.message;
    if (m.role === "assistant") {
      refreshOutputTurn();
      if (turnId) {
        outputs.push(m.content);
        if (Array.isArray(m.content)) {
          const finalized = thinking.finish(turnId, ctx.sessionManager.getLeafId(), m.content);
          if (finalized.length && /^turn_\d+$/.test(turnId)) {
            const dir = path.join(path.dirname(eventFile), 'thinking-index');
            try {
              fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
              fs.appendFileSync(path.join(dir, `${turnId}.jsonl`), JSON.stringify(finalized) + '\n', {mode:0o600});
            } catch {}
          }
        }
      }
      clearCheckpointPreview();
      writePreview(m);
      return void emit("assistant_message_end", { stop_reason: m.stopReason ?? null, error_message: m.errorMessage ?? null,
        has_text: Boolean(assistantText(m).trim()) }, ctx);
    }
    // Only the user message carrying our envelope gets the anchor; Pi appends it right after this handler,
    // so the intent becomes its direct parent. The full hash covers what Pi actually persists.
    if (m.role !== "user" || !pending || contentSha256(m.content, false) !== pending.matchKey) return;
    const { matchKey: _, turnId: turn_id, cueCommit, ...attributes } = pending;
    pi.appendEntry("mcp_turn_intent", { ...attributes, turn_id, session_id: path.basename(sessionDir),
      instance_id: instanceId, content_sha256: contentSha256(m.content), ...(cueCommit ? { cue_commit: cueCommit } : {}) });
    if (attributes.origin === 'context_update') emit('context_update_before_append', { turn_id }, ctx);
    pending = null;
    emit("user_message_appended", {}, ctx);
    if (attributes.media_token) return { message: { ...m, jaxonMediaToken: attributes.media_token } };
  });
}
