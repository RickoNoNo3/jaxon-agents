import type { AuthenticationObservation, BackendFailure, FinalResult, NativeCliKind, NormalizedEvent, SendRequest } from "./contract.ts";

export interface RouteContext {
  readonly kind: NativeCliKind;
  readonly executable: string;
  readonly workingDirectory: string;
  readonly env: Readonly<Record<string, string>>;
}

export type VerifyRoute = (context: RouteContext) => Promise<boolean>;
export type FailureInput = Pick<BackendFailure, "code" | "phase" | "outcome">;
export type DriverTerminal =
  | { result: FinalResult }
  | { failure: FailureInput };

export interface DriverExecution {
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

export interface NativeCliDriver {
  readonly kind: NativeCliKind;
  resolve(cwd: string): RouteContext | null;
  probe(context: RouteContext): Promise<DriverProbe>;
}
