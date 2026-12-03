import type { AntigravityOptions } from "./antigravity/adapter.ts";
import { createAntigravitySource } from "./antigravity/adapter.ts";
import { createClaudeCodeSource, type ClaudeCodeOptions } from "./claude-code.ts";
import type { NativeCliKind, NativeCliSourceAdapter } from "./contract.ts";

const admission: Readonly<Record<NativeCliKind, boolean>> = Object.freeze({ claude_code: false, antigravity: false });

export interface NativeCliRegistration {
  claude_code?: ClaudeCodeOptions;
  antigravity?: AntigravityOptions;
}

export function registeredNativeCliSources(options: NativeCliRegistration = {}): ReadonlyMap<NativeCliKind, NativeCliSourceAdapter> {
  const sources = new Map<NativeCliKind, NativeCliSourceAdapter>();
  if (admission.claude_code && options.claude_code) sources.set("claude_code", createClaudeCodeSource(options.claude_code));
  if (admission.antigravity && options.antigravity) sources.set("antigravity", createAntigravitySource(options.antigravity));
  return sources;
}
