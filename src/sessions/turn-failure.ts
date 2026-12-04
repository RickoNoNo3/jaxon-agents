import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";

export const TURN_FAILURE_MESSAGES = {
  deadline_exceeded: "The agent exceeded its time limit.",
  network: "The connection to the model service was interrupted.",
  network_connect_timeout: "The model service did not begin responding within the connection time limit.",
  network_resume_timeout: "The interrupted response did not resume within the reconnection time limit.",
  network_resume_mismatch: "The interrupted response could not be resumed consistently.",
  rate_limited: "The model service was rate-limiting requests.",
  service_unavailable: "The model service was temporarily unavailable.",
  authentication: "The model service rejected the credentials.",
  billing_or_quota: "The model service rejected the request because of billing or a quota limit.",
  invalid_request: "The model service rejected the request or model configuration.",
  context_exhausted: "The agent could not recover within the model’s context limit.",
  output_limit: "The model reached its output limit before completing the turn.",
  runtime_exit: "The agent process exited before completing the turn.",
  unknown: "The agent did not report a specific failure reason.",
} as const;

export type TurnFailureReason = keyof typeof TURN_FAILURE_MESSAGES | (string & {});
export type TurnFailure = {
  reason: TurnFailureReason;
  message: string;
  retries: number | null;
  retryable: boolean;
  console_url?: string;
};

const AUTHENTICATION = /(?:^|[^\d])(?:401|403)(?:[^\d]|$)|unauthori[sz]ed|invalid[^\n]*(?:api[^\n]*key|credentials?)|authentication|permission denied/i;
const BILLING_OR_QUOTA = /insufficient_quota|out of budget|quota exceeded|billing|usage limit reached|available balance|subscription_sharing_usage_limit_exceeded|GoUsageLimitError|FreeUsageLimitError/i;
const INVALID_REQUEST = /(?:^|[^\d])400(?:[^\d]|$)|invalid[_ ](?:request|model|configuration)|model configuration|unsupported (?:request|model)|bad request/i;
const RATE_LIMITED = /rate.?limit|too many requests|(?:^|[^\d])429(?:[^\d]|$)/i;
const CONTEXT_EXHAUSTED = /context overflow recovery failed|context(?: window| limit| length)?(?: is)?(?: exceeded| full| overflow)|maximum context length|prompt (?:is )?too long|reduce (?:the )?context|larger-context model/i;
const NETWORK = /ECONNRESET|ECONNABORTED|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|fetch failed|socket hang up|connection (?:refused|lost|closed|reset|error)|network.?error|stream (?:was interrupted|ended before|disconnected)|other side closed|upstream.?connect|timed? out|timeout|terminated/i;
const SERVICE_UNAVAILABLE = /overloaded|server_busy|servers are currently busy|high demand|model is at capacity|service.?(?:is.?)?(?:temporarily.?)?unavailable|server.?error|internal.?error|provider.?returned.?(?:an.?)?error|upstream.?request.?failed|(?:^|[^\d])(?:500|502|503|504|520|524|529)(?:[^\d]|$)/i;

function safeMessage(reason: TurnFailureReason) {
  return TURN_FAILURE_MESSAGES[reason as keyof typeof TURN_FAILURE_MESSAGES] ?? TURN_FAILURE_MESSAGES.unknown;
}

export function failureForReason(reason: TurnFailureReason, retries: number | null,
  options: { retryable?: boolean; console_url?: string; message?: string } = {}): TurnFailure {
  return { reason, message: options.message ?? safeMessage(reason), retries,
    retryable: options.retryable ?? false, ...(options.console_url ? { console_url: options.console_url } : {}) };
}

/** Reporting only: Pi's own classifier remains the sole authority that starts a native retry. */
export function modelFailure(errorMessage: unknown, retries: number): TurnFailure {
  const raw = typeof errorMessage === "string" ? errorMessage : "";
  if (raw.includes("JAXON_NETWORK_RESUME_MISMATCH")) return failureForReason("network_resume_mismatch", retries);
  if (raw.includes("JAXON_NETWORK_RESUME_TIMEOUT")) return failureForReason("network_resume_timeout", retries, { retryable: true });
  if (raw.includes("JAXON_NETWORK_CONNECT_TIMEOUT")) return failureForReason("network_connect_timeout", retries, { retryable: true });
  if (raw.includes("JAXON_NETWORK_UNRESUMABLE")) return failureForReason("network", retries);
  if (raw.includes("JAXON_NETWORK")) return failureForReason("network", retries, { retryable: true });
  if (CONTEXT_EXHAUSTED.test(raw)) return failureForReason("context_exhausted", retries);
  let reason: keyof typeof TURN_FAILURE_MESSAGES = "unknown";
  if (AUTHENTICATION.test(raw)) reason = "authentication";
  else if (BILLING_OR_QUOTA.test(raw)) reason = "billing_or_quota";
  else if (INVALID_REQUEST.test(raw)) reason = "invalid_request";
  else if (RATE_LIMITED.test(raw)) reason = "rate_limited";
  else if (NETWORK.test(raw)) reason = "network";
  else if (SERVICE_UNAVAILABLE.test(raw)) reason = "service_unavailable";
  const retryable = reason !== "unknown" && isRetryableAssistantError({ stopReason: "error", errorMessage: raw } as any);
  return failureForReason(reason, retries, { retryable });
}

const REASON_BY_CODE: Record<string, keyof typeof TURN_FAILURE_MESSAGES> = {
  AUTH_EXPIRED: "authentication",
  TURN_DEADLINE_EXCEEDED: "deadline_exceeded",
  DEADLINE_EXCEEDED: "deadline_exceeded",
  PROCESS_EXITED: "runtime_exit",
  HOST_RESTARTED: "runtime_exit",
  TURN_RUNTIME_EXIT: "runtime_exit",
  TURN_OUTPUT_LIMIT: "output_limit",
  TURN_CONTEXT_EXHAUSTED: "context_exhausted",
  TURN_NETWORK: "network",
  TURN_RATE_LIMITED: "rate_limited",
  TURN_SERVICE_UNAVAILABLE: "service_unavailable",
  TURN_AUTHENTICATION: "authentication",
  TURN_BILLING_OR_QUOTA: "billing_or_quota",
  TURN_INVALID_REQUEST: "invalid_request",
};

export function failureForRecordedOutcome(outcome: string, errorCode?: string | null, retries: number | null = null,
  options: { message?: string; retryable?: boolean; console_url?: string } = {}): TurnFailure | undefined {
  if (!["model_error", "failed", "max_tokens", "not_delivered"].includes(outcome)) return undefined;
  if (outcome === "not_delivered") {
    const reason = errorCode || "unknown";
    return failureForReason(reason, 0, options);
  }
  if (outcome === "max_tokens") return failureForReason("output_limit", retries);
  const reason = (errorCode && REASON_BY_CODE[errorCode])
    ?? (errorCode?.startsWith("TURN_") ? errorCode.slice(5).toLowerCase() : "unknown");
  return failureForReason(reason, retries, options);
}

/** A readable view for pre-0.5.5 ledgers; it never rewrites the stored record or invents retries. */
export function legacyFailure(value: any): TurnFailure | undefined {
  if (value?.turn_failure && typeof value.turn_failure.reason === "string" && typeof value.turn_failure.message === "string") {
    return { reason: value.turn_failure.reason, message: value.turn_failure.message,
      retries: value.outcome === "not_delivered" ? 0
        : Number.isInteger(value.turn_failure.retries) && value.turn_failure.retries >= 0 ? value.turn_failure.retries : null,
      retryable: value.turn_failure.retryable === true,
      ...(typeof value.turn_failure.console_url === "string" ? { console_url: value.turn_failure.console_url } : {}) };
  }
  return failureForRecordedOutcome(value?.outcome, value?.error_code,
    value?.outcome === "not_delivered" ? 0 : null);
}
