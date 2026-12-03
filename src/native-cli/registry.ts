import type { AntigravityOptions } from "./antigravity/adapter.ts";
import { createAntigravitySource } from "./antigravity/adapter.ts";
import { createClaudeCodeSource, type ClaudeCodeOptions } from "./claude-code.ts";
import type { NativeCliOptions } from "./adapter.ts";
import type { NativeCliKind, NativeCliSourceAdapter } from "./contract.ts";


export interface NativeCliRegistration {
  claude_code?: ClaudeCodeOptions;
  antigravity?: AntigravityOptions;
}

export function registeredNativeCliSources(options: NativeCliRegistration = {}): ReadonlyMap<NativeCliKind, NativeCliSourceAdapter> {
  const sources = new Map<NativeCliKind, NativeCliSourceAdapter>();
  if (options.claude_code) sources.set("claude_code", createClaudeCodeSource(options.claude_code));
  if (options.antigravity) sources.set("antigravity", createAntigravitySource(options.antigravity));
  return sources;
}

export function createConnectionAdapter(options: NativeCliOptions & { kind: NativeCliKind; executable?: string | null }) {
  return options.kind === "claude_code" ? createClaudeCodeSource(options) : createAntigravitySource(options);
}

export async function inspectNativeConnection(draft: { kind: NativeCliKind; executable_path?: string | null }) {
  const inspected = await createConnectionAdapter({ kind: draft.kind, executable: draft.executable_path,
    workingDirectory: process.cwd(), journalDirectory: "" }).inspect();
  return { check_state: inspected.state, resolved_executable_path: inspected.resolved_executable_path ?? undefined,
    cli_version: inspected.cli_version ?? undefined, reason_code: inspected.reason_code ?? undefined,
    checked_at: inspected.checked_at };
}
