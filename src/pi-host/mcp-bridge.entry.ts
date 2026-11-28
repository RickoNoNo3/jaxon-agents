import * as fs from "node:fs";
import * as path from "node:path";
import { forgetSelfOnExit, registerChild } from "../platform/children.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { assistantText, contentSha256, findPersistedUser } from "./history-reader.ts";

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
  let lastStreamActivity = 0;
  let lastPreviewBucket = -1;
  let lastPreviewWrite = 0;
  let pending: { turnId: string; matchKey: string; origin?: 'cue' } | null = null;
  const emit = (type: string, data: Record<string, unknown> = {}, ctx?: any) => {
    try {
      const rec = { seq: ++seq, ts: Date.now(), instance_id: instanceId, turn_id: turnId, type, leaf_id: ctx?.sessionManager.getLeafId() ?? null, ...data };
      fs.appendFileSync(eventFile, JSON.stringify(rec) + "\n");
    } catch {}
  };
  const writeState = (p: string, rec: Record<string, unknown>) => {
    fs.writeFileSync(`${p}.tmp.${process.pid}`, JSON.stringify({ ...rec, instance_id: instanceId, updated_at: Date.now() }));
    fs.renameSync(`${p}.tmp.${process.pid}`, p);
  };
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
    try { writeState(activityPreview, { active_turn_id:turnId, turn_id:turnId, text:full.slice(-600).join(""), chars:raw.length }); } catch {}
  };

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

      writeState(statePath, { ...prev, state: "dispatched", content_sha256: contentSha256(envelope.content) });
      turnId = id;
      lastStreamActivity = 0;
      lastPreviewBucket = -1;
      lastPreviewWrite = 0;
      pending = { turnId: id, matchKey: contentSha256(envelope.content, false),
        ...(envelope.origin === "cue" ? { origin: "cue" as const } : {}) };
      try {
        pi.sendUserMessage(envelope.content, { expandPromptTemplates: false });
        emit("dispatched", {}, ctx);
      } catch (e) {
        emit("dispatch_exception", { error: String(e) }, ctx);
      }
    },
  });

  pi.on("session_start", async (_e: any, ctx: any) => emit("ready", { pid: process.pid }, ctx));
  pi.on("ui_prompt_start", async (e: any, ctx: any) => emit("ui_prompt_start", { kind: e.kind, title: e.title ?? null }, ctx));
  pi.on("ui_prompt_end", async (_e: any, ctx: any) => emit("ui_prompt_end", {}, ctx));
  pi.on("agent_settled", async (e: any, ctx: any) => {
    if (activityPreview) try { fs.rmSync(activityPreview, { force: true }); } catch {}
    emit("settled", { aborted: Boolean(e.aborted) }, ctx);
  });
  pi.on("tool_execution_start", (e, ctx) => emit("tool_execution_start", { tool: e.toolName }, ctx));
  pi.on("tool_execution_end", (e, ctx) => emit("tool_execution_end", { tool: e.toolName }, ctx));
  pi.on("message_update", (e, ctx) => {
    // Lifecycle events remain text-free. The optional activity projection has its own bounded preview.
    if (!turnId || e.message.role !== "assistant") return;
    writePreview(e.message);
    const now = Date.now();
    if (now - lastStreamActivity < 1_000) return;
    lastStreamActivity = now;
    emit("stream_activity", {}, ctx);
  });

  pi.on("message_end", async (e: any, ctx: any) => {
    const m = e.message;
    if (m.role === "assistant") {
      writePreview(m);
      return void emit("assistant_message_end", { stop_reason: m.stopReason ?? null, error_message: m.errorMessage ?? null }, ctx);
    }
    // Only the user message carrying our envelope gets the anchor; Pi appends it right after this handler,
    // so the intent becomes its direct parent. The full hash covers what Pi actually persists.
    if (m.role !== "user" || !pending || contentSha256(m.content, false) !== pending.matchKey) return;
    pi.appendEntry("mcp_turn_intent", { turn_id: pending.turnId, instance_id: instanceId, content_sha256: contentSha256(m.content), ...(pending.origin ? { origin: pending.origin } : {}) });
    pending = null;
    emit("user_message_appended", {}, ctx);
  });
}
