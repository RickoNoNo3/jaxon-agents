import type { NativeCliCapabilities } from "./capabilities.ts";
import type { AuthenticationObservation, BackendFailure, FinalResult, NativeCliKind, NativeCheckState, NormalizedEvent, SendRequest } from "./contract.ts";

export interface RouteContext {
  readonly kind: NativeCliKind;
  /** The absolute, real, executable path the candidate search fixed for this attempt. */
  readonly executable: string;
  readonly workingDirectory: string;
  /** The isolated environment the CLI is allowed to inherit (never overrides). */
  readonly env: Readonly<Record<string, string>>;
  /** What this exact CLI build confirmed it can do; flags outside it are never passed. */
  readonly capabilities: NativeCliCapabilities;
}

/** What an attempt resolved to, so a delivery commit can re-check the same identity. */
export interface RouteIdentity {
  readonly executable: string;
  readonly cli_version?: string;
  readonly fingerprint: string;
}

export type VerifyRoute = (context: RouteContext) => Promise<boolean>;
export type FailureInput = Pick<BackendFailure, "code" | "phase" | "outcome"> & { readonly reason_code?: string };
export type DriverTerminal =
  | { result: FinalResult }
  | { failure: FailureInput };

export interface DriverExecution {
  commit(): FailureInput | null;
  bind(id: string): boolean;
  event(event: NormalizedEvent): void;
  settle(terminal: DriverTerminal): void;
}

export interface DriverRun {
  cancel(): void;
  dispose(): Promise<unknown>;
}

export type DriverStart = { run: DriverRun } | { failure: FailureInput };

export interface DriverProbe {
  auth: AuthenticationObservation;
  start?(request: SendRequest, resumeId: string | undefined, execution: DriverExecution): Promise<DriverStart>;
  dispose?(): Promise<unknown>;
}

export type DriverOpen =
  | { readonly route: RouteContext }
  | { readonly failure: FailureInput; readonly check_state: Exclude<NativeCheckState, "never_checked" | "checking" | "ready"> };

export interface NativeCliDriver {
  readonly kind: NativeCliKind;
  /**
   * Resolves the configured path or searches candidates, confirms the CLI's own
   * identity and version, and negotiates what this build can do. Nothing is
   * assumed: an unconfirmed capability is reported, not guessed.
   */
  open(workingDirectory: string): Promise<DriverOpen>;
  probe(context: RouteContext): Promise<DriverProbe>;
  /** Official-route evidence for this route: its own login and its own endpoint. */
  verifyRoute(context: RouteContext): Promise<boolean>;
}
