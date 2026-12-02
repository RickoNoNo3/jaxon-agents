import { fail } from "../ops/errors.ts";

const ignored = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu;
const whitespace = /\s+/gu;
const singleSpace = /\s/u;
const ascii = /^[\x00-\x7f]*$/;
const plainAscii = /^[\x21-\x7e]*(?: [\x21-\x7e]+)*$/;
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

function offsets(input: string): (start: number, end: number) => string {
  if (plainAscii.test(input)) return (start, end) => input.slice(start, end);
  const begins: number[] = [];
  const ends: number[] = [];
  const append = (part: string, begin: number, end: number) => {
    for (const point of part.replace(ignored, "")) {
      if (singleSpace.test(point)) {
        if (!begins.length) continue;
        if (space) { ends[ends.length - 1] = end; continue; }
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
  const normalized = input.normalize("NFKC");
  if (normalized === input || ascii.test(input)) {
    for (const point of input) { append(point, index, index + point.length); index += point.length; }
  } else {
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

export function* matchBlockedTerms(input: string, terms: readonly Term[]) {
  if (!input || !terms.length) return;
  const text = blockedTermKey(input);
  let span: ReturnType<typeof offsets> | undefined;
  for (const { key, ...term } of terms) {
    const start = text.indexOf(key);
    if (start < 0) continue;
    span ??= offsets(input);
    yield { ...term, span: span(start, start + key.length) };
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
