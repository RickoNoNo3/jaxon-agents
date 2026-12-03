import type { NativeCliCapabilities } from "./capabilities.ts";
import type { AuthenticationObservation, NativeCheckState } from "./contract.ts";

/**
 * The read projection of one connection check (connections contract §7). It is
 * derived and discardable; the connection layer stores it, never the client.
 */
export interface NativeCliInspection {
  readonly state: NativeCheckState;
  readonly resolved_executable_path: string | null;
  readonly cli_version: string | null;
  readonly account_marker_state: "present" | "absent" | "unavailable";
  readonly capabilities: NativeCliCapabilities | null;
  readonly reason_code: string | null;
  readonly checked_at: number;
}

/**
 * A check is `ready` only when the CLI itself confirmed its identity, a supported
 * version, its own login, its official route and a short protocol handshake. Each
 * lesser outcome keeps its own state: an unknown authentication is never
 * reported as a sign-out (connections contract §3.2 rule 5).
 */
export function inspectionFrom(auth: AuthenticationObservation,
  route: { executable: string; capabilities: NativeCliCapabilities } | null): NativeCliInspection {
  const state: NativeCheckState = !auth.route_verified ? "route_unverified"
    : auth.state === "signed_in" ? "ready"
    : auth.state === "signed_out" ? "sign_in_required"
    : "auth_unknown";
  return Object.freeze({
    state,
    resolved_executable_path: route?.executable ?? null,
    cli_version: route?.capabilities.cli_version ?? auth.cli_version ?? null,
    account_marker_state: auth.account_marker_state,
    capabilities: route?.capabilities ?? null,
    reason_code: auth.reason_code ?? null,
    checked_at: auth.observed_at,
  });
}

export function unresolvedInspection(state: NativeCheckState, reason_code: string | null,
  checked_at = Date.now()): NativeCliInspection {
  return Object.freeze({ state, resolved_executable_path: null, cli_version: null,
    account_marker_state: "unavailable" as const, capabilities: null, reason_code, checked_at });
}
