import type {
  BackendFailure, FailureOutcome, FailurePhase, NativeCliKind,
} from "./contract.ts";

/**
 * Codes the contract names (§4). Anything outside the table is an adapter-level
 * safety code and always fails closed: no model call, or an unattributable
 * terminal that the session layer must reconcile through its existing
 * `resolve_unknown_turn` entry (§5.5).
 */
export const Codes = {
  BACKEND_UNAVAILABLE: "BACKEND_UNAVAILABLE",
  BACKEND_ROUTE_UNVERIFIED: "BACKEND_ROUTE_UNVERIFIED",
  NEEDS_HUMAN_AUTH: "NEEDS_HUMAN_AUTH",
  AUTH_STATE_UNKNOWN: "AUTH_STATE_UNKNOWN",
  BACKEND_ACCOUNT_CHANGED: "BACKEND_ACCOUNT_CHANGED",
  BACKEND_ACCOUNT_UNVERIFIABLE: "BACKEND_ACCOUNT_UNVERIFIABLE",
  BACKEND_SESSION_UNAVAILABLE: "BACKEND_SESSION_UNAVAILABLE",
  BACKEND_PROCESS_FAILED: "BACKEND_PROCESS_FAILED",
  BACKEND_PROMPT_FAILED: "BACKEND_PROMPT_FAILED",
  BACKEND_RESULT_UNKNOWN: "BACKEND_RESULT_UNKNOWN",
  BACKEND_SESSION_ID_UNKNOWN: "BACKEND_SESSION_ID_UNKNOWN",
  BACKEND_STOP_UNKNOWN: "BACKEND_STOP_UNKNOWN",
  BACKEND_EXECUTION_UNKNOWN: "BACKEND_EXECUTION_UNKNOWN",
  BACKEND_EXECUTION_SETTLED: "BACKEND_EXECUTION_SETTLED",
  BACKEND_PERMISSION_REFUSED: "BACKEND_PERMISSION_REFUSED",
  BACKEND_PROTOCOL_UNSUPPORTED: "BACKEND_PROTOCOL_UNSUPPORTED",
} as const;

/**
 * Nothing an official CLI prints is delivered verbatim (§2, §6). Details are
 * collapsed, token-shaped strings are redacted and the length is bounded, so a
 * diagnostic can never carry a credential into a log, a turn or a tool result.
 */
const SECRET_LIKE = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bya29\.[A-Za-z0-9._-]{8,}/g,
  /\bAIza[A-Za-z0-9_-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
  /\b(GOCSPX|ghp|gho|glpat)_[A-Za-z0-9_-]{8,}/g,
  /\b[0-9a-f]{32,}\b/gi,
];

export function safeDetail(value: unknown, limit = 400): string {
  const text = (typeof value === "string" ? value : value instanceof Error ? value.message : String(value ?? ""))
    .replace(/\s+/g, " ")
    .trim();
  let redacted = text;
  for (const pattern of SECRET_LIKE) redacted = redacted.replace(pattern, "[redacted]");
  return redacted.length > limit ? `${redacted.slice(0, limit)}…` : redacted;
}

export function backendFailure(kind: NativeCliKind, failure: {
  code: string;
  message?: string;
  phase: FailurePhase;
  outcome: FailureOutcome;
  retryable?: boolean;
  backend_session_id?: string;
  execution_id?: string;
}): BackendFailure {
  return {
    code: failure.code,
    message: safeDetail(failure.message ?? failure.code),
    phase: failure.phase,
    retryable: failure.retryable ?? false,
    outcome: failure.outcome,
    backend_kind: kind,
    ...(failure.backend_session_id === undefined ? {} : { backend_session_id: failure.backend_session_id }),
    ...(failure.execution_id === undefined ? {} : { execution_id: failure.execution_id }),
  };
}
