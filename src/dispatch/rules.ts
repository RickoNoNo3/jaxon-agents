import { inspectDirectEdit } from "./edit-rules.ts";

export type ClerkClass = "D1" | "D2" | "D3" | "D4";
export type DispatchFinding = {
  class?: ClerkClass | "D5" | "D6";
  rule: "S1" | "S2" | "S3" | "S4" | "S5" | `CLERK_${ClerkClass}`;
  span: string;
  reason?: string;
};

export const DISPATCH_RULESET_VERSION = "l0-dispatch-ruleset-3";
const ZERO_WIDTH = /[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/gu;
interface Comparison { all: string[]; kept: string[]; at: number[] }
interface Normalized { lines: string; flat: string; points: string[]; comparison?: Comparison }
const DROPPED_FOR_COPY = /[\p{P}\p{S}\p{Z}\s]/u;
const normalized = new Map<string, Normalized>();
let cacheSize = 0;
export function normalizeDispatchText(value: string) {
  const cached = normalized.get(value);
  if (cached) return cached;
  const lines = value.normalize("NFKC").replace(ZERO_WIDTH, "").split(/\r\n?|\n|\u2028|\u2029/u)
    .map(line => line.replace(/[^\S\n]+/gu, " ").trimEnd()).join("\n").trim();
  const flat = lines.replace(/\s+/gu, " ");
  const result: Normalized = { lines, flat, points: Array.from(flat) };
  if (value.length <= 1_000_000) {
    normalized.set(value, result);
    cacheSize += value.length;
    while (cacheSize > 1_000_000 || normalized.size > 512) {
      const first = normalized.keys().next().value!;
      normalized.delete(first);
      cacheSize -= first.length;
    }
  }
  return result;
}

const size = (value: string) => Math.max(Array.from(value).length, normalizeDispatchText(value).points.length);
const COPY = 80;
const BASE = 16777619;
let leading = 1;
for (let i = 1; i < COPY; i++) leading = Math.imul(leading, BASE);

function* hashes(points: string[]) {
  if (points.length < COPY) return;
  const cp = (i: number) => points[i]!.codePointAt(0)!;
  let hash = 0;
  for (let i = 0; i < COPY; i++) hash = (Math.imul(hash, BASE) + cp(i)) | 0;
  yield hash;
  for (let i = COPY; i < points.length; i++) {
    hash = (Math.imul(hash - Math.imul(cp(i - COPY), leading), BASE) + cp(i)) | 0;
    yield hash;
  }
}

function sharedFragment(fields: string[], corpus: readonly string[]) {
  const needles = new Map<number, string[]>();
  for (const field of fields) {
    const points = normalizeDispatchText(field).points;
    let index = 0;
    for (const hash of hashes(points)) {
      const values = needles.get(hash) ?? [];
      values.push(points.slice(index, ++index + COPY - 1).join(""));
      needles.set(hash, values);
    }
  }
  if (!needles.size) return;
  for (const row of corpus) {
    const points = normalizeDispatchText(row).points;
    let index = 0;
    for (const hash of hashes(points)) {
      const values = needles.get(hash);
      if (values) {
        const text = points.slice(index, index + COPY).join("");
        if (values.includes(text)) return text;
      }
      index++;
    }
  }
}

const HASH_BASE = 131;
/** LG7: the shared fragment is measured in Unicode code points, not UTF-16 units. */
const COPY_MIN_CODE_POINTS = 80;
/**
 * Comparison points required inside the shared run. The authoritative LG7 threshold is the code-point
 * span on the source (corpus) side: a sub-80 coincidence never rejects, while a copy that only edited
 * punctuation or whitespace still does. This bound just keeps a short kept-run from counting.
 */
const COPY_MIN_MATCH_POINTS = 48;
/**
 * Hash window over the comparison form. It is deliberately shorter than 80 so a copied fragment
 * keeps matching when punctuation and whitespace differ; the `≥ 80 code points on both sides`
 * check below then keeps sub-80 coincidences out.
 */
const COPY_HASH_WINDOW = 48;

const POWERS = (() => {
  let power = 1;
  for (let i = 1; i < COPY_HASH_WINDOW; i++) power = Math.imul(power, HASH_BASE);
  return power;
})();

const pointValue = (points: string[], index: number) => points[index]!.codePointAt(0)!;

function hashWindow(points: string[], from: number) {
  let value = 0;
  for (let i = 0; i < COPY_HASH_WINDOW; i++) value = (Math.imul(value, HASH_BASE) + pointValue(points, from + i)) | 0;
  return value;
}

/**
 * A run shared by the dispatch and one corpus entry, ignoring punctuation, symbols and whitespace.
 * Both sides must contribute ≥ 80 code points of original text, so a short coincidence never rejects.
 * The small side is indexed and the corpus streamed, keeping the scan linear in corpus size.
 */
function copiedFragment(dispatch: Comparison, corpus: Comparison): string | undefined {
  const width = COPY_HASH_WINDOW;
  const need = dispatch.kept, have = corpus.kept;
  if (need.length < width || have.length < width) return undefined;
  const index = new Map<number, number>();
  let rolling = hashWindow(need, 0);
  index.set(rolling, 0);
  for (let i = 1; i + width <= need.length; i++) {
    rolling = (Math.imul(rolling - Math.imul(pointValue(need, i - 1), POWERS), HASH_BASE) + pointValue(need, i + width - 1)) | 0;
    if (!index.has(rolling)) index.set(rolling, i);
  }
  let current = hashWindow(have, 0);
  for (let i = 0; ; i++) {
    const start = index.get(current);
    if (start !== undefined) {
      let equal = true;
      for (let k = 0; k < width; k++) if (need[start + k] !== have[i + k]) { equal = false; break; }
      if (equal) {
        let from = start, at = i, end = start + width, cursor = i + width;
        while (from > 0 && at > 0 && need[from - 1] === have[at - 1]) { from--; at--; }
        while (end < need.length && cursor < have.length && need[end] === have[cursor]) { end++; cursor++; }
        // Both original strings must span at least 80 code points. Punctuation and
        // whitespace inside the match count, but trailing slack outside it never does.
        const dispatchFrom = dispatch.at[from]!;
        const dispatchTo = dispatch.at[end - 1]! + 1;
        const corpusFrom = corpus.at[at]!;
        const corpusTo = corpus.at[cursor - 1]! + 1;
        if (end - from >= COPY_MIN_MATCH_POINTS && dispatchTo - dispatchFrom >= COPY_MIN_CODE_POINTS &&
            corpusTo - corpusFrom >= COPY_MIN_CODE_POINTS)
          return dispatch.all.slice(dispatchFrom, Math.min(dispatchTo, dispatchFrom + 120)).join("");
      }
    }
    if (i + width >= have.length) return undefined;
    current = (Math.imul(current - Math.imul(pointValue(have, i), POWERS), HASH_BASE) + pointValue(have, i + width)) | 0;
  }
}

function comparisonFor(text: string): Comparison {
  const record = normalizeDispatchText(text);
  if (record.comparison) return record.comparison;
  const all = record.points;
  const kept: string[] = [];
  const at: number[] = [];
  for (let i = 0; i < all.length; i++) {
    const ch = all[i]!.toLowerCase();
    if (DROPPED_FOR_COPY.test(ch)) continue;
    kept.push(ch);
    at.push(i);
  }
  const comparison: Comparison = { all, kept, at };
  record.comparison = comparison;
  return comparison;
}

export function inspectStructure(input: { text: string; doneWhen: string[]; mandates: string[]; rendered: string;
  priorTexts: string[]; corpus: () => readonly string[] }): DispatchFinding[] {
  const { text, doneWhen, mandates, rendered, priorTexts } = input;
  const lengths: Array<[string, number, number]> = [["text", size(text), 500], ["envelope", size(rendered), 2000],
    ["active_turn_prior_texts", size(text) + priorTexts.reduce((sum, row) => sum + size(row), 0), 1500],
    ["done_when", doneWhen.length, 6], ["user_mandates", mandates.length, 6],
    ["user_mandates", mandates.reduce((sum, row) => sum + size(row), 0), 800],
    ...doneWhen.map((row): [string, number, number] => ["done_when", size(row), 160]),
    ...mandates.map((row): [string, number, number] => ["user_mandates", size(row), 240])];
  const excess = lengths.filter(([, n, max]) => n > max).map(([key, n, max]): DispatchFinding => ({ class: "D6", rule: "S1", span: `${key} ${n}/${max}` }));
  if (excess.length) return excess;
  for (const field of [text, ...doneWhen]) {
    const { lines, flat } = normalizeDispatchText(field);
    const block = /\x60{3,}|(?:^|\n) *>[^\n]*\n *>/u.exec(lines);
    if (block) return [{ class: "D2", rule: "S3", span: block[0] }];
    const edit = inspectDirectEdit(lines, flat);
    if (edit) return [edit];
  }
  const current = normalizeDispatchText(text).flat;
  const prior = priorTexts.map(row => normalizeDispatchText(row).flat);
  const fields = [text, ...doneWhen, ...mandates, ...(prior.length ? [prior.join("") + current, [...prior, current].join(" ")] : [])];
  const eligible = fields.filter(field => normalizeDispatchText(field).points.length >= COPY_MIN_CODE_POINTS);
  if (eligible.length) {
    const corpus = input.corpus();
    const exact = sharedFragment(eligible, corpus);
    if (exact) return [{ class: "D5", rule: "S2", span: exact }];
    const dispatches = eligible.map(comparisonFor).filter(row => row.kept.length >= COPY_HASH_WINDOW);
    if (dispatches.length) for (const row of corpus) {
      const candidate = comparisonFor(row);
      for (const dispatch of dispatches) {
        const fragment = copiedFragment(dispatch, candidate);
        if (fragment) return [{ class: "D5", rule: "S2", span: fragment }];
      }
    }
  }
  return [];
}
