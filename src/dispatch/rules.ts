export type ClerkClass = "D1" | "D2" | "D3" | "D4";
export type DispatchFinding = {
  class?: ClerkClass | "D5" | "D6";
  rule: "S1" | "S2" | "S3" | "S4" | `CLERK_${ClerkClass}`;
  span: string;
  reason?: string;
};

export const DISPATCH_RULESET_VERSION = "l0-dispatch-ruleset-2";
const ZERO_WIDTH = /[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/gu;
const normalized = new Map<string, { lines: string; flat: string; points: string[] }>();
let cacheSize = 0;
export function normalizeDispatchText(value: string) {
  const cached = normalized.get(value);
  if (cached) return cached;
  const lines = value.normalize("NFKC").replace(ZERO_WIDTH, "").split(/\r\n?|\n|\u2028|\u2029/u)
    .map(line => line.replace(/[^\S\n]+/gu, " ").trimEnd()).join("\n").trim();
  const flat = lines.replace(/\s+/gu, " ");
  const result = { lines, flat, points: Array.from(flat) };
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
    const lines = normalizeDispatchText(field).lines;
    const block = /\x60{3,}|(?:^|\n) *>[^\n]*\n *>/u.exec(lines);
    if (block) return [{ class: "D2", rule: "S3", span: block[0] }];
  }
  const fields = [text, ...doneWhen, ...mandates];
  if (fields.some(field => normalizeDispatchText(field).points.length >= COPY)) {
    const fragment = sharedFragment(fields, input.corpus());
    if (fragment) return [{ class: "D5", rule: "S2", span: fragment }];
  }
  return [];
}
