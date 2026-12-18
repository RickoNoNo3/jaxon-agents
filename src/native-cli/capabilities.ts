import type { NativeCliKind } from "./contract.ts";
import type { FailureInput } from "./driver.ts";
import { Codes } from "./failure.ts";

/**
 * Model and thinking are preset source configuration, never connection
 * configuration (connections contract §6.1). The product ships a static curated
 * picker and lets a human type a value, but a value is only usable when the CLI
 * itself offers the control and the value has the shape that control accepts.
 * Nothing here guesses a flag: `flags` is what the CLI's own help confirmed.
 */
export type NativeThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

export const NATIVE_THINKING_LEVELS: readonly NativeThinkingLevel[] =
  Object.freeze(["off", "minimal", "low", "medium", "high", "xhigh"] as const);

export const nativeMediaQualification = Object.freeze({ image: "BLOCKED_CLI_CAPABILITY", audio: "BLOCKED_CLI_CAPABILITY" } as const);

export interface NativeCliCapabilities {
  readonly media: typeof nativeMediaQualification;
  readonly kind: NativeCliKind;
  readonly cli_version?: string;
  /** Curated defaults shipped with this release; empty when none are documented. */
  readonly models: readonly string[];
  /** True only when the CLI confirmed it accepts a model selector. */
  readonly accepts_custom_model: boolean;
  /** Thinking levels the CLI exposes a verified control for; empty when it has none. */
  readonly thinking: readonly NativeThinkingLevel[];
  /** Options confirmed by the CLI's own help output; the only ones ever passed. */
  readonly flags: readonly string[];
}

/** Claude Code documents these model aliases as selectors for `--model`. */
const claudeModelAliases: readonly string[] = Object.freeze(["sonnet", "opus", "haiku"]);

const modelToken = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function parseFlags(text: string): ReadonlySet<string> {
  const flags = new Set<string>();
  for (const match of text.matchAll(/(?:^|[\s,()=`'"])(--[a-z][a-z0-9-]{1,63})/g)) flags.add(match[1]);
  return flags;
}

export function nativeCapabilities(kind: NativeCliKind, cliVersion: string | undefined,
  flags: ReadonlySet<string>): NativeCliCapabilities {
  if (kind === "claude_code") return Object.freeze({
    kind, cli_version: cliVersion, media: nativeMediaQualification,
    models: claudeModelAliases,
    accepts_custom_model: flags.has("--model"),
    thinking: Object.freeze([] as NativeThinkingLevel[]),
    flags: Object.freeze([...flags].sort()),
  });
  // Antigravity's ACP server accepts `session/set_model` and a `thought_level`
  // config option. The CLI remains the authority on which model ids exist: an
  // unknown id fails that turn, not the connection.
  return Object.freeze({
    kind, cli_version: cliVersion, media: nativeMediaQualification, models: Object.freeze([] as string[]),
    accepts_custom_model: true,
    thinking: Object.freeze(["low", "medium", "high", "xhigh"] as NativeThinkingLevel[]),
    flags: Object.freeze([...flags].sort()),
  });
}

/**
 * Rejects a selection the CLI cannot honour instead of dropping it silently. A
 * model value is only shaped-checked here; the CLI remains the authority that a
 * particular model exists, so an unknown one fails that turn, not the connection.
 */
export function validateNativeSelection(capabilities: NativeCliCapabilities,
  selection: { model?: string; thinking?: string }): FailureInput | null {
  const unsupported = (reason_code: string): FailureInput =>
    ({ code: Codes.BACKEND_PROTOCOL_UNSUPPORTED, phase: "dispatch", outcome: "not_executed", reason_code });
  if (selection.model !== undefined) {
    if (!capabilities.accepts_custom_model) return unsupported("native_model_unsupported");
    if (!modelToken.test(selection.model)) return unsupported("native_model_invalid");
  }
  if (selection.thinking !== undefined) {
    const level = NATIVE_THINKING_LEVELS.find(value => value === selection.thinking);
    if (level === undefined || !capabilities.thinking.includes(level)) return unsupported("native_thinking_unsupported");
  }
  return null;
}
