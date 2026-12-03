import type { NativeCliKind, NativeCliSourceAdapter } from "./contract.ts";
import { ANTIGRAVITY_ADMISSION, createAntigravitySource, type Admission } from "./antigravity/adapter.ts";

/**
 * The native CLI sources this release can register.
 *
 * Two independent gates decide membership, and both are product facts rather
 * than runtime switches: Antigravity needs feasibility and licence (§1.6, §9.3),
 * Claude Code needs the Anthropic distribution answer and has its own adapter.
 * Codex is deliberately absent: it keeps using Pi's existing `openai-codex`
 * OAuth and must never be routed through a native adapter (§1.4).
 *
 * While a source is not admitted nothing is registered, so a session that asks
 * for it is refused as `BACKEND_UNAVAILABLE` before any process is started.
 */
export interface NativeCliRegistration {
  admission?: Admission;
}

export function nativeCliSource(kind: NativeCliKind, registration: NativeCliRegistration = {}): NativeCliSourceAdapter | null {
  if (kind === "antigravity") {
    const admission = registration.admission ?? ANTIGRAVITY_ADMISSION;
    return admission === "admitted" ? createAntigravitySource({ ...registration, admission }) : null;
  }
  // The Claude Code adapter registers from its own module once its licence gate opens.
  return null;
}

export function registeredNativeCliSources(registration: NativeCliRegistration = {}): NativeCliSourceAdapter[] {
  return (["antigravity", "claude_code"] as const)
    .map((kind) => nativeCliSource(kind, registration))
    .filter((adapter): adapter is NativeCliSourceAdapter => adapter !== null);
}
