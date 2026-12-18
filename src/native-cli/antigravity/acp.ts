import type { NativeMcpServer, NormalizedEvent } from "../contract.ts";
import { JsonRpcStdioClient, RpcError } from "../rpc-stdio.ts";
import { agentVersion, isAuthRequired, sessionModelIds, supportsCloseSession, supportsLoadSession, supportsStdioMcp,
  systemPromptChannel, type SystemPromptChannel } from "./compat.ts";

/**
 * Agent Client Protocol (ACP) over stdio, as the official `agy acp` server
 * exposes it. This module only maps the protocol; it never decides product
 * state. Everything it returns is either a bounded normalized event or a
 * classified failure that the adapter turns into the contract's failure table.
 */

export interface AcpProbe {
  /** Whatever the CLI calls itself; route verification depends on it (§1.3). */
  identity?: string;
  protocolVersion?: number;
  cliVersion?: string;
  /** Present only when the CLI states its authentication state in the answer. */
  authenticated?: boolean;
  supportsLoadSession: boolean;
  supportsCloseSession: boolean;
  supportsStdioMcp: boolean;
  systemPromptChannel: SystemPromptChannel | null;
  /** Model ids the ACP server advertised while answering the handshake. */
  models: readonly string[];
  /** Only used as an irreversible digest by the caller (§3.1). */
  accountSubject?: string;
}

export interface AcpAuthProbe {
  state: "signed_in" | "signed_out" | "unknown";
  /** A session was created and closed without sending a prompt. */
  session_usable: boolean;
  models: readonly string[];
}

export type AcpOpenResult =
  | { ok: true; client: JsonRpcStdioClient; probe: AcpProbe }
  | { ok: false; kind: "auth_required" | "unavailable" | "protocol" };

export interface AcpOpenOptions {
  command: string;
  env: Record<string, string>;
  cwd: string;
  timeoutMs: number;
  terminateGraceMs?: number;
}

const stringOf = (...values: unknown[]) => values.find((value): value is string => typeof value === "string" && value.length > 0);

/** Extracts the initialize answer without assuming a single vendor's shape. */
function probeOf(result: any): AcpProbe {
  const identity = stringOf(result?.agentInfo?.name, result?.agentInfo?.title, result?.agentInfo?.id);
  const accountSubject = stringOf(result?.accountId, result?.account?.id, result?.userId, result?.user?.id, result?.account?.email);
  const statuses = [result?.authStatus, result?.auth?.status, result?.authentication?.status];
  const flags = [result?.authenticated, result?.auth?.authenticated].filter(value => typeof value === "boolean");
  for (const status of statuses) {
    if (status === "signed_in" || status === "authenticated") flags.push(true);
    else if (status === "signed_out" || status === "unauthenticated") flags.push(false);
  }
  const authenticated = flags.every(flag => flag === flags[0]) ? flags[0] : undefined;
  const capabilities = result?.agentCapabilities;
  return {
    ...(identity === undefined ? {} : { identity }),
    ...(typeof result?.protocolVersion === "number" ? { protocolVersion: result.protocolVersion } : {}),
    ...(agentVersion(result?.agentInfo) === undefined ? {} : { cliVersion: agentVersion(result?.agentInfo) }),
    ...(authenticated === undefined ? {} : { authenticated }),
    supportsLoadSession: supportsLoadSession(capabilities),
    supportsCloseSession: supportsCloseSession(capabilities),
    supportsStdioMcp: supportsStdioMcp(capabilities, result?.protocolVersion),
    systemPromptChannel: systemPromptChannel(capabilities),
    models: sessionModelIds(result),
    ...(accountSubject === undefined ? {} : { accountSubject }),
  };
}

export async function openAcp(options: AcpOpenOptions): Promise<AcpOpenResult> {
  let client: JsonRpcStdioClient;
  try {
    client = new JsonRpcStdioClient({ command: options.command, args: ["acp"], cwd: options.cwd, env: options.env });
  } catch {
    return { ok: false, kind: "unavailable" };
  }
  try {
    const result = await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} }, options.timeoutMs);
    return { ok: true, client, probe: probeOf(result) };
  } catch (error) {
    await client.terminate(options.terminateGraceMs ?? 2_000);
    return { ok: false, kind: error instanceof RpcError &&
      (error.data as { authRequired?: unknown } | undefined)?.authRequired === true ? "auth_required" : "protocol" };
  }
}

const contentText = (content: any): string => {
  if (typeof content === "string") return content;
  if (typeof content?.text === "string") return content.text;
  if (Array.isArray(content)) return content.map((part: any) => (typeof part?.text === "string" ? part.text : "")).join("");
  return "";
};

export function attachAcpEvents(client: JsonRpcStdioClient, sessionId: string, onEvent: (event: NormalizedEvent) => void) {
  client.onNotification = (method, params) => {
    if (method !== "session/update" || params?.sessionId !== sessionId || !params?.update) return;
    const update = params.update;
    if (update.sessionUpdate === "agent_message_chunk") {
      const text = contentText(update.content);
      if (text) onEvent({ type: "text", text });
    } else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const name = stringOf(update.toolName, update.tool_name, update.name, update.title, update.kind) ?? "tool";
      onEvent({ type: "tool_call", name, status: typeof update.status === "string" ? update.status : undefined });
    }
  };
  client.onRequest = (method, params) => {
    if (method === "session/request_permission") {
      // Pi member sessions run with --no-approve. ACP hosts ask per tool call;
      // pick the offered allow option and never invent one.
      const options = Array.isArray(params?.options) ? params.options : [];
      const allow = options.find((option: any) => option?.kind === "allow_once")
        ?? options.find((option: any) => option?.kind === "allow_always");
      return allow?.optionId === undefined ? { outcome: { outcome: "cancelled" } }
        : { outcome: { outcome: "selected", optionId: allow.optionId } };
    }
    throw new Error();
  };
}

const sessionIdOf = (result: any): string | null => stringOf(result?.sessionId, result?.session_id) ?? null;

const mcpServersParam = (servers: readonly NativeMcpServer[] | undefined) =>
  (servers ?? []).map(server => ({
    type: "stdio" as const,
    name: server.name,
    command: server.command,
    args: server.args,
    env: Object.entries(server.env).map(([name, value]) => ({ name, value })),
  }));

const systemPromptParam = (channel: SystemPromptChannel | undefined, text: string | undefined) => {
  if (channel === undefined || text === undefined) return {};
  if (channel === "antigravity_meta")
    return { _meta: { antigravity: { systemPrompt: { append: text } } } };
  return { systemPrompt: { mode: "append", content: [{ type: "text", text }] } };
};

/** Creates a backend session and returns the opaque continuation ID (§1.5). */
export async function newSession(client: JsonRpcStdioClient, cwd: string, timeoutMs: number,
  systemPrompt?: string, channel?: SystemPromptChannel, mcpServers?: readonly NativeMcpServer[]): Promise<string | null> {
  const result = await client.request("session/new", {
    cwd, mcpServers: mcpServersParam(mcpServers), ...systemPromptParam(channel, systemPrompt)
  }, timeoutMs);
  return sessionIdOf(result);
}

/**
 * Confirms that the ACP server can open a session without sending a prompt.
 * Some ACP servers (Antigravity 1.6 does) omit any authentication field from
 * `initialize`, so this is the only sign-in evidence that does not spend a
 * model call. The probe session is closed when the server advertises close.
 */
export async function probeSession(client: JsonRpcStdioClient, cwd: string, timeoutMs: number,
  supportsClose: boolean): Promise<AcpAuthProbe> {
  let result: any;
  try { result = await client.request("session/new", { cwd, mcpServers: [] }, timeoutMs); }
  catch (error) {
    return { state: isAuthRequired(error) ? "signed_out" : "unknown", session_usable: false, models: [] };
  }
  const id = sessionIdOf(result);
  if (id !== null && supportsClose) {
    try { await client.request("session/close", { sessionId: id }, Math.min(timeoutMs, 10_000)); } catch { /* best effort */ }
  }
  return { state: "signed_in", session_usable: true, models: sessionModelIds(result) };
}

/**
 * Continues an existing backend session. A rejection here is final: the adapter
 * never retries this as `send` (§2).
 */
export async function loadSession(client: JsonRpcStdioClient, backendSessionId: string, cwd: string, timeoutMs: number,
  systemPrompt?: string, channel?: SystemPromptChannel, mcpServers?: readonly NativeMcpServer[]): Promise<boolean> {
  await client.request("session/load", {
    sessionId: backendSessionId, cwd, mcpServers: mcpServersParam(mcpServers), ...systemPromptParam(channel, systemPrompt)
  }, timeoutMs);
  return true;
}

/** Selects a model for this backend session when the server supports it (§6.1). */
export async function setModel(client: JsonRpcStdioClient, sessionId: string, modelId: string, timeoutMs: number): Promise<void> {
  await client.request("session/set_model", { sessionId, modelId }, timeoutMs);
}

/** Selects a config option such as `thought_level` for this backend session. */
export async function setConfigOption(client: JsonRpcStdioClient, sessionId: string, configId: string,
  value: string, timeoutMs: number): Promise<void> {
  await client.request("session/set_config_option", { sessionId, configId, value }, timeoutMs);
}

export interface PromptTerminal {
  stopReason?: string;
}

export function prompt(client: JsonRpcStdioClient, sessionId: string, input: string): Promise<PromptTerminal> {
  return client.request<PromptTerminal>("session/prompt", { sessionId, prompt: [{ type: "text", text: input }] });
}

/** Asks the CLI to stop; only the CLI's own answer confirms a stop (§3.3). */
export function cancel(client: JsonRpcStdioClient, sessionId: string) {
  client.notify("session/cancel", { sessionId });
}
