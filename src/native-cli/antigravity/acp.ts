import type { NormalizedEvent } from "../contract.ts";
import { safeDetail } from "../failure.ts";
import { JsonRpcStdioClient, RpcError } from "../rpc-stdio.ts";
import { AGY_SURFACE, looksLikeAuthRequired } from "./cli.ts";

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
  authMethods: string[];
  /** Present only when the CLI states its authentication state in the answer. */
  authenticated?: boolean;
  supportsLoadSession: boolean;
  /** Only used as an irreversible digest by the caller (§3.1). */
  accountSubject?: string;
}

export type AcpOpenResult =
  | { ok: true; client: JsonRpcStdioClient; probe: AcpProbe }
  | { ok: false; kind: "auth_required" | "unavailable" | "protocol" | "timeout"; detail: string };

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
  const methods = Array.isArray(result?.authMethods) ? result.authMethods : [];
  const authStatus = stringOf(result?.authStatus, result?.auth?.status, result?.authentication?.status);
  const identity = stringOf(result?.agentInfo?.name, result?.agentInfo?.title, result?.agentInfo?.id);
  const accountSubject = stringOf(result?.accountId, result?.account?.id, result?.userId, result?.user?.id, result?.account?.email);
  const authenticated = typeof result?.authenticated === "boolean" ? result.authenticated
    : typeof result?.auth?.authenticated === "boolean" ? result.auth.authenticated
      : authStatus === "signed_in" || authStatus === "authenticated" ? true
        : authStatus === "signed_out" || authStatus === "unauthenticated" ? false : undefined;
  return {
    ...(identity === undefined ? {} : { identity }),
    ...(typeof result?.protocolVersion === "number" ? { protocolVersion: result.protocolVersion } : {}),
    authMethods: methods.map((method: any) => (typeof method === "string" ? method : stringOf(method?.id, method?.name))).filter(Boolean),
    ...(authenticated === undefined ? {} : { authenticated }),
    supportsLoadSession: result?.agentCapabilities?.loadSession === true,
    ...(accountSubject === undefined ? {} : { accountSubject }),
  };
}

function classify(error: unknown, stderr: string): AcpOpenResult {
  if (error instanceof RpcError) {
    const data = error.data as { authRequired?: unknown } | undefined;
    if (data?.authRequired === true || looksLikeAuthRequired(error.message) || looksLikeAuthRequired(stderr))
      return { ok: false, kind: "auth_required", detail: safeDetail(error.message) };
    return { ok: false, kind: "protocol", detail: safeDetail(error.message) };
  }
  const message = error instanceof Error ? error.message : String(error);
  if (looksLikeAuthRequired(`${message} ${stderr}`)) return { ok: false, kind: "auth_required", detail: safeDetail(message) };
  if (/did not answer within/.test(message)) return { ok: false, kind: "timeout", detail: safeDetail(message) };
  return { ok: false, kind: "unavailable", detail: safeDetail(stderr || message) };
}

/**
 * Starts `agy acp` and completes the handshake. On failure the process is
 * terminated before returning, so a failed probe leaves nothing running.
 */
export async function openAcp(options: AcpOpenOptions): Promise<AcpOpenResult> {
  let client: JsonRpcStdioClient;
  try {
    client = new JsonRpcStdioClient({ command: options.command, args: [...AGY_SURFACE.acp], cwd: options.cwd, env: options.env });
  } catch (error) {
    return { ok: false, kind: "unavailable", detail: safeDetail(error) };
  }
  try {
    const result = await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} }, options.timeoutMs);
    return { ok: true, client, probe: probeOf(result) };
  } catch (error) {
    const stderr = client.diagnostics();
    await client.terminate(options.terminateGraceMs ?? 2_000);
    return classify(error, stderr);
  }
}

const contentText = (content: any): string => {
  if (typeof content === "string") return content;
  if (typeof content?.text === "string") return content.text;
  if (Array.isArray(content)) return content.map((part: any) => (typeof part?.text === "string" ? part.text : "")).join("");
  return "";
};

export type PermissionPolicy = "refuse" | "allow";

/**
 * Maps agent → client traffic. Permission requests are answered fail-closed by
 * default: this adapter has no human to ask, and auto-approving tool use is a
 * product decision, not an adapter default (§1.3).
 */
export function attachAcpEvents(client: JsonRpcStdioClient, onEvent: (event: NormalizedEvent) => void, permissions: PermissionPolicy) {
  client.onNotification = (method, params) => {
    if (method !== "session/update" || !params?.update || typeof params.update !== "object") return;
    const update = params.update;
    if (update.sessionUpdate === "agent_message_chunk") {
      const text = contentText(update.content);
      if (text) onEvent({ type: "text", text });
      return;
    }
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      onEvent({
        type: "tool_call",
        name: safeDetail(stringOf(update.title, update.kind, update.toolName) ?? "tool", 120),
        ...(typeof update.status === "string" ? { status: update.status } : {}),
      });
    }
  };
  client.onRequest = (method, params) => {
    if (method === "session/request_permission") return permissionAnswer(params, permissions);
    throw new Error(`unsupported client method ${method}`);
  };
}

function permissionAnswer(params: any, permissions: PermissionPolicy) {
  const options: any[] = Array.isArray(params?.options) ? params.options : [];
  const allow = options.find((option) => /allow/i.test(String(option?.kind ?? "")) || /allow/i.test(String(option?.optionId ?? "")));
  if (permissions === "allow" && allow) return { outcome: { outcome: "selected", optionId: allow.optionId ?? allow.id } };
  const reject = options.find((option) => /reject|deny/i.test(String(option?.kind ?? "")) || /reject|deny/i.test(String(option?.optionId ?? "")));
  if (reject) return { outcome: { outcome: "selected", optionId: reject.optionId ?? reject.id } };
  return { outcome: { outcome: "cancelled" } };
}

const sessionIdOf = (result: any): string | null => stringOf(result?.sessionId, result?.session_id) ?? null;

/** Creates a backend session and returns the opaque continuation ID (§1.5). */
export async function newSession(client: JsonRpcStdioClient, cwd: string, timeoutMs: number): Promise<string | null> {
  const result = await client.request("session/new", { cwd, mcpServers: [] }, timeoutMs);
  return sessionIdOf(result);
}

/**
 * Continues an existing backend session. A rejection here is final: the adapter
 * never retries this as `send` (§2).
 */
export async function loadSession(client: JsonRpcStdioClient, backendSessionId: string, cwd: string, timeoutMs: number): Promise<boolean> {
  await client.request("session/load", { sessionId: backendSessionId, cwd, mcpServers: [] }, timeoutMs);
  return true;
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
