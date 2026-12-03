import { NATIVE_CLI_KINDS } from "../native-cli/contract.ts";
import { fail } from "../ops/errors.ts";

type SourceSelection = { backend_kind?: unknown; provider?: unknown; defaultProvider?: unknown };

export function isPiSessionSource(selection: SourceSelection | null | undefined): boolean {
  const reserved = (value: unknown) => typeof value === "string" && NATIVE_CLI_KINDS.some(kind => kind === value.trim());
  return !reserved(selection?.provider) && !reserved(selection?.defaultProvider) &&
    (selection?.backend_kind === undefined || selection.backend_kind === "pi");
}

export function requirePiSessionSource(selection: SourceSelection | null | undefined): void {
  if (!isPiSessionSource(selection)) fail("BACKEND_UNAVAILABLE");
}
