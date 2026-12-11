import * as fs from "node:fs";
import * as path from "node:path";
import { DATA_ROOT, STATE } from "../root.ts";
import { platform } from "../platform/index.ts";
import { atomic, json } from "../stations/station-store.ts";
import { normalizeBlockedTerms, readBlockedTerms } from "./blocked-terms.ts";

export const configFile = path.join(DATA_ROOT, "config.json");
export const dispatchDirectory = path.join(STATE, "dispatch");
const termsLog = path.join(dispatchDirectory, "blocked-terms-policy.jsonl");
const sameTerms = (a: readonly unknown[], b: readonly string[]) =>
  a.length === b.length && a.every((term, i) => term === b[i]);

function lastObservedTerms(): string[] {
  try {
    const rows = fs.readFileSync(termsLog, "utf8").trimEnd().split("\n");
    for (const row of rows.reverse()) {
      try {
        const { blocked_terms } = JSON.parse(row);
        if (Array.isArray(blocked_terms)) return readBlockedTerms(blocked_terms);
      } catch { /* Ignore incomplete records. */ }
    }
  } catch { /* An unavailable audit log must not affect the effective policy. */ }
  return [];
}

// Console writes and local file edits share one audit trail; the previous list is
// the one that was actually in force, so a repaired config reads correctly.
function recordTerms(previous: string[], blocked_terms: string[], origin: "local_config" | "console") {
  platform.createPrivateDirectory(dispatchDirectory);
  fs.appendFileSync(termsLog, JSON.stringify({ at: Date.now(), origin, previous, blocked_terms }) + "\n",
    { mode: platform.privateFileMode });
}
let observedTerms: string[] | undefined;

export function readConfig() {
  try {
    const value = JSON.parse(fs.readFileSync(configFile, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object");
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

/**
 * Global blocked terms (`config.blocked_terms`). Read on use so a console or
 * config-file edit applies to live sessions and later tool calls without a restart.
 */
export function getBlockedTerms({ audit = true } = {}): string[] {
  let terms: string[];
  try { terms = readBlockedTerms(readConfig().blocked_terms); }
  catch { return observedTerms ?? []; }
  if (!audit) return terms;
  const previous = observedTerms ??= lastObservedTerms();
  if (!sameTerms(previous, terms)) {
    try { recordTerms(previous, terms, "local_config"); observedTerms = terms; }
    catch { /* An unwritable audit file must not fail the gate it audits. */ }
  }
  return terms;
}

/**
 * Human console only; deliberately not an operation exposed by any tool registry.
 * Always rewrites the stored list, so it also repairs entries that a previous
 * hand edit left invalid instead of echoing them back.
 */
export function setBlockedTerms(value: unknown): string[] {
  const blocked_terms = normalizeBlockedTerms(value);
  const config = readConfig();
  const stored = config.blocked_terms;
  if (Array.isArray(stored) && sameTerms(stored, blocked_terms)) return blocked_terms;
  atomic(configFile, json({ ...config, blocked_terms }));
  recordTerms(readBlockedTerms(stored), blocked_terms, "console");
  observedTerms = blocked_terms;
  return blocked_terms;
}
