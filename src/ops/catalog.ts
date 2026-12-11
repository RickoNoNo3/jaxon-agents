import { coordinationPatch, stationMode } from "../stations/coordination.ts";
import { z } from "zod";
import { sessionSwitchValues } from "../agents/session-switch.ts";
import { dispatchFields, goal, followupGoal } from "../dispatch/envelope.ts";

const requestId = z.string().optional();
const wait = z.number().min(0).optional();
const station = z.string();
const expected_rev = z.string().optional();
const owner = z.string().optional();
const expected_version = z.number().int().min(0).optional();
const legacyAttachments = z.array(z.union([
  z.object({ type: z.literal("image_file"), path: z.string() }),
  z.object({ type: z.literal("image_base64"), mime_type: z.string(), data: z.string() }),
  z.object({ type: z.literal("text_file"), path: z.string(), text: z.string().optional(), content: z.string().optional() }),
])).optional();
const mediaMime = z.string().regex(/^(image|audio)\/[a-z0-9][a-z0-9.+-]*$/);
const attachments = z.array(z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text_file"), path: z.string() }),
  z.strictObject({ type: z.literal("media"), media_type: mediaMime, data_base64: z.string(), display_name: z.string().max(255).optional() }),
  z.strictObject({ type: z.literal("media_file"), media_type: mediaMime, path: z.string(), display_name: z.string().max(255).optional() }),
  z.strictObject({ type: z.literal("attachment_ref"), attachment_id: z.string() }),
])).max(16).optional();
const patch = z.record(z.string(), z.string().nullable()).optional();
export const replacementModes = ["start_new", "start_new_keep_old"] as const;
export type ReplacementMode = typeof replacementModes[number];
const resolveUnknown = z.object({ turn_id: z.string(), action: z.enum(["retry", "abandon"]) }).optional();
const tools = z.array(z.string()).optional();
const session_switch = z.enum(sessionSwitchValues).nullable().optional().describe("How much context redundancy this role tolerates, from strictly_eager (lowest) to conservative (highest); null clears it to the default Balanced. It belongs to the role and applies to all its sessions. Not applicable to JaXon.");

export interface OperationDef {
  name: string;
  description: string;
  schema: z.ZodRawShape;
  write: boolean;
  hidden?: boolean;
}

const nonBlank = z.string().regex(/\S/);
const presetName = z.string().regex(/^[A-Za-z0-9_-]+$/).refine(name => !["jaxon", "master"].includes(name.toLowerCase()));
const oneLine = nonBlank.regex(/^[^\r\n]*$/);
const thinkingLevel = z.enum(["off", "minimal", "low", "medium", "high", "xhigh"]);
export const memberAbortSchema = z.strictObject({ reason: nonBlank });
export const initJaxonSchema = {
  connection: nonBlank.optional(), connection_id: nonBlank.optional(),
  model: nonBlank.optional(), model_id: nonBlank.optional(),
  thinking: thinkingLevel.optional(),
  base_url: nonBlank.optional(),
  protocol: z.enum(["openai-completions", "openai-responses", "anthropic-messages"]).optional(),
  provider: nonBlank.optional(), client_request_id: requestId,
};

const agentUpdateShape = {
  name: z.string(), patch, description: z.string().optional(), instructions: z.string().optional(), connection: z.string().nullable().optional(), session_switch,
  from_revision: z.string().optional(), expected_rev: z.string().optional(), client_request_id: requestId,
  apply_to_sessions: z.union([z.literal("all"), z.literal("none"), z.array(z.string())]).optional()
    .describe("Which live sessions of this preset take the new source: all, none, or explicit session_ids. Defaults to all when the revision's source fields change, otherwise none."),
  source_revision: z.string().optional()
    .describe("Apply an existing revision's source to the selected sessions without publishing a revision. Cannot be combined with patch, description, connection, from_revision or session_switch."),
};
const boardWriteShape = {
  station, owner, session_id: z.string().optional(), content: z.string(), expected_version, client_request_id: requestId,
};
const sessionReplyShape = {
  session_id: z.string(), request_id: z.string(),
  answer: z.object({ confirm: z.boolean().optional(), select_index: z.number().int().min(0).optional(), text: z.string().optional() }).optional(),
  text: z.string().optional(), reply: z.string().optional(), client_request_id: requestId,
};
const defs = [
  { name: "session_start", description: "Start a ready preset as a new member session. Starting a role that already has sessions creates another equal session and returns the others in same_role_sessions; to continue an existing session use session_send.", write: true, schema: {
    agent: z.string(), workspace: z.string(), prompt: goal.optional().describe(goal.description!), text: goal.optional().describe(goal.description!), ...dispatchFields, attachments, task_id: z.string().optional(), station: station.optional(), client_request_id: requestId,
  } },
  { name: "session_duplicate", description: "Fork a session's byte-exact history through a settled leaf into an equal independent session. Without prompt it stays idle with a fresh usage ledger; preset_revision selects the source snapshot or CURRENT.", write: true, schema: {
    source: z.string(), at_leaf: z.string().optional(), prompt: goal.optional().describe(goal.description!), text: goal.optional().describe(goal.description!), ...dispatchFields, attachments, workspace: z.string().optional(), task_id: z.string().optional(),
    preset_revision: z.enum(["same", "latest"]).optional(), client_request_id: requestId,
  } },
  { name: "session_read", description: "Read a session's history (page backward with before/earliest_cursor for earlier or complete history, or tail incrementally after cursor) and wait with event-driven checkpoints (default wait_until=\"checkpoint\", wait_ms capped at 240000). Wakes immediately on board/cue updates, write-phase entry, 3-step budget, drift/tool errors, or same-station events; start with wait_ms 20000\u201330000 and progressively lengthen (60000 -> 120000 -> 240000) during healthy long steps.", write: false, schema: {
    session_id: z.string(), after: z.string().optional(), before: z.string().optional(),
    limit: z.number().min(1).multipleOf(1).optional(), wait_ms: z.number().min(0).multipleOf(1).optional().describe("Max wait in ms for this slice (capped at 240000; values > 240000 are clamped). Start with 20000–30000 for initial probe, then lengthen progressively (60000 -> 120000 -> 240000) after confirming direction or on healthy timeout, relying on checkpoint events for immediate early wake-up."),
    wait_until: z.enum(["checkpoint", "change", "turn_end"]).optional().describe("\"checkpoint\" (default: wake immediately on board/cue, first write/exec tool, every 3 tool steps, drift/error, station event, or turn end) | \"change\" (any new entry/event) | \"turn_end\" (until turn end, capped at 240s and still woken on drift/error or station failure)."),
    watch_station: z.boolean().optional().describe("Wake early and include station_digest when another session or board in the same Station changes (default true for Station sessions)."),
    at_leaf: z.string().optional(), include_inline_images: z.boolean().optional(),
    include_thinking: z.boolean().optional().describe("Provides thinking when true (default false). Thinking greatly enlarges the context, so prefer actions, boards and results."),
  } },
  { name: "session_send", description: "Continue a session; it adapts to the session state. idle or normal closed sessions start a new turn, busy turns queue by default, delivery=steer interrupts the current turn and runs this instruction next, and a failed closed session recovers first (recovered: true).", write: true, schema: {
    session_id: z.string(), prompt: followupGoal.optional().describe(followupGoal.description!), text: followupGoal.optional().describe(followupGoal.description!), ...dispatchFields, attachments, delivery: z.enum(["queued", "steer"]).optional(),
    promote_turn_id: z.string().min(1).optional(), promote: z.string().min(1).optional(),
    resolve_unknown_turn: resolveUnknown, client_request_id: requestId,
    follows: z.string().optional()
      .describe("The turn of this session that this dispatch continues (a follow-up, rework or ruling on it). Leave it out when the goal is new."),
    proceed: z.array(z.string()).optional()
      .describe("Continuity signal codes you accept for this session. Two acknowledged uses per signal per session."),
    on_replace: z.enum(replacementModes).optional()
      .describe("Takes effect only when Continuity is on and this dispatch receives replace advice: deliver to a new session of the same role (start_new closes the old session; start_new_keep_old keeps it open). Otherwise the replacement intent is ignored and the dispatch delivers to the original target session. Pass it only when you mean to move this goal to a new session, with the handoff refs; do not combine it with follows, proceed or context_confirmed."),
    context_confirmed: z.boolean().optional()
      .describe("Set true after confirming that this dispatch should continue in this session despite its continuity signals; all independent delivery gates still apply."),
  } },
  { name: "session_reply", description: "Answer a blocking TUI prompt using the field required by its kind.", write: true, schema: sessionReplyShape },
  { name: "session_interrupt", description: "Stop the session's live turn and clear its queue, or cancel only the queued turns named by turn_ids without affecting the live turn. Use session_send delivery=steer to redirect instead.", write: true, schema: {
    session_id: z.string(), turn_ids: z.array(z.string().min(1)).min(1).max(8).optional(), client_request_id: requestId,
  } },
  { name: "session_close", description: "Close a session and terminate its processes; history and usage remain readable.", write: true, schema: {
    session_id: z.string(), client_request_id: requestId,
  } },
  { name: "session_list", description: "Read-only collective snapshot with interval activity_summary; returns immediately and never waits. Omit all arguments for the full snapshot required by the supervision guard. To wait and supervise a session, use session_read.", write: false, schema: {
    agent: z.string().optional(), status: z.string().optional(), task_id: z.string().optional(),
    station: station.optional(),
  } },
  { name: "session_abort_resolve", description: "Resolve one or more failures blocking further work. Each ID returns resolved, already_resolved, or not_found; inaccessible IDs return not_found.", write: true, schema: {
    abort_ids: z.array(z.string().min(1)).min(1),
  } },
  { name: "init_jaxon", description: "Initialize built-in JaXon once on cold start by binding a registered connection (by ID, label, or sole usable connection) or a credential-free loopback base_url (127.0.0.1/localhost/[::1]) with a required model, then verify readiness synchronously. Never pass credentials. Permanently locked once ready; use ask_jaxon thereafter.", write: true, schema: initJaxonSchema },
  { name: "ask_jaxon", description: "Manage presets and Stations in natural language via JaXon. Creation, duplication and management requests use the same operations core.", write: true, schema: {
    text: z.string(), attachments: legacyAttachments, session_id: z.string().optional(), delivery: z.enum(["queued", "steer"]).optional(), resolve_unknown_turn: resolveUnknown, client_request_id: requestId,
  } },
  { name: "agent_list", description: "List presets with descriptions, connections and derived readiness.", write: false, schema: {} },
  { name: "agent_get", description: "Get a preset's redacted files, revisions, connection and readiness.", write: false, schema: { name: z.string() } },
  { name: "agent_create", description: "Create a preset, optionally without a connection; readiness testing starts automatically.", write: true, schema: {
    name: presetName, description: oneLine, provider: z.string().optional(), model: z.string().optional(), connection: z.string().nullable().optional(),
    thinking: thinkingLevel.optional(), tools, instructions: z.string().optional(), files: patch, session_switch, client_request_id: requestId,
  } },
  { name: "agent_duplicate", description: "Duplicate a preset revision with optional overrides. Model credentials stay shared; MCP credentials are not copied.", write: true, schema: {
    source: z.string(), name: presetName, description: z.string().optional(), from_revision: z.string().optional(), instructions: z.string().optional(),
    tools, thinking: thinkingLevel.optional(), model: z.string().optional(), connection: z.string().nullable().optional(), patch, session_switch, client_request_id: requestId,
  } },
  { name: "agent_update", description: "Publish a patched revision, change description/connection, or roll back from an older revision. apply_to_sessions pushes the revision's source (provider, model, thinking, connection) to the selected sessions; source_revision applies an existing revision's source without publishing.", write: true, schema: agentUpdateShape },
  { name: "agent_delete", description: "Delete a non-JaXon preset. Existing session snapshots keep working.", write: true, schema: {
    name: z.string(), expected_rev: z.string().optional(), client_request_id: requestId,
  } },
  { name: "agent_test", description: "Run or await a real one-shot Pi readiness test for a preset.", write: false, schema: { name: z.string(), wait_ms: wait } },
  { name: "connection_list", description: "List sanitized provider connections and their users; never returns secrets.", write: false, schema: {} },
  { name: "service_status", description: "Show daemon mode, version, fingerprint, console URL, session counts, service gates/catalog status, and (in npm mode) runtime/update status.", write: false, schema: {} },
  { name: "station_search", description: "Find Stations by name, ID, description or rules.", write: false, schema: { query: z.string().optional() } },
  { name: "station_get", description: "Read Station rules, roster, activation, revisions and any pending changes.", write: false, schema: { station, revision: z.string().optional() } },
  { name: "station_create", description: "Publish a Station with shared Markdown rules and a member roster, not a workflow graph. Optional blocked_terms apply to the master's tool calls and member output inside this Station.", write: true, schema: {
    name: z.string(), description: z.string(), station_md: z.string(), agents: z.array(z.string()), local_prompts: z.record(z.string(), z.string()).optional(), blocked_terms: z.array(z.string()).optional(), mode: stationMode.optional(), coordination: coordinationPatch.optional(), client_request_id: requestId,
  } },
  { name: "station_duplicate", description: "Duplicate Station configuration from CURRENT or a selected revision, optionally mapping roles and copying boards. The new Station is inactive and has no sessions.", write: true, schema: {
    source: z.string(), name: z.string(), description: z.string().optional(), from_revision: z.string().optional(), station_md: z.string().optional(),
    blocked_terms: z.array(z.string()).optional(),
    agent_map: z.record(z.string(), z.string()).optional(), include_boards: z.enum(["none", "master", "all"]).optional(), mode: stationMode.optional(), coordination: coordinationPatch.optional(), client_request_id: requestId,
  } },
  { name: "station_update", description: "Publish a new Station revision or roll back from a previous revision. An active Station switches when all in-flight turns finish and leaving members' sessions are closed.", write: true, schema: {
    station, description: z.string().optional(), station_md: z.string().optional(), agents: z.array(z.string()).optional(), local_prompts: patch,
    blocked_terms: z.array(z.string()).optional().describe("Replace this Station's blocked terms; the new list applies immediately without queueing a Station switch. Omit to keep CURRENT, or to inherit the from_revision list."),
    from_revision: z.string().optional(), expected_rev, coordination: coordinationPatch.optional(), client_request_id: requestId,
  } },
  { name: "station_delete", description: "Delete a Station and its boards if it has no unclosed member sessions.", write: true, schema: { station, expected_rev, client_request_id: requestId } },
  { name: "board_read", description: "Read one Station board in full or list all board metadata.", write: false, schema: { station, owner, session_id: z.string().optional() } },
  { name: "board_write", description: "Replace the Station's master board with Markdown (up to 16 KiB).", write: true, schema: boardWriteShape },
  { name: "board_clear", description: "Reset Station boards. MCP callers skip members with active sessions.", write: true, schema: {
    station, owners: z.array(z.string()).optional(), client_request_id: requestId,
  } },
] as const satisfies readonly OperationDef[];

export type PublicOperationName = typeof defs[number]["name"];
export const operationDefs: readonly (OperationDef & { name: PublicOperationName })[] = defs;
export const stationPublishing = (name: string) => name === "station_create" || name === "station_update";
export const dispatchOperation = (name: string) => ["session_start", "session_send", "session_duplicate"].includes(name);
const strictOperation = (name: string) => name === "agent_create" || stationPublishing(name) || name === "station_duplicate" || dispatchOperation(name);
export const initJaxonInput = z.strictObject(initJaxonSchema)
  .refine(p => p.model !== undefined || p.model_id !== undefined)
  .meta({
    anyOf: [{ required: ["model"] }, { required: ["model_id"] }],
    if: { required: ["base_url"] },
    then: { not: { anyOf: [{ required: ["connection"] }, { required: ["connection_id"] }] } },
    else: { not: { anyOf: [{ required: ["protocol"] }, { required: ["provider"] }] } },
  });
export const operationSchema = ({ name, schema }: Pick<OperationDef, "name" | "schema">) =>
  name === "init_jaxon" ? initJaxonInput
    : name === "session_start" ? z.strictObject(schema).refine(p => p.prompt !== undefined || p.text !== undefined, { path: ["prompt"] })
      .meta({ anyOf: [{ required: ["prompt"] }, { required: ["text"] }] })
    : name === "session_reply" ? z.object(schema).refine(p => p.answer !== undefined || p.text !== undefined || p.reply !== undefined, { path: ["answer"] })
      .meta({ anyOf: [{ required: ["answer"] }, { required: ["text"] }, { required: ["reply"] }] })
    : strictOperation(name) ? z.strictObject(schema) : z.object(schema);
const mcpInputOverrides: Partial<Record<PublicOperationName, z.ZodObject>> = {
  agent_update: z.strictObject(agentUpdateShape).omit({ instructions: true }),
  board_write: z.strictObject(boardWriteShape).omit({ owner: true, session_id: true }),
  session_reply: z.strictObject(sessionReplyShape).omit({ text: true, reply: true }).extend({ answer: z.strictObject(sessionReplyShape.answer.unwrap().shape) }),
};

export const mcpOperationSchema = (def: (typeof operationDefs)[number]) => mcpInputOverrides[def.name] ?? operationSchema(def);
export const mcpRestrictedInput = (name: string) => mcpInputOverrides[name as PublicOperationName];

export const operationNames = new Set([
  ...defs.map((d) => d.name),
  "connection_create", "connection_relogin", "connection_test", "connection_delete", "connection_rename", "connection_detect", "connection_update", "connection_confirm_terms",
  "login_cancel", "agent_resources", "agent_resource_clone", "mcp_server_update", "mcp_auth_set",
  "login_flow_get", "login_flow_respond", "session_screen", "usage_summary",
]);
export const nonIdempotent = new Set([
  ...defs.filter((d) => !d.write).map((d) => d.name),
  "connection_test", "login_flow_get", "session_screen", "usage_summary", "service_status",
]);
