import { fail } from "../ops/errors.ts";

const ignored = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu;
const whitespace = /\s+/gu;
const singleSpace = /\s/u;
// Printable ASCII and unified BMP ideographs are already NFKC and cannot
// combine with one another. Their case mapping preserves UTF-16 offsets.
const needsUnicodeNormalization = /[^\x20-\x7e\u3400-\u4dbf\u4e00-\u9fff]/;
const repeatedSpace = / {2,}/g;
const clean = (s: string) => s.normalize("NFKC").replace(ignored, "").trim().replace(whitespace, " ");
export const blockedTermKey = (s: string) => clean(s).toLowerCase();

export function normalizeBlockedTerms(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 200) return fail("INVALID_ARGUMENT", "blocked_terms", { field: "blocked_terms" });
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const [index, input] of value.entries()) {
    const term = typeof input === "string" ? clean(input) : "";
    if (!term || [...term].length > 120) fail("INVALID_ARGUMENT", "blocked_terms", { field: `blocked_terms[${index}]` });
    const key = term.toLowerCase();
    if (!seen.has(key)) { seen.add(key); terms.push(term); }
  }
  return terms;
}

/** Tolerant read for already-persisted lists: a hand-edited config must not make a Station unreadable. */
export function readBlockedTerms(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const entry of value) {
    let normalized: string[];
    try { normalized = normalizeBlockedTerms([entry]); } catch { continue; }
    for (const term of normalized) {
      const key = blockedTermKey(term);
      if (seen.has(key)) continue;
      seen.add(key);
      terms.push(term);
      if (terms.length >= 200) return terms;
    }
  }
  return terms;
}

type Scope = "global" | "station";
interface Term { term: string; scope: Scope; station_id: string | null; key: string }
export function blockedTermPolicy(global: readonly string[], stationId: string | null, station: readonly string[]) {
  const collect = (words: readonly string[], scope: Scope, station_id: string | null) => {
    const terms = new Map<string, Term>();
    for (const term of words) {
      const key = blockedTermKey(term);
      if (key && !terms.has(key)) terms.set(key, { term, scope, station_id, key });
    }
    return [...terms.values()];
  };
  return [...collect(global, "global", null), ...collect(station, "station", stationId)];
}

// When NFKC leaves the input alone, only removed format chars, collapsed
// whitespace and U+0130's default lowercase expansion move offsets.
const retainedSpace = /[^\S\ufeff]/u;
const offsetChanges = /[\s\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+|\u0130/gu;

function sparseOffsets(input: string) {
  const changes: { at: number; size: number; left: number; right: number; shift: number }[] = [];
  let shift = 0;
  for (const { 0: run, index } of input.matchAll(offsetChanges)) {
    const start = index!;
    if (run === "\u0130") {
      changes.push({ at: start - shift, size: 2, left: start, right: start + 1, shift: --shift });
      continue;
    }
    if (run === " ") continue;
    const first = run.search(retainedSpace);
    const size = first < 0 ? 0 : 1;
    let end = run.length;
    if (size) while (!retainedSpace.test(run[end - 1]!)) end--;
    changes.push({ at: start - shift, size, left: start + first, right: start + end, shift: shift += run.length - size });
  }
  const boundary = (index: number, end: boolean) => {
    let left = 0, right = changes.length;
    while (left < right) {
      const middle = (left + right) >>> 1;
      if (changes[middle]!.at <= index) left = middle + 1;
      else right = middle;
    }
    const found = changes[left - 1];
    if (!found) return index + Number(end);
    return index < found.at + found.size ? (end ? found.right : found.left) : index + found.shift + Number(end);
  };
  return (start: number, end: number) => input.slice(boundary(start, false), boundary(end - 1, true));
}

function offsets(input: string, normalized: string): (start: number, end: number) => string {
  if (normalized === input) return sparseOffsets(input);
  const begins: number[] = [];
  const ends: number[] = [];
  const append = (part: string, begin: number, end: number) => {
    for (const point of part.replace(ignored, "")) {
      if (singleSpace.test(point)) {
        if (space) { ends[ends.length - 1] = Math.max(ends.at(-1)!, end); continue; }
        space = true;
        begins.push(begin); ends.push(end);
      } else {
        space = false;
        for (let i = 0; i < point.toLowerCase().length; i++) { begins.push(begin); ends.push(end); }
      }
    }
  };
  let space = false;
  let index = 0;
  // Compatibility decomposition associates each output code point with its
  // contributing input points, even when combining marks reorder or compose.
  const positions = new Map<string, { offsets: number[]; head: number }>();
  for (const point of input) {
    for (const part of point.normalize("NFKD")) {
      let queued = positions.get(part);
      if (!queued) positions.set(part, queued = { offsets: [], head: 0 });
      queued.offsets.push(index, index + point.length);
    }
    index += point.length;
  }
  for (const point of normalized) {
    let left = input.length, right = 0;
    for (const part of point.normalize("NFKD")) {
      const queue = positions.get(part)!;
      left = Math.min(left, queue.offsets[queue.head++]!);
      right = Math.max(right, queue.offsets[queue.head++]!);
    }
    append(point, left, right);
  }
  return (start, end) => {
    let left = input.length, right = 0;
    for (let i = start; i < end; i++) {
      left = Math.min(left, begins[i]!);
      right = Math.max(right, ends[i]!);
    }
    return input.slice(left, right);
  };
}

// For an already NFKC-stable, spacing-stable input, an invariant code unit
// gives a lower bound on where the first match can start, before case folding.
function* stableMatches(input: string, terms: readonly Term[]) {
  let floor = input.length;
  const anchors = terms.length > 1 ? new Map<string, number>() : undefined;
  for (const { key } of terms) {
    let index = key.length - 1;
    while (index >= 0 && key.charCodeAt(index) >= 0x61 && key.charCodeAt(index) <= 0x7a) index--;
    if (index < 0) { floor = 0; break; }
    const anchor = key[index]!;
    let first = anchors?.get(anchor);
    if (first === undefined) {
      first = input.indexOf(anchor);
      anchors?.set(anchor, first);
    }
    if (first >= 0) floor = Math.min(floor, Math.max(0, first - index));
    if (floor === 0) break;
  }
  if (floor === input.length) return;
  const text = (floor === 0 ? input : input.slice(floor)).toLowerCase();
  const positions = terms.length > 1 ? new Map<string, number>() : undefined;
  const lastChars = terms.length > 1 ? new Map<string, number>() : undefined;
  for (const { key, ...term } of terms) {
    let start = positions?.get(key);
    if (start === undefined) {
      let offset = 0;
      if (lastChars) {
        const last = key.at(-1)!;
        let first = lastChars.get(last);
        if (first === undefined) { first = text.indexOf(last); lastChars.set(last, first); }
        offset = first < 0 ? text.length : Math.max(0, first - key.length + 1);
      }
      start = text.indexOf(key, offset);
      positions?.set(key, start);
    }
    if (start >= 0) yield { ...term, span: input.slice(floor + start, floor + start + key.length) };
  }
}

export function* matchBlockedTerms(input: string, terms: readonly Term[]) {
  if (!input || !terms.length) return;
  const simple = !needsUnicodeNormalization.test(input);
  if (simple && (!terms.some(({ key }) => key.includes(" ")) || !input.includes("  "))) {
    yield* stableMatches(input, terms);
    return;
  }
  const normalized = simple ? input : input.normalize("NFKC");
  // No term begins or ends in whitespace. Leaving outer spaces intact cannot
  // affect the first match, and avoids shifting offsets solely for trimming.
  // For terms without spaces, collapsing nonempty runs of ASCII spaces also
  // cannot change which original substring is the first match.
  const cleaned = simple ? input.replace(repeatedSpace, " ")
    : normalized.replace(ignored, "").replace(whitespace, " ");
  const text = cleaned.toLowerCase();
  const offsetsUnchanged = cleaned.length === normalized.length && text.length === cleaned.length;
  const direct = normalized === input && offsetsUnchanged;
  const tailSpan = (start: number, end: number) => {
    if (!offsetsUnchanged || normalized.length - start > 512) return;
    // An identical suffix starting at a printable ASCII starter has a stable
    // NFKC boundary, even if the preceding text changed length.
    const ch = normalized.charCodeAt(start);
    if (ch < 0x20 || ch > 0x7e || !input.endsWith(normalized.slice(start))) return;
    const shift = input.length - normalized.length;
    return input.slice(start + shift, end + shift);
  };
  let span: ReturnType<typeof offsets> | undefined;
  const matches = terms.length > 1 ? new Map<string, string | undefined>() : undefined;
  for (const { key, ...term } of terms) {
    if (matches?.has(key)) {
      const slice = matches.get(key);
      if (slice !== undefined) yield { ...term, span: slice };
      continue;
    }
    const start = text.indexOf(key);
    const end = start + key.length;
    const slice = start < 0 ? undefined : direct
      ? input.slice(start, end) : (normalized !== input ? tailSpan(start, end) : undefined)
        ?? (span ??= offsets(input, normalized))(start, end);
    matches?.set(key, slice);
    if (slice !== undefined) yield { ...term, span: slice };
  }
}

export type WarningSource = "assistant_text" | "tool_call" | "board_content" | "cue_message";
export interface OutputAuthor { session_id: string | null; station_id: string | null; agent: string; turn_id: string | null }
export interface BlockedTermWarning extends OutputAuthor {
  code: "AGENT_OUTPUT_BLOCKED_TERM";
  term: string;
  span: string;
  scope: Scope;
  source: WarningSource;
  message: string;
}
export function warnBlockedOutput(author: OutputAuthor, source: WarningSource, text: string, terms: readonly Term[]): BlockedTermWarning[] {
  return [...matchBlockedTerms(text, terms)].map(({ scope, term, span }) => ({
    code: "AGENT_OUTPUT_BLOCKED_TERM", ...author, term, scope, source, span,
    message: `WARNING: Agent '${author.agent}' output contains blocked term '${term}' (${scope} scope).`,
  }));
}
export const blockedWarningKey = (w: BlockedTermWarning) => JSON.stringify([
  w.session_id, w.agent, w.turn_id, w.source, w.scope, w.station_id, blockedTermKey(w.term),
]);
export function uniqueBlockedWarnings(warnings: BlockedTermWarning[], seen = new Set<string>()) {
  return warnings.filter(w => {
    const key = blockedWarningKey(w);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
export function blockedWarningLine(w: BlockedTermWarning, own = false) {
  const prefix = own ? "Your output" : `Agent ${JSON.stringify(w.agent)} output`;
  return `WARNING [${w.code}]: ${prefix} contains blocked term ${JSON.stringify(w.term)} (${w.scope} scope).${own ? " Please avoid using blocked terms." : ""}`;
}

interface OutputText { source: WarningSource; text: string }
function* strings(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (value && typeof value === "object") for (const child of Object.values(value)) yield* strings(child);
}
export function* blockedToolText(name: unknown, args: unknown): Generator<OutputText> {
  if (name === "board_write" || name === "cue") {
    const value = (args as Record<string, unknown> | undefined)?.[name === "board_write" ? "content" : "message"];
    if (typeof value === "string") yield { source: name === "board_write" ? "board_content" : "cue_message", text: value };
    return;
  }
  for (const text of strings(args)) yield { source: "tool_call", text };
}
export function* blockedAssistantText(content: unknown, includeProjectedThinking = false): Generator<OutputText> {
  if (typeof content === "string") yield { source: "assistant_text", text: content };
  if (!Array.isArray(content)) return;
  for (const part of content) {
    if (part?.type === "text" && typeof part.text === "string") yield { source: "assistant_text", text: part.text };
    else if (part?.type === "toolCall") yield* blockedToolText(part.name, part.arguments);
    else if (includeProjectedThinking && part?.type === "thinking" && part.redacted !== true && part.omitted !== true && typeof part.text === "string") {
      yield { source: "assistant_text", text: part.text };
    }
  }
}
