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
import { isAntigravityAgent, looksLikeAntigravityExecutable, parseCliVersion } from "./compat.ts";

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
        const cli_version = version.status === 0 ? parseCliVersion(version.stdout) : undefined;
        // An explicitly configured `agy` path is still verified by the ACP
        // handshake, so a changed `--version` banner must not disable it. In
        // automatic mode the banner (or the executable name) must identify it.
        const identity = cli_version !== undefined || (explicit !== null && explicit !== undefined && looksLikeAntigravityExecutable(executable));
        return { identity, supported: identity, cli_version };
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
      if (probe.protocolVersion !== 1 || !isAntigravityAgent({ name: probe.identity }))
        return { auth: auth("unknown", false, Codes.BACKEND_ROUTE_UNVERIFIED), dispose };
      // Antigravity 1.6 answers `initialize` without an authentication field.
      // Opening (and closing) a session is the only ACP-native proof that the
      // CLI is signed in; it sends no prompt and spends no model call.
      let authenticated = probe.authenticated;
      if (authenticated === undefined) {
        const sessionProbe = await acp.probeSession(client, route.workingDirectory,
          options.handshakeTimeoutMs ?? 20_000, probe.supportsCloseSession);
        if (sessionProbe.state === "signed_in") authenticated = true;
        else if (sessionProbe.state === "signed_out") authenticated = false;
      }
      const marker = probe.accountSubject === undefined ? undefined : createHash("sha256").update(probe.accountSubject).digest("hex");
      const state = authenticated === true ? "signed_in" : authenticated === false ? "signed_out" : "unknown";
      return {
        auth: auth(state, true, state === "signed_in" ? undefined : state === "signed_out" ? Codes.NEEDS_HUMAN_AUTH : Codes.AUTH_STATE_UNKNOWN,
          marker, probe.cliVersion),
        dispose,
        start: async (request, resumeId, execution) => {
          const timeout = options.sessionTimeoutMs ?? 20_000;
          if (request.mcpServers?.length && !probe.supportsStdioMcp)
            return { failure: { code: Codes.BACKEND_PROTOCOL_UNSUPPORTED, phase: "dispatch",
              outcome: "not_executed", reason_code: "native_mcp_unsupported" } };
          let systemPrompt: string | undefined;
          if (request.freezeSystemPrompt !== undefined) {
            if (probe.systemPromptChannel === null) return { failure: { code: Codes.BACKEND_PROTOCOL_UNSUPPORTED,
              phase: "dispatch", outcome: "not_executed", reason_code: "native_system_context_unsupported" } };
            try { systemPrompt = request.freezeSystemPrompt(); }
            catch { return { failure: { code: "MEMBER_CONTEXT_UNAVAILABLE", phase: "dispatch", outcome: "not_executed" } }; }
          }
          let id: string;
          if (resumeId !== undefined) {
            if (!probe.supportsLoadSession) return { failure: { code: Codes.BACKEND_PROTOCOL_UNSUPPORTED, phase: "session", outcome: "not_executed" } };
            try { await acp.loadSession(client, resumeId, request.working_directory, timeout, systemPrompt,
              probe.systemPromptChannel ?? undefined, request.mcpServers); }
            catch (error) {
              const unavailable = error instanceof RpcError && (error.data as { sessionNotFound?: unknown } | undefined)?.sessionNotFound === true;
              return { failure: { code: unavailable ? Codes.BACKEND_SESSION_UNAVAILABLE : Codes.BACKEND_PROCESS_FAILED,
                phase: "session", outcome: "not_executed" } };
            }
            id = resumeId;
          } else {
            try {
              const created = await acp.newSession(client, request.working_directory, timeout, systemPrompt,
                probe.systemPromptChannel ?? undefined, request.mcpServers);
              if (!created) return { failure: { code: Codes.BACKEND_PROCESS_FAILED, phase: "session", outcome: "not_executed" } };
              id = created;
            } catch (error) { return { failure: error instanceof RpcError
              ? { code: Codes.BACKEND_PROCESS_FAILED, phase: "session", outcome: "not_executed" }
              : { code: Codes.BACKEND_RESULT_UNKNOWN, phase: "session", outcome: "unknown" } }; }
          }
          // Model and thinking are preset source configuration, not connection
          // state. Both are applied through ACP methods that older/newer servers
          // may drop; a dropped method fails this turn, never the connection.
          if (request.model !== undefined) {
            try { await acp.setModel(client, id, request.model, timeout); }
            catch { return { failure: { code: Codes.BACKEND_PROTOCOL_UNSUPPORTED, phase: "dispatch",
              outcome: "not_executed", reason_code: "native_model_unsupported" } }; }
          }
          if (request.thinking !== undefined) {
            try { await acp.setConfigOption(client, id, "thought_level", request.thinking, timeout); }
            catch { return { failure: { code: Codes.BACKEND_PROTOCOL_UNSUPPORTED, phase: "dispatch",
              outcome: "not_executed", reason_code: "native_thinking_unsupported" } }; }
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
