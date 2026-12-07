import { createHash, randomUUID } from "node:crypto";
import { OpError } from "../ops/errors.ts";

export type AbortItem = {
  abort_id: string;
  session_id: string;
  turn_id?: string;
  reason: string;
  source: "member" | "failure";
  fingerprint: string;
  created_at: string;
  resolution?: { actor: string; at: string };
};

export type RecoveryAttempt = { id: string; kind: "queue" | "host" };

export function abortItems(meta: { abort_items?: AbortItem[] }): AbortItem[] {
  return meta.abort_items ?? [];
}

export function paused(meta: { abort_items?: AbortItem[] }): boolean {
  return abortItems(meta).some(item => !item.resolution);
}

export function abortProjection(meta: { abort_items?: AbortItem[] }) {
  return abortItems(meta).filter(item => !item.resolution).map(({ abort_id, reason, source, created_at, turn_id }) =>
    ({ abort_id, reason, source, created_at, ...(turn_id ? { turn_id } : {}) }));
}

export function makeAbort(session_id: string, kind: "member" | "terminal" | RecoveryAttempt["kind"],
  identity: string[], reason: string, turn_id?: string): AbortItem {
  const fingerprint = createHash("sha256").update(JSON.stringify([session_id, kind, ...identity])).digest("hex");
  return { abort_id: `abort_${randomUUID()}`, session_id, reason, source: kind === "member" ? "member" : "failure",
    fingerprint, created_at: new Date().toISOString(), ...(turn_id ? { turn_id } : {}) };
}

const permanentGates = new Set([
  "PRESET_NOT_FOUND", "CONNECTION_NOT_FOUND", "TERMS_CONFIRMATION_REQUIRED", "BACKEND_ROUTE_UNVERIFIED",
  "AGENT_NOT_FOUND", "AGENT_NOT_IN_STATION", "STATION_NOT_FOUND", "STATION_SESSION_LIMIT", "NEEDS_HUMAN_AUTH",
  "AUTH_EXPIRED", "BACKEND_UNAVAILABLE", "SOURCE_UNAVAILABLE", "SOURCE_LAYER_FAILED", "ATTACHMENT_UNSUPPORTED",
]);

export function recoveryGateFailure(error: unknown): string | undefined {
  if (!(error instanceof OpError)) return;
  if (error.details.retryable === true || error.details.station_pending || error.details.reason_code === "connection_admission_changed") return;
  if (error.details.retryable === false || permanentGates.has(error.code) ||
      (error.code === "AGENT_NOT_READY" && error.details.readiness !== "testing" && error.details.readiness !== "pending")) return error.code;
}
