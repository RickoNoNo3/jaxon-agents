import { createHash } from "node:crypto";
import { NativeCliAdapter, type NativeCliOptions } from "../adapter.ts";
import type { AuthenticationObservation } from "../contract.ts";
import type { DriverProbe, NativeCliDriver } from "../driver.ts";
import { nativeCapabilities } from "../capabilities.ts";
import { candidateFailure, searchCandidates } from "../candidates.ts";
import { antigravityRouteVerified, execText } from "../route.ts";
import { candidateExecutables, nativeCliEnvironment, resolveExplicitExecutable } from "../environment.ts";
import { Codes } from "../failure.ts";
import { RpcError } from "../rpc-stdio.ts";
import * as acp from "./acp.ts";

const kind = "antigravity" as const;

export interface AntigravityOptions extends NativeCliOptions {
  executable?: string | null;
  ambientEnv?: NodeJS.ProcessEnv;
  handshakeTimeoutMs?: number;
  sessionTimeoutMs?: number;
}

export function createAntigravitySource(options: AntigravityOptions) {
  const driver: NativeCliDriver = {
    kind,
    open: async workingDirectory => {
      const ambient = options.ambientEnv ?? process.env;
      const env = nativeCliEnvironment(ambient);
      const explicit = options.executable;
      const candidates = explicit ? [resolveExplicitExecutable(explicit, ambient)].filter((value): value is string => value !== null)
        : candidateExecutables(kind, ambient);
      const selected = await searchCandidates(explicit, candidates, async executable => {
        const version = await execText(executable, ["--version"], { cwd: workingDirectory, env, timeoutMs: 5_000 });
        const match = /^(?:(?:google )?antigravity(?: cli)?(?: version)?\s+v?(\d+\.\d+\.\d+)|v?(\d+\.\d+\.\d+)\s+\((?:google )?antigravity(?: cli)?\))$/i.exec(version.stdout.trim());
        const cli_version = version.status === 0 ? match?.[1] ?? match?.[2] : undefined;
        return { identity: cli_version !== undefined, supported: cli_version !== undefined, cli_version };
      });
      if (selected.state !== "selected") return { failure: candidateFailure(selected), check_state: selected.state };
      return { route: { kind, executable: selected.executable, workingDirectory, env,
        capabilities: nativeCapabilities(kind, selected.cli_version, new Set()) } };
    },
    verifyRoute: antigravityRouteVerified,
    probe: async (route): Promise<DriverProbe> => {
      const opened = await acp.openAcp({ command: route.executable, env: route.env, cwd: route.workingDirectory,
        timeoutMs: options.handshakeTimeoutMs ?? 20_000, terminateGraceMs: 2_000 });
      const auth = (state: AuthenticationObservation["state"], route_verified: boolean, reason_code?: string,
        account_marker?: string, cli_version?: string): AuthenticationObservation => ({
        state, route_verified, reason_code, account_marker, cli_version,
        account_marker_state: account_marker === undefined ? "unavailable" : "present", observed_at: Date.now(),
      });
      if (!opened.ok) return { auth: opened.kind === "auth_required" ? auth("signed_out", true, Codes.NEEDS_HUMAN_AUTH)
        : auth("unknown", false, Codes.BACKEND_PROCESS_FAILED) };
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
          if (request.freezeSystemPrompt) return { failure: { code: Codes.BACKEND_PROTOCOL_UNSUPPORTED,
            phase: "dispatch", outcome: "not_executed", reason_code: "native_system_context_unsupported" } };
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
              if (!created) return { failure: { code: Codes.BACKEND_PROCESS_FAILED, phase: "session", outcome: "not_executed" } };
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
          const refused = execution.commit();
          if (refused) return { failure: refused };
          if (!execution.bind(id)) return { failure: { code: Codes.BACKEND_SESSION_MISMATCH, phase: "session", outcome: "not_executed" } };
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
