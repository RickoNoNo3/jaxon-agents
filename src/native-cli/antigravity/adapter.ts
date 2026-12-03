import { createHash } from "node:crypto";
import { NativeCliAdapter, type NativeCliOptions } from "../adapter.ts";
import type { AuthenticationObservation } from "../contract.ts";
import type { DriverProbe, NativeCliDriver } from "../driver.ts";
import { findExecutable, nativeCliEnvironment } from "../environment.ts";
import { Codes } from "../failure.ts";
import { RpcError } from "../rpc-stdio.ts";
import * as acp from "./acp.ts";

const kind = "antigravity" as const;

export interface AntigravityOptions extends NativeCliOptions {
  binary?: string;
  ambientEnv?: NodeJS.ProcessEnv;
  handshakeTimeoutMs?: number;
  sessionTimeoutMs?: number;
}

export function createAntigravitySource(options: AntigravityOptions) {
  const driver: NativeCliDriver = {
    kind,
    resolve: cwd => {
      const ambient = options.ambientEnv ?? process.env;
      const executable = findExecutable(options.binary ?? "agy", ambient);
      return executable ? { kind, executable, workingDirectory: cwd, env: nativeCliEnvironment(ambient) } : null;
    },
    probe: async (route): Promise<DriverProbe> => {
      const opened = await acp.openAcp({ command: route.executable, env: route.env, cwd: route.workingDirectory,
        timeoutMs: options.handshakeTimeoutMs ?? 20_000, terminateGraceMs: 2_000 });
      const auth = (state: AuthenticationObservation["state"], route_verified: boolean, reason_code?: string,
        account_marker?: string, cli_version?: string): AuthenticationObservation => ({
        state, route_verified, reason_code, account_marker, cli_version,
        account_marker_state: account_marker === undefined ? "unavailable" : "present", observed_at: Date.now(),
      });
      if (!opened.ok) return { auth: opened.kind === "auth_required" ? auth("signed_out", true, Codes.NEEDS_HUMAN_AUTH)
        : auth("unknown", true, Codes.AUTH_STATE_UNKNOWN) };
      const { client, probe } = opened;
      const dispose = () => client.terminate(2_000);
      if (probe.protocolVersion !== 1 || !probe.identity || !/^(?:google )?antigravity(?: cli)?$/i.test(probe.identity))
        return { auth: auth("unknown", false, Codes.BACKEND_ROUTE_UNVERIFIED), dispose };
      const marker = probe.accountSubject === undefined ? undefined : createHash("sha256").update(probe.accountSubject).digest("hex");
      const state = probe.authenticated === true ? "signed_in" : probe.authenticated === false ? "signed_out" : "unknown";
      return {
        auth: auth(state, true, state === "signed_in" ? undefined : state === "signed_out" ? Codes.NEEDS_HUMAN_AUTH : Codes.AUTH_STATE_UNKNOWN,
          marker, probe.cliVersion),
        dispose,
        start: async (request, resumeId, execution) => {
          if (request.model !== undefined) return { failure: { code: Codes.BACKEND_PROTOCOL_UNSUPPORTED, phase: "dispatch", outcome: "not_executed" } };
          const timeout = options.sessionTimeoutMs ?? 20_000;
          let id: string;
          if (resumeId !== undefined) {
            if (!probe.supportsLoadSession) return { failure: { code: Codes.BACKEND_PROTOCOL_UNSUPPORTED, phase: "session", outcome: "not_executed" } };
            try { await acp.loadSession(client, resumeId, request.working_directory, timeout); }
            catch (error) {
              const unavailable = error instanceof RpcError && (error.data as { sessionNotFound?: unknown } | undefined)?.sessionNotFound === true;
              return { failure: { code: unavailable ? Codes.BACKEND_SESSION_UNAVAILABLE : Codes.BACKEND_PROCESS_FAILED,
                phase: "session", outcome: "not_executed" } };
            }
            id = resumeId;
          } else {
            try {
              const created = await acp.newSession(client, request.working_directory, timeout);
              if (!created || !execution.bind(created)) return { failure: { code: Codes.BACKEND_RESULT_UNKNOWN, phase: "session", outcome: "unknown" } };
              id = created;
            } catch (error) { return { failure: error instanceof RpcError
              ? { code: Codes.BACKEND_PROCESS_FAILED, phase: "session", outcome: "not_executed" }
              : { code: Codes.BACKEND_RESULT_UNKNOWN, phase: "session", outcome: "unknown" } }; }
          }
          let text = "";
          let stopping = false;
          acp.attachAcpEvents(client, id, event => {
            execution.event(event);
            if (event.type === "text" && text.length <= 8 * 1024 * 1024) text += event.text;
          });
          void acp.prompt(client, id, request.input).then(terminal => {
            if (terminal?.stopReason === "cancelled" && stopping) {
              execution.settle({ failure: { code: Codes.TURN_STOPPED, phase: "stop", outcome: "executed_failed" } });
            } else if (["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"].includes(terminal?.stopReason ?? "")) {
              execution.settle({ result: { text, stop_reason: terminal.stopReason } });
            } else execution.settle({ failure: { code: Codes.BACKEND_RESULT_UNKNOWN, phase: "dispatch", outcome: "unknown" } });
          }, error => {
            execution.settle({ failure: error instanceof RpcError
              ? { code: Codes.BACKEND_PROMPT_FAILED, phase: "dispatch", outcome: "executed_failed" }
              : { code: stopping ? Codes.BACKEND_STOP_UNKNOWN : Codes.BACKEND_RESULT_UNKNOWN, phase: stopping ? "stop" : "dispatch", outcome: "unknown" } });
          });
          return { run: { cancel: () => { stopping = true; acp.cancel(client, id); }, dispose } };
        },
      };
    },
  };
  return new NativeCliAdapter(driver, options);
}
