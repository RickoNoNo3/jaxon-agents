import { promptReviewSettings } from "../stations/prompt-review-policy.ts";
import { promptReviewWarningSchema } from "../clerk/prompt-review.ts";
import { coordinationFields } from "../stations/coordination.ts";
import { z } from "zod";
import { sessionSwitchValues } from "../agents/session-switch.ts";
import type { PublicOperationName } from "../ops/catalog.ts";
import { CUE_WAKES } from "../stations/cues.ts";

const str = z.string();
const num = z.number();
const count = z.int().nonnegative();
const bool = z.boolean();
const nullableText = str.nullable();
const names = z.array(str);
const counts = z.record(str, count);
const data = z.unknown();
const object = z.looseObject;
const sessionId = object({ session_id: str });
const turnId = object({ turn_id: str });
const queue = z.array(turnId.extend({ position: count }));
const revision = object({ revision: str });
const stationRef = revision.extend({ station_id: str, name: str });
const stationOrigin = revision.extend({ station_id: str });
const presetOrigin = revision.extend({ name: str });
const sessionOrigin = sessionId.extend({ leaf: nullableText });
const sessionSwitch = z.enum(sessionSwitchValues).optional();
const readiness = z.enum(["draft", "degraded", "testing", "ready", "test_failed"]);
const readinessRetry = object({ reason: z.literal("network"), consecutive_failures: count, window_failures: count,
  mode: z.enum(["normal", "hourly"]), last_failed_at: num, phase: z.enum(["scheduled", "in_flight"]),
  next_attempt_at: num.optional() });
const readinessStatus = object({ readiness, reason: str.optional(),
  last_test: object({ passed: bool, error: str.optional(), tested_at: num, generation: count }).optional(),
  retry: readinessRetry.optional() });
const sessionStatus = z.enum(['running', 'idle', 'closed']);
const stationMember = sessionId.extend({ agent: str, status: sessionStatus });
const abort = object({ abort_id: str, reason: str, source: z.literal("failure"), created_at: str, turn_id: str.optional() });
const aborts = z.array(abort);
const boardWriter = z.union([
  sessionId.extend({ kind: z.enum(["member", "human"]) }),
  object({ kind: z.enum(["master", "human", "duplicate"]) }),
]);
const stationPending = object({
  current_revision: str, target_revision: str, join: names, leave: names, rules_changed: bool,
  blocked_by: z.array(stationMember.extend({ reason: z.enum(["busy_turn", "must_close_to_leave"]) })),
});
const cueEndpoint = object({ agent: str, session_id: str.optional() });
const cueActivity = object({
  from: cueEndpoint, to: cueEndpoint, session_id: str.optional(), delivery: str, wake: z.enum(CUE_WAKES).optional(), reason: str.optional(), message: str.optional(),
});
const cueSkipDetail = object({ session_id: str.optional(), window_pct: num.optional(), compactions: count.optional(),
  stale_only: bool.optional(), idle_ms: num.optional() });
const cueExhaustion = cueActivity.extend({
  kind: z.literal("cue_context_exhausted"), station_id: str, cue_id: str, at: num,
  board: object({ owner: str, session_id: str, version: count }), to: cueEndpoint.extend({ target: str }),
  delivery: z.literal("undelivered"), reason: z.literal("context_exhausted"),
  detail: cueSkipDetail, exhausted_sessions: z.array(cueSkipDetail),
});
const stationEvents = { station_events: z.array(cueExhaustion).optional() };
const stationFields = {
  ...stationEvents,
  station_context: stationRef.extend({ reason: z.enum(["cold_start", "requested", "revised"]), description: str }).optional(),
  station_pending: stationPending.optional(),
};

const advice = z.enum(["continue", "check", "replace"]);
const signal = object({ code: str, fact: str });
const signals = z.array(signal);
const continuity = object({ advice: advice.optional(), signals: signals.optional(),
  via: z.enum(["off", "clear", "follows", "proceed", "replace", "advisory", "context_confirmed"]) });
const continuityLoad = object({
  tokens: num.optional(), estimated: bool.optional(), window_pct: num.optional(), dispatches: count, queued_dispatches: count,
  compactions: count, post_compaction_pct: num.optional(), idle_ms: num.optional(), cache_warm: bool.optional(),
  recover_failures: count, follow_chain: count, versions: counts,
});
const handoff = object({ board_written_by_session: bool, board_version: count.optional(),
  warning: z.literal("no_board_write_by_session").optional() });
const dispatchAdvice = object({
  findings: z.array(object({ rule: str, span: str, class: str.optional(), reason: str.optional() })), allowed: str, fix: str,
});

const source = object({ backend_kind: z.enum(["pi", "claude_code", "antigravity"]).optional(), provider: str, model: str, thinking: str, connection: nullableText, preset_revision: str });
const sourceFields = { target: source, reason: str.optional(), error_code: str.optional() };
const switchResult = object({ target: source, results: z.array(sessionId.extend({
  station: stationRef.optional(), state: z.enum(["switched", "recorded", "pending", "rejected", "unchanged"]),
  path: z.enum(["in_place", "relaunch", "recorded"]).optional(), reason: str.optional(), error_code: str.optional(), console_url: str.optional(),
})), summary: object({ switched: count, recorded: count, pending: count, rejected: count, unchanged: count }),
  truncated: z.literal(true).optional() });
const sourceView = source.extend({ current_revision: nullableText, source_differs: bool, confirmed: bool,
  switch: object({ ...sourceFields, since: num, state: z.enum(["pending", "applying", "switched", "recorded", "rejected", "unchanged"]) }).optional() });

const activitySummary = object({
  since: str, since_kind: z.enum(["start", "last_poll"]), until: str,
  cues: object({ sent: z.array(object({ to: str, count })), received: z.array(object({ from: str, count })) }),
  user_segments: object({ count, omitted: count, items: z.array(turnId.extend({ at: str, source: z.enum(["human", "other_master"]), text: str })) }),
});
const turnFailure = object({ reason: str, message: str, retries: count.nullable(), retryable: bool, console_url: str.optional() });
const turnProgress = object({
  started_at: num, elapsed_ms: num, assistant_messages: count, tool_calls: count, last_tool: nullableText,
  last_activity_ago_ms: num, last_output_age_ms: num, queued_turns: count, origin: z.enum(['cue', 'context_update']).optional(),
  retry: object({ attempt: count, max_attempts: count, delay_ms: count,
    reason: z.enum(["network_connect", "network_resume"]).optional(),
    network_attempt: count.optional(), tolerance_ms: count.optional(), resume_from_block_id: str.optional() }).optional(),
  phase: z.enum(["exploring", "mutating", "communicating", "responding"]).optional(),
  recent_actions: z.array(object({ tool: str, target: str.optional(), status: z.enum(["running", "ok", "error"]) })).optional(),
  tool_calls_count: count.optional(), current_text_preview: str.optional(), turn_id: str.optional(),
}).nullable();
const stationDigest = object({
  board_updates: z.array(object({ owner: str, version: count, updated_by: boardWriter })).optional(),
  cues: z.array(cueActivity).optional(),
  session_changes: z.array(stationMember.extend({ last_turn_outcome: nullableText.optional() })).optional(),
  external_interventions: z.array(sessionId.extend({ agent: str, count, previews: names })).optional(),
});
const wakeDetail = object({ trigger: str, summary: str, tool_name: str.optional(), target_path: str.optional(),
  peer_session_id: str.optional(), peer_agent: str.optional() });
const history = z.array(object({ id: str, type: str, timestamp: str.optional(), role: str.optional(),
  content: data.optional(), summary: nullableText.optional(), kind: z.literal("source_change").optional(),
  source_ref: object({ type: z.literal("message"), id: str }).optional(),
  human_media: z.array(object({ human_message_id: str, attachment_id: str, sha256: str, media_type: str, ordinal: count })).optional(),
  provider: nullableText.optional(), model: nullableText.optional(), at: nullableText.optional(),
  origin: z.enum(['cue', 'context_update']).optional(), thinking_omitted: count.optional(), tool_name: nullableText.optional(),
  tool_call_id: nullableText.optional(), is_error: bool.optional(), stop_reason: nullableText.optional(),
}));
const usage = object({ usage_status: z.enum(["complete", "partial_or_unreported"]),
  pricing_status: z.enum(["known", "unknown_rate"]), estimated_cost_usd: num.nullable(),
  input: num.optional(), output: num.optional(), cacheRead: num.optional(), cacheWrite: num.optional(), totalTokens: num.optional(),
  cost: object({ total: num.optional() }).optional(),
});
const networkRecoveryStatus = { network_recovery_unverified: z.literal(true).optional() };
const sessionListItem = stationMember.extend({
  ...networkRecoveryStatus,
  workspace: str, task_id: nullableText, duplicated_from: sessionOrigin.optional(), preset_revision: str, leaf_id: nullableText,
  waiting_input: bool.optional(), closed_at: num.nullable().optional(), has_pending_request: bool, updated_at: num, last_activity_at: num.nullable(), source: sourceView.optional(),
  queue, queued_turns: count, last_turn_outcome: nullableText, abort_reason: nullableText, aborts,
  station: stationRef.extend({ session_switch: sessionSwitch }).optional(), in_roster: bool.optional(),
  turn_progress: turnProgress, activity_summary: activitySummary, advice: advice.optional(), signals: signals.optional(), turn_failure: turnFailure.optional(),
  window_pct: num.optional(), lingering: bool.optional(), error_code: nullableText.optional(), last_error: nullableText.optional(),
});
const blockedWarnings = z.array(object({
  code: z.literal("AGENT_OUTPUT_BLOCKED_TERM"), session_id: nullableText, agent: str, station_id: nullableText, turn_id: nullableText,
  term: str, scope: z.enum(["global", "station"]), source: z.enum(["assistant_text", "tool_call", "board_content", "cue_message"]),
  span: str, message: str,
})).optional();
const sessionRead = object({
  ...networkRecoveryStatus,
  blocked_term_warnings: blockedWarnings,
  status: sessionStatus, waiting_input: bool.optional(), closed_at: num.nullable().optional(), turn_id: nullableText, turn_delivery: nullableText, load: continuityLoad, advice: advice.optional(), signals: signals.optional(),
  source: sourceView.optional(), last_turn_outcome: nullableText, abort_reason: nullableText, aborts, last_error: nullableText, error_code: nullableText,
  turn_failure: turnFailure.optional(),
  stop_reason: str.optional(), turn_events: z.array(object({ event_id: str, turn_id: str, type: z.literal("steer"),
    at: num, instruction_turn_id: str.optional(), absorbed_turn_ids: names })),
  queue, queued_turns: count, turn_outcomes: z.array(turnId.extend({ outcome: str, origin: z.enum(['cue', 'context_update']).optional(),
    abort_reason: str.optional(), stop_reason: str.optional(), cancel_reason: str.optional(), absorbed_turn_ids: names.optional(), error_code: str.optional(), turn_failure: turnFailure.optional() })),
  unknown_turn: turnId.extend({ prompt_preview: str, state: str }).nullable(), leaf_id: nullableText, view_leaf_id: nullableText,
  pending_request: object({ request_id: str, kind: str, title: str, expires_at: num, options: names.optional(),
    source_ref: object({ type: z.literal("system_event"), id: str }).optional() }).nullable(),
  duplicated_from: sessionOrigin.optional(), preset_revision: str, history, history_reset: bool,
  has_more_earlier: bool, earliest_cursor: str.optional(),
  return_reason: z.enum(["idle", "failed", "closed", "not_busy", "waiting_input", "turn_end", "checkpoint", "drift_signal",
    "external_intervention", "station_event", "change", "timeout"]),
  waited_ms: num, effective_wait_ms: num, wait_clamped: bool, turn_progress: turnProgress, last_activity_at: num.nullable(),
  wake_detail: wakeDetail.optional(), station_digest: stationDigest.optional(), activity_summary: activitySummary,
  usage: object({ current_turn: usage, session_total: usage, task_total: usage,
    by_origin: object({ cue: usage.extend({ origin: z.literal("cue") }) }).optional() }),
  screen: str.optional(), cursor: str, ...stationFields,
});
const turnResult = turnId.extend({ ...networkRecoveryStatus, status: sessionStatus, waiting_input: bool.optional(), leaf_id: nullableText });
const dispatchFindings = { findings: z.array(object({ rule: str, span: str, class: str.optional(), reason: str.optional() })).optional() };
const sessionStart = turnResult.extend({ ...dispatchFindings, turn_id: str.nullable(), session_id: str, workspace: str, preset_revision: str, task_id: nullableText,
  station: stationRef.optional(),
  same_role_sessions: z.array(sessionId.extend({ status: sessionStatus, last_activity_at: num.nullable(), advice: advice.optional() })).optional(),
  reuse_candidates: z.array(sessionId.extend({ shared_objects: names })).max(3).optional(),
  station_hint: object({ stations: z.array(object({ station_id: str, name: str })), advice: str }).optional(),
  ...stationFields,
});
const steerFields = { active_turn_id: str, steer_event_id: str, absorbed_turn_ids: names, steer_forced: bool.optional() };
const sendFields = { ...dispatchFindings, session_id: str.optional(), continuity: continuity.optional(), ...stationFields };
const turnSend = turnResult.extend(sendFields);
const sessionSend = z.union([
  turnSend.extend({ delivery: z.literal("started"), recovered: bool.optional(), promoted: bool.optional(),
    task_id: nullableText.optional(), workspace: str.optional(), preset_revision: str.optional(), station: stationRef.optional(),
    switched_from: str.optional(), old_closed: bool.optional(), handoff: handoff.optional() }),
  turnSend.extend({ delivery: z.literal("queued"), queued: bool, queue_position: count, queue_notice: str }),
  turnSend.extend({ delivery: z.literal("steered"), promoted: bool.optional(), ...steerFields }),
  object({ turn_id: z.null(), status: z.literal("closed"), leaf_id: nullableText, delivery: z.literal("not_delivered"),
    recovered: z.literal(false), error_code: str, ...sendFields }),
]);
const sessionFork = sessionId.extend({ ...networkRecoveryStatus, ...dispatchFindings, duplicated_from: sessionOrigin, state: sessionStatus, preset_revision: str, task_id: nullableText,
  workspace: str, station: stationRef.optional(), history: object({ entries: count, tokens_est: num.optional() }), turn_id: str.optional(),
  advice: advice.optional(), ...stationFields });

const preset = object({ name: str, preset_id: str, revision: str, readiness, session_switch: sessionSwitch });
const stationLint = object({ missing_sections: names });
const stationActivation = { active: bool, active_revision: str.optional(), state: z.enum(["cold", "warm", "active", "queued"]),
  delivery_state: z.enum(["cold", "delivered", "revised"]) };
const boardVersion = object({ owner: str, version: count });
const sessionBoardEntry = sessionId.extend({ status: z.enum(["running", "idle"]), version: count, updated_at: num.nullable(),
  updated_by: boardWriter.nullable() });
const boardMeta = boardVersion.extend({ updated_at: num.nullable(), updated_by: boardWriter.nullable() });
const updateTier = z.enum(["T1", "T2", "T3"]).nullable();
const updateNotice = object({ current: str, latest: str, state: str, tier: updateTier, blocked_reason: nullableText });
const update = object({ state: str, target: nullableText, latest: nullableText, tier: z.union([updateTier, z.literal("T0")]),
  waiting_on: names, blocked_reason: nullableText,
  hold: bool, last_error: nullableText, last_check_at: num.nullable(), mode: z.enum(["auto", "notify", "off"]), channel: str,
  details: data.optional(), plan: data.optional() });
const stationTerms = z.array(str);
const serviceFields = { console_url: str, sessions: counts, dispatch_gate_clerk: z.enum(["ready", "degraded"]),
  continuity_gate: z.enum(["on", "off"]), blocked_terms: stationTerms,
  native_model_catalog: object({ source: z.enum(["remote_cache", "bundled"]), revision: str, fetched_at: num.nullable(), last_error: nullableText }) };
const daemonFields = { version: str, fingerprint: str, port: count, bind: str, daemon_instance: str };
const serviceStatus = z.union([
  z.strictObject({ ...serviceFields, ...daemonFields, mode: z.literal("source") }),
  object({ ...serviceFields, ...daemonFields, mode: z.literal("npm"), outdated: bool,
    runtime: object({ mode: z.literal("npm"), data_root: str, release: str, version: str,
      node: object({ exec_path: str, abi: str, stat: object({ dev: str, ino: str, mtime: str, size: str }) }),
      runtime: object({ pi: str, pty: str, protocol: count, state_schema: count, resumes_pi: str }),
      previous: nullableText, journey: str.optional(), update }),
    update: update.optional(), update_notice: updateNotice.optional() }),
  z.strictObject(serviceFields),
]);

const reviewWarnings = { warning: str.optional(), warnings: z.array(promptReviewWarningSchema).optional() };
const boardSoftWarning = object({ code: z.literal("BOARD_SOFT_LIMIT"), bytes: count, soft_limit_bytes: count, message: str });
const successSchemas = {
  session_start: sessionStart,
  session_duplicate: sessionFork,
  session_read: sessionRead,
  session_send: sessionSend,
  session_reply: object({ accepted: bool, status: sessionStatus, waiting_input: bool.optional() }),
  session_interrupt: z.union([
    object({ interrupted: z.literal(false), results: z.array(turnId.extend({ result: z.enum(["cancelled", "running", "finished", "not_found"]) })), queue, ...stationFields }),
    object({ interrupted: z.literal(false), status: sessionStatus, ...stationFields }),
    turnId.extend({ interrupted: z.literal(true), outcome: nullableText, status: sessionStatus, abort_reason: nullableText, stop_reason: str.optional(), ...stationFields }),
  ]),
  session_close: object({ closed: z.literal(true).optional(), status: z.literal("closed"), leaf_id: nullableText, total_usage: usage, handoff: handoff.optional(), ...stationFields }),
  session_list: object({ sessions: z.array(sessionListItem), snapshot_at: num, blocked_term_warnings: blockedWarnings, ...stationFields }),
  session_abort_resolve: object({ results: z.array(abort.pick({ abort_id: true }).extend({ status: z.enum(["resolved", "already_resolved", "not_found"]) })) }),
  init_jaxon: object({ initialized: z.literal(true), agent: z.literal("JaXon"), revision: str, connection: nullableText,
    provider: str, model: str, thinking: str, readiness: object({ state: z.literal("ready"), tested_at: str }),
    clerk: object({ same_as_jaxon: bool, connection: nullableText, model: nullableText }) }),
  ask_jaxon: z.union([
    turnResult.extend({ session_id: str, delivery: z.literal("steered").optional(),
      active_turn_id: str.optional(), steer_event_id: str.optional(), absorbed_turn_ids: names.optional(), steer_forced: steerFields.steer_forced }),
    turnResult.extend({ session_id: str, delivery: z.literal("queued"), queued: bool, queue_position: count, queue_notice: str }),
  ]),
  agent_list: object({ agents: z.array(revision.extend({ name: str, description: str, connection: nullableText,
    readiness: z.union([readiness, z.literal("missing")]), session_switch: sessionSwitch, duplicated_from: presetOrigin.optional() })) }),
  agent_get: preset.omit({ readiness: true }).extend({ description: str, connection: nullableText, duplicated_from: presetOrigin.optional(),
    files: z.record(str, data), mcp_credentials_configured: names, revisions: names,
    readiness: readinessStatus,
    sessions: object({ total: count, by_source_revision: counts, source_differs: count, switch_pending: count }) }),
  agent_create: preset,
  agent_duplicate: preset.extend({ duplicated_from: presetOrigin, not_copied: object({ mcp_auth: names }) }),
  agent_update: preset.extend({ description: str, connection: nullableText.optional(), switch: switchResult.optional() }),
  agent_delete: object({ deleted: str, preset_id: str }),
  agent_test: readinessStatus,
  connection_list: object({ connections: z.array(z.union([object({ connection_id: str, label: str, provider: str,
    method: z.enum(["oauth", "api_key"]), protocol: z.enum(["openai", "anthropic", "google"]).optional(), base_url: str.optional(),
     model_id: str.optional(), model_candidates: names.optional(), status: z.enum(["active", "expired"]), generation: count, created_at: num, updated_at: num,
    last_check: object({ result: z.enum(["ready", "not_ready", "invalid"]), at: num, detail: str.optional() }).optional(), used_by: names }), object({
      connection_id: str, label: str, kind: z.enum(["claude_code", "antigravity"]), enabled: bool,
      harness: z.enum(["claude_code", "antigravity"]), model_id: str.nullable().optional(),
      executable_path: str.nullable().optional(), generation: count, created_at: num, updated_at: num,
      terms_revision: str, terms_confirmed: bool, used_by: names,
      native_cli: object({ check_state: str, resolved_executable_path: str.optional(), cli_version: str.optional(),
        checked_at: num.optional(), reason_code: str.optional(), ready_to_enable: bool }),
    })])) }),
  service_status: serviceStatus,
  station_search: object({ stations: z.array(stationRef.extend({ description: str, agents: names, blocked_terms: stationTerms, duplicated_from: stationOrigin.optional(),
    ...stationActivation, active_members: z.array(stationMember), has_pending: bool })), ...stationEvents }),
  station_get: stationRef.extend({ ...coordinationFields, prompt_review: promptReviewSettings, description: str, blocked_terms: stationTerms, duplicated_from: stationOrigin.optional(), ...stationActivation, revisions: names,
    agents: z.array(object({ name: str, readiness: z.union([readiness, z.literal("missing")]), session_switch: sessionSwitch })),
    members: z.array(stationMember.extend({ in_roster: bool })), station_md: str,
    local_prompts: z.record(str, object({ content: str, revision: str })), ...stationFields,
    station_context: stationFields.station_context.unwrap(), lint: stationLint }),
  station_create: stationRef.extend({ ...coordinationFields, prompt_review: promptReviewSettings, ...reviewWarnings, blocked_terms: stationTerms, lint: stationLint, ...stationFields }),
  station_duplicate: stationRef.extend({ ...coordinationFields, prompt_review: promptReviewSettings, ...reviewWarnings, blocked_terms: stationTerms, lint: stationLint, agents: names, copied_boards: names,
    left_in_source: z.tuple([z.literal("sessions"), z.literal("session_boards"), z.literal("cues"), z.literal("activity"), z.literal("topics"), z.literal("active_state"), z.literal("revision_history")]),
    duplicated_from: stationOrigin, ...stationFields }),
  station_update: stationOrigin.extend({ ...coordinationFields, prompt_review: promptReviewSettings, ...reviewWarnings, blocked_terms: stationTerms, takes_effect: z.enum(["now", "switched", "queued", "no_change"]), lint: stationLint, ...stationFields }),
  station_delete: object({ deleted: z.literal(true), station_id: str }),
  board_read: z.union([
    object({ board: z.union([
      sessionBoardEntry.extend({ owner: str, content: str }),
      boardMeta.extend({ content: str, sessions: z.array(sessionBoardEntry.extend({ content: str })).optional(), is_empty: bool.optional() }),
    ]), blocked_term_warnings: blockedWarnings, ...stationFields }),
    object({ boards: z.array(boardMeta.extend({ bytes: count, owner_active: bool, owner_session_id: str.optional(),
      active_sessions: z.array(sessionBoardEntry), in_roster: bool })), blocked_term_warnings: blockedWarnings, ...stationFields }),
  ]),
  board_write: boardVersion.extend({ warning: z.union([str, boardSoftWarning]).optional(), warnings: z.array(z.union([promptReviewWarningSchema, boardSoftWarning])).optional(), ...stationFields }),
  board_clear: object({ cleared: names, skipped: z.array(object({ owner: str, reason: z.literal("owner_active") })), ...stationFields }),
} satisfies Record<PublicOperationName, z.ZodType>;

const recovery = { status: str, recovered: z.literal(true) };
const recoverySchemas: Partial<Record<PublicOperationName, z.ZodType>> = {
  session_start: sessionId.extend({ turn_id: str.optional(), ...recovery, ...stationFields }),
  session_send: turnId.extend({ ...recovery, ...stationFields }),
  ask_jaxon: z.union([sessionId.extend({ turn_id: str.optional(), ...recovery }), turnId.extend(recovery)]),
  station_create: stationRef.extend({ ...recovery, ...stationFields }),
  station_update: stationRef.extend({ ...recovery, ...stationFields }),
};

const error = object({ code: str, message: str,
  ...dispatchAdvice.partial().shape,
  agent: str.optional(), readiness: str.optional(), hint: str.optional(), reason: str.nullable().optional(), diagnostic: data.optional(), retryable: bool.optional(),
  console_url: str.optional(), candidates: z.array(object({ connection_id: str, label: str })).optional(),
  signals: signals.optional(), blocking: signals.optional(), close_candidates: names.optional(),
  sessions: z.array(sessionId.extend({ status: sessionStatus, advice: advice.optional() })).optional(), limit: count.optional(),
  options: object({ follows: bool.optional(), proceed: names.optional(), on_replace: names.optional() }).optional(),
  resume: object({ operation: str, arguments: data }).optional(),
  user_action: str.optional(), message_for_user: str.optional(),
});
const blockedInputError = object({
  code: z.literal("BLOCKED_TERM_REJECTED"), message: str, tool: str, station_id: nullableText,
  findings: z.array(object({ term: str, scope: z.enum(["global", "station"]), station_id: nullableText, field: str, span: str })),
  exempt_field: z.literal("user_mandates"), fix: str,
});
const errorResult = object({ error: z.union([blockedInputError, error]) });

type OutputSchema = z.core.JSONSchema.JSONSchema & { type: "object" };
function jsonSchema(schema: z.ZodType) {
  const { $schema: _, ...json } = z.toJSONSchema(schema, { target: "draft-07", io: "input" });
  return json;
}

export function operationOutputSchema(name: PublicOperationName): OutputSchema {
  const success = jsonSchema(successSchemas[name]);
  const recovered = recoverySchemas[name];
  // The SDK validates structured error payloads as well as successful results.
  // Keep the successful shapes intact and permit only the actual error and replay envelopes.
  return { type: "object",
    ...(name === "service_status" ? {} : { properties: { update_notice: jsonSchema(updateNotice) } }),
    anyOf: [success, jsonSchema(errorResult), ...(recovered ? [jsonSchema(recovered)] : [])],
  };
}

export function promiseOutputSchema(): OutputSchema {
  return { type: "object", anyOf: [jsonSchema(object({
    scope: str, prompt: str, promise_block: str, issued_at: str, expires_at: str,
    prompt_revision: z.union([str, z.record(str, str)]),
  })), jsonSchema(errorResult)] };
}
