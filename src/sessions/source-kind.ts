import { NATIVE_CLI_KINDS, type NativeCliKind } from "../native-cli/contract.ts";
import { fail } from "../ops/errors.ts";

export type SessionSourceKind = "pi" | NativeCliKind;
export type SourceSelection = { backend_kind?: unknown; provider?: unknown; defaultProvider?: unknown };

function nativeKind(value: unknown): NativeCliKind | undefined {
  return NATIVE_CLI_KINDS.find(kind => kind === value);
}

export function sessionSourceKind(selection: SourceSelection | null | undefined): SessionSourceKind | undefined {
  if (selection != null && (typeof selection !== "object" || Array.isArray(selection))) return undefined;
  const declared = selection?.backend_kind;
  const kind = declared === undefined || declared === "pi" ? "pi" : nativeKind(declared);
  if (kind === undefined) return undefined;
  for (const provider of [selection?.provider, selection?.defaultProvider]) {
    const reserved = typeof provider === "string" ? nativeKind(provider.trim()) : undefined;
    if (reserved !== undefined && reserved !== kind) return undefined;
  }
  return kind;
}

export function isPiSessionSource(selection: SourceSelection | null | undefined): boolean {
  return sessionSourceKind(selection) === "pi";
}

export function requirePiSessionSource(selection: SourceSelection | null | undefined): void {
  if (!isPiSessionSource(selection)) fail("BACKEND_UNAVAILABLE");
}
