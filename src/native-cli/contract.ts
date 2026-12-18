/**
 * The minimal common interface for native CLI session sources (0.6.0 native CLI
 * source adapter contract §2). Only the actions the contract names live here:
 * probe, send, resume, observe, stop. Dispatch admission, queueing, turn
 * accounting, failure ledgers and source switching stay in the session layer
 * and are referenced, never redefined (§5).
 *
 * A native source is not a Pi provider. The official CLI reads and uses its own
 * login; the adapter never reads, copies, parses or stores credentials (§1.2),
 * and never falls back to Pi, Codex or another native source (§1.4).
 */

export const NATIVE_CLI_KINDS = ["claude_code", "antigravity"] as const;
export type NativeCliKind = typeof NATIVE_CLI_KINDS[number];

/** §3.1. `signed_in` additionally requires a verified route. */
export type AuthState = "signed_in" | "signed_out" | "unknown";

/** §3.2. The backend session ID is an opaque continuation handle (§1.5). */
export type BackendSessionState = "unbound" | "bound" | "unavailable" | "unknown";

/** §3.3. One execution_id submits one product terminal. */
export type DispatchState = "not_started" | "running" | "completed" | "failed" | "unknown";

/**
 * The connection check state a native connection projects (connections contract
 * §2.1/§7). It is derived and discardable, never user configuration.
 */
export type NativeCheckState = "never_checked" | "checking" | "ready" | "sign_in_required" | "auth_unknown"
  | "route_unverified" | "not_found" | "unsupported" | "unavailable";

export type FailurePhase = "routing" | "authentication" | "session" | "dispatch" | "stop";
export type FailureOutcome = "not_executed" | "executed_failed" | "unknown";

export interface AuthenticationObservation {
  state: AuthState;
  cli_version?: string;
  route_verified: boolean;
  account_marker_state: "present" | "absent" | "unavailable";
  /** Only an irreversible digest of an identifier the CLI itself surfaced. */
  account_marker?: string;
  reason_code?: string;
  /** Epoch milliseconds. A successful observation is never reused across restarts (§3.1). */
  observed_at: number;
}

/** A client-provided MCP server handed to an ACP session. */
export interface NativeMcpServer {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface SendRequest {
  jaxon_session_id: string;
  turn_id: string;
  input: string;
  freezeSystemPrompt?: () => string;
  working_directory: string;
  /** ACP hosts can launch the same Station member tools Pi loads as an extension. */
  mcpServers?: readonly NativeMcpServer[];
  model?: string;
  /**
   * Additive to the contract shape: preset source thinking. A native CLI that
   * exposes no verified control refuses it explicitly (never silently drops it).
   */
  thinking?: string;
  client_request_id: string;
}

export interface ResumeRequest extends SendRequest {
  backend_session_id: string;
}

export interface ExecutionHandle {
  execution_id: string;
  accepted: boolean;
  backend_session_id?: string;
  /**
   * Additive to the contract shape: when `accepted` is false the reason is
   * returned here instead of being thrown, so callers never infer a failure.
   */
  failure?: BackendFailure;
}

export type NormalizedEvent =
  | { type: "text"; text: string }
  | { type: "tool_call"; name: string; status?: string }
  | { type: "diagnostic"; level: "info" | "warning" | "error"; text: string };

export type ExecutionObservation =
  | { state: "running"; execution_id: string; backend_session_id?: string; backend_session_state: BackendSessionState }
  | {
    state: "completed"; execution_id: string; backend_session_id: string;
    backend_session_state: BackendSessionState; normalized_events: NormalizedEvent[]; final_result: FinalResult;
  }
  | {
    state: "failed" | "unknown"; execution_id: string; backend_session_id?: string;
    backend_session_state: BackendSessionState; failure: BackendFailure;
  };

export interface FinalResult {
  text: string;
  stop_reason?: string;
}

export interface BackendFailure {
  code: string;
  message: string;
  phase: FailurePhase;
  retryable: boolean;
  outcome: FailureOutcome;
  backend_kind: NativeCliKind;
  /** Additive: the check/refusal reason the connection projection maps to a short cause. */
  reason_code?: string;
  backend_session_id?: string;
  execution_id?: string;
}

export type StopResult =
  | { state: "stopped"; execution_id: string }
  | { state: "already_settled"; execution_id: string; terminal_state: "completed" | "failed" }
  | { state: "unknown"; execution_id: string; failure: BackendFailure };

export interface NativeCliSourceAdapter {
  readonly kind: NativeCliKind;

  probeAuthentication(): Promise<AuthenticationObservation>;
  send(request: SendRequest): Promise<ExecutionHandle>;
  resume(request: ResumeRequest): Promise<ExecutionHandle>;
  observe(execution_id: string): ExecutionObservation;
  stop(execution_id: string, reason: string): Promise<StopResult>;
}
