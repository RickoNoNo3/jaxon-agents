/**
 * Antigravity CLI compatibility helpers.
 *
 * The CLI and its ACP server are versioned independently of JaXon. Their
 * human-facing labels have already changed at least once (`Antigravity CLI`,
 * `Antigravity ACP Server`) and `--version` is not guaranteed to repeat the
 * product name. Everything in this module is deliberately tolerant: it accepts
 * every spelling we have observed and treats the ACP handshake, not the version
 * banner, as the authoritative identity check.
 */

const SEMVER = /(?:^|[\s(]v?)(\d+\.\d+\.\d+)(?:[\s)]|$)/i;

/** `agy --version` has printed both `1.6.0` and `<product> 1.6.0` shapes. */
export function parseCliVersion(stdout: string): string | undefined {
  const text = typeof stdout === "string" ? stdout.trim() : "";
  if (text === "") return undefined;
  const labelled = /^(?:google\s+)?(?:antigravity|agy)(?:\s+(?:cli|acp))?(?:\s+version)?\s+v?(\d+\.\d+\.\d+)\b/i.exec(text);
  if (labelled) return labelled[1];
  const bracketed = /^v?(\d+\.\d+\.\d+)\s*\((?:google\s+)?(?:antigravity|agy)(?:\s+(?:cli|acp))?\)$/i.exec(text);
  if (bracketed) return bracketed[1];
  const bare = /^v?(\d+\.\d+\.\d+)$/.exec(text);
  if (bare) return bare[1];
  // Last resort for banners with extra decoration; still anchored to a semver.
  const anywhere = SEMVER.exec(text);
  return anywhere?.[1];
}

/** True when the executable name looks like the Antigravity CLI entry point. */
export function looksLikeAntigravityExecutable(executable: string): boolean {
  return /(^|[\\/])agy(?:\.exe)?$/i.test(executable);
}

/** The ACP server has identified itself as `Antigravity ACP Server` since 1.6. */
export function isAntigravityAgent(info: { name?: unknown; title?: unknown; id?: unknown } | undefined): boolean {
  const names = [info?.name, info?.title, info?.id]
    .filter((value): value is string => typeof value === "string" && value.length > 0);
  return names.some(value => /\bantigravity\b/i.test(value));
}

/** Version advertised in `agentInfo.version`, when it is a normal semver. */
export function agentVersion(info: { version?: unknown } | undefined): string | undefined {
  return typeof info?.version === "string" && /^\d+\.\d+\.\d+$/.test(info.version) ? info.version : undefined;
}

/** ACP implementations have used both camelCase and snake_case capability keys. */
export function supportsLoadSession(capabilities: any): boolean {
  return capabilities?.loadSession === true || capabilities?.load_session === true;
}

export function supportsCloseSession(capabilities: any): boolean {
  const session = capabilities?.sessionCapabilities ?? capabilities?.session_capabilities;
  return session?.close !== undefined || capabilities?.closeSession === true || capabilities?.close_session === true;
}

/**
 * ACP v1 advertises `sessionCapabilities.systemPrompt`; Antigravity 1.6 also
 * advertises it under its `_meta.antigravity.systemPrompt.append` extension.
 * Both mean the same thing: `session/new` accepts `{mode:"append",content}`.
 */
export type SystemPromptChannel = "antigravity_meta" | "acp";

export function systemPromptChannel(capabilities: any): SystemPromptChannel | null {
  const meta = capabilities?._meta?.antigravity?.systemPrompt ?? capabilities?._meta?.antigravity?.system_prompt;
  // Antigravity 1.6 accepts `_meta.antigravity.systemPrompt.append` as a string
  // and silently ignores the ACP v1 `systemPrompt` object, so prefer its own
  // extension whenever it is advertised.
  if (meta === true || meta?.append === true) return "antigravity_meta";
  const session = capabilities?.sessionCapabilities ?? capabilities?.session_capabilities;
  if (session?.systemPrompt !== undefined || session?.system_prompt !== undefined) return "acp";
  return null;
}

/** Reads model ids from either the `models` block or a model `configOptions` entry. */
export function sessionModelIds(result: any): string[] {
  const available = result?.models?.availableModels ?? result?.models?.available_models;
  if (Array.isArray(available)) {
    return available.map((model: any) => model?.modelId ?? model?.model_id ?? model?.id)
      .filter((id: unknown): id is string => typeof id === "string" && id.length > 0);
  }
  const options = Array.isArray(result?.configOptions) ? result.configOptions : Array.isArray(result?.config_options) ? result.config_options : [];
  const modelOption = options.find((option: any) => option?.category === "model" || option?.id === "model");
  const values = Array.isArray(modelOption?.options) ? modelOption.options : [];
  return values.map((option: any) => option?.value ?? option?.id)
    .filter((id: unknown): id is string => typeof id === "string" && id.length > 0);
}

/**
 * ACP v1 requires stdio MCP; v2 advertises `session.mcp.stdio`. Treat v1 as
 * supported and require the explicit v2 capability.
 */
export function supportsStdioMcp(capabilities: any, protocolVersion?: number): boolean {
  if (protocolVersion === 1) return true;
  const mcp = capabilities?.session?.mcp ?? capabilities?.session?.mcpServers ?? capabilities?.sessionCapabilities?.mcp;
  return mcp?.stdio !== undefined && mcp?.stdio !== null;
}

/** ACP auth failures are exposed as `authRequired` (or its snake_case spelling). */
export function isAuthRequired(error: unknown): boolean {
  const data = (error as { data?: any } | null)?.data;
  return data?.authRequired === true || data?.auth_required === true || data?.code === "auth_required"
    || (error as { code?: unknown } | null)?.code === 401;
}