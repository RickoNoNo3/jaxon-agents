import { fail } from "../ops/errors.ts";

const ignored = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu;
const whitespace = /\s+/gu;
const singleSpace = /\s/u;
// Printable ASCII and unified BMP ideographs are already NFKC and cannot
// combine with one another. Their case mapping preserves UTF-16 offsets.
const needsUnicodeNormalization = /[^\x20-\x7e\u3400-\u4dbf\u4e00-\u9fff]/;
// These width forms normalize one-for-one to ASCII; their output cannot
// compose with adjacent characters inside this repertoire.
const needsComplexNormalization = /[^\x20-\x7e\u3000\u3400-\u4dbf\u4e00-\u9fff\uff01-\uff5e]/;
const repeatedSpace = / {2,}/g;
const repeatedWidthSpace = /[ \u3000]{2}/;
const collapse = (s: string) => s.replace(ignored, "").replace(whitespace, " ");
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

function sparseOffsets(input: string, original = input) {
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
  return (start: number, end: number) => original.slice(boundary(start, false), boundary(end - 1, true));
}

type Span = (start: number, end: number) => string;
type TailSpan = (start: number, end: number) => string | undefined;

function compatibilityOffsets(input: string, normalized: string): Span {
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

const tailWindow = 1024;

function tailOffsets(input: string, normalized: string, text: string): TailSpan | undefined {
  // A non-space printable ASCII starter in NFKD cannot compose backwards or
  // reorder across the seam. Its contributing raw code point can start an
  // independent mapping, even when that point expands (e.g. a ligature).
  let cut = input.length - tailWindow;
  for (const point of input.slice(cut)) {
    const first = point.normalize("NFKD").charCodeAt(0);
    if (first >= 0x21 && first <= 0x7e) break;
    cut += point.length;
  }
  if (cut === input.length) return;
  const raw = input.slice(cut);
  const suffix = raw.normalize("NFKC");
  if (!normalized.endsWith(suffix)) return;
  const folded = collapse(suffix).toLowerCase();
  if (!text.endsWith(folded)) return;
  const base = text.length - folded.length;
  const span = compatibilityOffsets(raw, suffix);
  return (start, end) => start < base ? undefined : span(start - base, end - base);
}

// When normalization preserves offsets and spacing, each spelling of an
// anchor gives a lower bound on where the first match can start.
const widthAnchors = new Map<number, RegExp>();
function firstAnchor(input: string, anchor: string, widthForms: boolean) {
  const code = anchor.charCodeAt(0);
  if (!widthForms || code < 0x20 || code > 0x7e) return input.indexOf(anchor);
  let pair = widthAnchors.get(code);
  if (!pair) {
    // Only fixed numeric code units enter the class, never a term pattern.
    const literal = (c: number) => "\\u" + c.toString(16).padStart(4, "0");
    pair = new RegExp(`[${literal(code)}${literal(code === 0x20 ? 0x3000 : code + 0xfee0)}]`);
    widthAnchors.set(code, pair);
  }
  return input.search(pair);
}

function* stableMatches(input: string, terms: readonly Term[], widthForms: boolean) {
  let floor = input.length;
  const anchors = terms.length > 1 ? new Map<string, number>() : undefined;
  for (const { key } of terms) {
    let index = key.length - 1;
    while (index >= 0 && key.charCodeAt(index) >= 0x61 && key.charCodeAt(index) <= 0x7a) index--;
    if (index < 0) { floor = 0; break; }
    const anchor = key[index]!;
    let first = anchors?.get(anchor);
    if (first === undefined) {
      first = firstAnchor(input, anchor, widthForms);
      anchors?.set(anchor, first);
    }
    if (first >= 0) floor = Math.min(floor, Math.max(0, first - index));
    if (floor === 0) break;
  }
  if (floor === input.length) return;
  const suffix = floor === 0 ? input : input.slice(floor);
  const text = (widthForms ? suffix.normalize("NFKC") : suffix).toLowerCase();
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
  const widthForms = !simple && !needsComplexNormalization.test(input);
  if ((simple || widthForms) && (!terms.some(({ key }) => key.includes(" ")) ||
      !(simple ? input.includes("  ") : repeatedWidthSpace.test(input)))) {
    yield* stableMatches(input, terms, widthForms);
    return;
  }
  const normalized = simple ? input : input.normalize("NFKC");
  // No term begins or ends in whitespace. Leaving outer spaces intact cannot
  // affect the first match, and avoids shifting offsets solely for trimming.
  // For terms without spaces, collapsing nonempty runs of ASCII spaces also
  // cannot change which original substring is the first match.
  const cleaned = simple || widthForms ? normalized.replace(repeatedSpace, " ")
    : collapse(normalized);
  const text = cleaned.toLowerCase();
  const offsetsUnchanged = cleaned.length === normalized.length && text.length === cleaned.length;
  const direct = (normalized === input || widthForms) && offsetsUnchanged;
  const exactTailSpan = (start: number, end: number) => {
    if (!offsetsUnchanged || normalized.length - start > 512) return;
    // A one-for-one suffix with an ASCII starter needs no offset map.
    const ch = normalized.charCodeAt(start);
    if (ch < 0x20 || ch > 0x7e) return;
    const shift = input.length - normalized.length;
    if (start + shift < 0) return;
    const raw = input.slice(start + shift);
    const suffix = normalized.slice(start);
    if (raw !== suffix && (needsComplexNormalization.test(raw) || raw.normalize("NFKC") !== suffix)) return;
    return input.slice(start + shift, end + shift);
  };
  let tail: TailSpan | null | undefined;
  let span: Span | undefined;
  const matches = terms.length > 1 ? new Map<string, string | undefined>() : undefined;
  for (const { key, ...term } of terms) {
    if (matches?.has(key)) {
      const slice = matches.get(key);
      if (slice !== undefined) yield { ...term, span: slice };
      continue;
    }
    const start = text.indexOf(key);
    const end = start + key.length;
    let slice: string | undefined;
    if (start >= 0) {
      if (direct) slice = input.slice(start, end);
      else {
        if (normalized !== input) {
          slice = exactTailSpan(start, end);
          if (slice === undefined && !span && !widthForms && input.length > tailWindow && text.length - start <= tailWindow) {
            if (tail === undefined) tail = tailOffsets(input, normalized, text) ?? null;
            slice = tail?.(start, end);
          }
        }
        slice ??= (span ??= normalized === input || widthForms ? sparseOffsets(normalized, input)
          : compatibilityOffsets(input, normalized))(start, end);
      }
    }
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
