import { Codes } from "./failure.ts";

/**
 * Candidate selection for automatic mode (connections contract §3.2). The rule
 * that matters most is the one about *stopping*: once a candidate is genuinely
 * this CLI at a supported version it is fixed for the whole check, and a failure
 * after it is reported as that candidate's real failure. Silently moving on would
 * quietly change the executing identity or account.
 */

export interface CandidateIdentity {
  /** True only when the executable itself said it is this CLI. */
  readonly identity: boolean;
  readonly cli_version?: string;
  /** False when the identity is right but the version is not one this build speaks. */
  readonly supported: boolean;
}

export type CandidateInspect = (executable: string) => Promise<CandidateIdentity>;

export type CandidateSearch =
  | { readonly state: "selected"; readonly executable: string; readonly cli_version?: string; readonly examined: number }
  | { readonly state: "not_found"; readonly examined: number; readonly reason_code: string }
  | { readonly state: "unsupported"; readonly executable: string; readonly cli_version?: string; readonly examined: number };

const notFound = (examined: number, reason_code: string): CandidateSearch => ({ state: "not_found", examined, reason_code });

/**
 * @param explicit the user-configured path, or null/undefined for automatic mode
 * @param candidates the ordered automatic candidates
 */
export async function searchCandidates(explicit: string | null | undefined, candidates: readonly string[],
  inspect: CandidateInspect): Promise<CandidateSearch> {
  if (explicit !== null && explicit !== undefined && explicit.trim() !== "") {
    const executable = candidates[0];
    if (executable === undefined) return notFound(0, "native_explicit_path_invalid");
    const identity = await inspect(executable);
    if (!identity.identity) return notFound(1, "native_identity_mismatch");
    if (!identity.supported) return { state: "unsupported", executable, cli_version: identity.cli_version, examined: 1 };
    return { state: "selected", executable, cli_version: identity.cli_version, examined: 1 };
  }
  let firstUnsupported: { executable: string; cli_version?: string } | undefined;
  let examined = 0;
  for (const executable of candidates) {
    examined += 1;
    const identity = await inspect(executable);
    if (!identity.identity) continue;
    if (!identity.supported) {
      firstUnsupported ??= { executable, cli_version: identity.cli_version };
      continue;
    }
    return { state: "selected", executable, cli_version: identity.cli_version, examined };
  }
  if (firstUnsupported !== undefined)
    return { state: "unsupported", executable: firstUnsupported.executable, cli_version: firstUnsupported.cli_version, examined };
  return notFound(examined, "native_cli_not_found");
}

/** The failure a search result becomes when no candidate could be used. */
export function candidateFailure(search: Exclude<CandidateSearch, { state: "selected" }>) {
  return { code: Codes.BACKEND_UNAVAILABLE, phase: "routing", outcome: "not_executed", reason_code: search.state === "not_found" ? search.reason_code : "native_version_unsupported" } as const;
}