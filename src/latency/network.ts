import { setTimeout as sleep } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { fail } from "../ops/errors.ts";

export const ATTEMPT_BUDGET = 6;
export const NETWORK_CONNECT_MAX_MS = 30_000;
export const NETWORK_RESUME_MS = 30_000;
export const NETWORK_BACKOFF_MS = [1_000, 5_000, 10_000, 30_000, 60_000] as const;

export type NetworkFailureReason = "network" | "network_connect_timeout" | "network_resume_timeout" | "network_resume_mismatch";
export type AttemptKind = "model" | "network_recovery";
export type AttemptClaim = { attempt: number; kind: AttemptKind; network_attempt?: number };

const TRANSPORT = /\b(?:ECONNRESET|ECONNABORTED|ECONNREFUSED|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_SOCKET)\b/i;
const NETWORK_TEXT = /(?:fetch failed|network.?error|connection (?:reset|refused|closed|lost|error)|socket hang up|stream (?:was interrupted|ended before|disconnected)|other side closed|upstream.?connect|websocket.*(?:closed|failed|disconnect)|dns|tls|socket)/i;
const TIMEOUT_TEXT = /(?:timed? out|timeout)/i;
const NON_NETWORK = /(?:\b(?:401|403)\b|unauthori[sz]ed|invalid[^\n]*(?:api[^\n]*key|credentials?)|authentication|permission denied|insufficient[_ ]quota|billing|quota exhausted|context(?: window| limit| length)?(?: is)?(?: exceeded| full| overflow))/i;

/** A per-logical-call counter. Claiming and reading its derived sequence is synchronous and atomic in the host event loop. */
export class AttemptBudget {
  private claims = 0;
  private networkClaims = 0;

  get used() { return this.claims; }
  get remaining() { return Math.max(0, ATTEMPT_BUDGET - this.claims); }
  get networkUsed() { return this.networkClaims; }
  get exhausted() { return this.claims >= ATTEMPT_BUDGET; }

  claim(kind: AttemptKind = "model"): AttemptClaim | undefined {
    if (this.exhausted) return undefined;
    this.claims++;
    if (kind === "network_recovery") this.networkClaims++;
    return { attempt: this.claims, kind,
      ...(kind === "network_recovery" ? { network_attempt: this.networkClaims } : {}) };
  }

  nextNetworkDelay(): { network_attempt: number; delay_ms: number } | undefined {
    if (this.exhausted || this.networkClaims >= NETWORK_BACKOFF_MS.length) return undefined;
    return { network_attempt: this.networkClaims + 1, delay_ms: NETWORK_BACKOFF_MS[this.networkClaims]! };
  }
}

export function isNetworkFailure(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code ?? "");
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : String((error as { errorMessage?: unknown })?.errorMessage ?? "");
  if (["network", "network_connect_timeout", "network_resume_timeout", "network_resume_mismatch", "clerk_transport"].includes(code) ||
    ["JAXON_NETWORK", "JAXON_NETWORK_CONNECT_TIMEOUT", "JAXON_NETWORK_RESUME_TIMEOUT", "JAXON_NETWORK_RESUME_MISMATCH",
      "JAXON_NETWORK_UNRESUMABLE"].some(token => text.includes(token))) return true;
  if (NON_NETWORK.test(`${code} ${text}`)) return false;
  return TRANSPORT.test(text) || TRANSPORT.test(code) || NETWORK_TEXT.test(text) || TIMEOUT_TEXT.test(text) || TIMEOUT_TEXT.test(code);
}

export function networkFailureReason(error: unknown, phase: "connect" | "resume" = "connect"): NetworkFailureReason {
  const code = `${String((error as { code?: unknown })?.code ?? "")} ${error instanceof Error ? error.message : typeof error === "string" ? error : String((error as { errorMessage?: unknown })?.errorMessage ?? "")}`;
  if (code.includes("network_resume_mismatch") || code.includes("JAXON_NETWORK_RESUME_MISMATCH")) return "network_resume_mismatch";
  if (code.includes("network_resume_timeout") || code.includes("JAXON_NETWORK_RESUME_TIMEOUT") || phase === "resume" && TIMEOUT_TEXT.test(code)) return "network_resume_timeout";
  if (code.includes("network_connect_timeout") || code.includes("JAXON_NETWORK_CONNECT_TIMEOUT")) return "network_connect_timeout";
  return "network";
}

/** Wait for a network retry without ever starting it at or after the owning model deadline. */
export async function networkBackoff(networkAttempt: number, signal?: AbortSignal, deadline = Infinity): Promise<void> {
  const delay = NETWORK_BACKOFF_MS[networkAttempt - 1];
  if (delay === undefined) fail("network");
  const now = performance.now();
  if (deadline - now <= delay) fail("timeout");
  const due = now + delay;
  for (;;) {
    signal?.throwIfAborted();
    const remaining = Math.min(due, deadline) - performance.now();
    if (performance.now() >= deadline) fail("timeout");
    if (due - performance.now() <= 0) return;
    await sleep(Math.max(1, Math.ceil(remaining)), undefined, { signal });
  }
}

export function networkError(reason: NetworkFailureReason, retryable = true): Error {
  const token = reason === "network" ? "JAXON_NETWORK" : `JAXON_${reason.toUpperCase()}`;
  return Object.assign(new Error(token), { code: reason, retryable });
}
