import { operationDefs, nonIdempotent } from "../ops/catalog.ts";

export type Outage = {
  phase: "connecting" | "restarting" | "handoff" | "rollback" | "maintenance" | "blocked";
  reason: string;
  handoff_id?: string;
  retry_after_ms?: number;
  release?: string;
  backend_trust?: boolean;
};

type BridgeError = {
  code: string;
  message: string;
  phase: Outage["phase"];
  retryable: boolean;
  outcome: "not_executed" | "unknown";
  retry_after_ms?: number;
  handoff_id?: string;
  reason?: string;
};

const blockedMessages = new Map<string, string>([
  ["HANDOFF_STUCK", "Automatic recovery is blocked (HANDOFF_STUCK): a release handoff stalled because the retiring daemon or candidate process still holds the host lock. This request was not executed. Ask the human to inspect the handoff diagnostics for this instance (including recorded PIDs and instance identity), terminate only the verified stuck retiring or candidate daemon process (if unverified, preserve diagnostics and escalate rather than killing by name or clearing pending/lock files), and then run `jaxon-agents status` or `jaxon-agents console`. Keep this MCP session open; once a valid daemon for this data root becomes ready, it will reconnect automatically without replaying requests."],
  ["NODE_RUNTIME_INCOMPATIBLE", "Automatic recovery is blocked (NODE_RUNTIME_INCOMPATIBLE): the pinned Node.js runtime is incompatible or post-handoff recovery could not safely restart the previous release. This request was not executed. Ask the human to verify a compatible Node.js runtime that passes preflight and explicitly confirm running `jaxon-agents upgrade --repair-node [--node <path>] --accept-no-rollback` (noting that if repair fails, automatic rollback will not run). Keep this MCP session open; once a valid daemon for this data root becomes ready, it will reconnect automatically without replaying requests."],
  ["STATE_SCHEMA_UNSUPPORTED", "Automatic recovery is blocked (STATE_SCHEMA_UNSUPPORTED): the on-disk state/schema.json version does not match the active release's state_schema (no schema migration is supported). This request was not executed and no state was written. Ask the human to restore a schema-matching, runnable release on this data root using a supported rollback or release entrypoint (do not manually edit state files). Keep this MCP session open; once a valid daemon for this data root becomes ready, it will reconnect automatically without replaying requests."],
  ["CRASH_LOOP_NEEDS_ROLLBACK", "Automatic recovery is blocked (CRASH_LOOP_NEEDS_ROLLBACK): the daemon hit a crash loop and automatic rollback conditions were not met. This request was not executed. If a restartable previous release is available and permitted by the upgrade gate, ask the human to run `jaxon-agents upgrade --rollback` (with explicit human consent via `--allow-major` across a major-version boundary); otherwise preserve diagnostics for human recovery. Keep this MCP session open; once a valid daemon for this data root becomes ready, it will reconnect automatically without replaying requests."],
]);
const blockedMessage = (reason: string) => blockedMessages.get(reason) ??
  "Automatic recovery is blocked (${reason}). This request was not executed. Ask the human to inspect read-only daemon status and diagnostics for this data root and seek manual recovery guidance rather than forcing a bypass. Keep this MCP session open; once a valid daemon for this data root becomes ready, it will reconnect automatically without replaying requests.".replace("${reason}", reason);

const keyed = new Set<string>(operationDefs.filter(def => def.write && !nonIdempotent.has(def.name) &&
  Object.hasOwn(def.schema, "client_request_id")).map(def => def.name));
const pure = new Set(["agent_list", "agent_get", "connection_list", "service_status"]);

export function lostRequest(method: string, name?: string, args?: Record<string, unknown>): BridgeError {
  const readOnly = method === "resources/read" || (name !== undefined && pure.has(name));
  return {
    code: "DAEMON_RESTARTED", phase: "restarting", outcome: "unknown",
    retryable: readOnly || (name !== undefined && keyed.has(name) &&
      typeof args?.client_request_id === "string" && args.client_request_id.length > 0),
    message: readOnly
      ? "The connection to the JaXon daemon was lost. Retry this read-only request after it is available."
      : "The connection to the JaXon daemon was lost. This request may have executed. Retry only with its original idempotency key if supported; otherwise verify the outcome first.",
  };
}

export function unavailable({ phase, reason, retry_after_ms, handoff_id, backend_trust }: Outage): BridgeError {
  const retryable = phase !== "blocked";
  return {
    code: phase === "blocked" && !backend_trust ? reason : phase === "maintenance" ? "MAINTENANCE_IN_PROGRESS" : "DAEMON_UNAVAILABLE",
    message: reason === "INVALID_BACKEND_ADDRESS" ? "JAXON_BACKEND must be a host and port, such as localhost:7392 or [::1]:7392. The request was not executed."
      : backend_trust ? `Backend TLS or admission is blocked (${reason}). This request was not executed.`
      : phase === "blocked" ? blockedMessage(reason) : phase === "maintenance"
      ? "JaXon is in maintenance. This request was not executed; retry after maintenance ends."
      : "The JaXon daemon is temporarily unavailable. This request was not executed; retry after it is available.",
    phase, retryable, outcome: "not_executed",
    ...(backend_trust ? { reason } : {}),
    ...(retryable && retry_after_ms !== undefined ? { retry_after_ms } : {}),
    ...(handoff_id === undefined ? {} : { handoff_id }),
  };
}
