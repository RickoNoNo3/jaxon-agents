/**
 * L0-A deterministic dispatch gate (PLAN §25.3.3, rules R1–R7).
 *
 * Pure function, no model, no network, no file system: the caller passes the dispatch
 * prose, the acceptance items, the rendered envelope and two read-only corpora (the
 * target's own earlier dispatches, and other roles' boards/outputs). Everything here is
 * mechanical so the same dispatch text is judged identically for any MCP client.
 *
 * R8 (source independence, ref existence, sha256) needs the board/session/file stores and
 * stays with the caller.
 */

export type DispatchFindingClass = "D1" | "D2" | "D3" | "D4" | "D5" | "D6";
export type DispatchRuleId = "R1" | "R2" | "R3" | "R4" | "R5" | "R6" | "R7" | "R8";

const STRUCTURAL = Symbol("dispatch.structural");

export interface DispatchFinding {
  [STRUCTURAL]?: true;
  class?: DispatchFindingClass;
  rule: DispatchRuleId;
  span: string;
  reason?: string;
}

export function blocksDispatch(finding: DispatchFinding): boolean {
  return finding[STRUCTURAL] === true ||
    finding.rule === "R5" || finding.rule === "R6" || finding.rule === "R8" ||
    (finding.rule === "R7" && (finding.class === "D5" || finding.class === "D6"));
}

export interface DispatchInspectionInput {
  /** The goal line of the dispatch (§25.3.2 `text`). */
  text: string;
  /** Observational acceptance items (`done_when`), each ≤ 160 chars by schema. */
  doneWhen: readonly string[];
  /** The envelope exactly as the daemon would render it, labels included. */
  rendered: string;
  /** Earlier dispatch goals sent to the same target inside the accumulation window (10 min). */
  priorTexts: readonly string[];
  /** Other roles' board versions and recent assistant output, already flattened by the caller. */
  otherRoleTexts: readonly string[];
}

export const DISPATCH_RULESET_VERSION = "l0-dispatch-ruleset-1";

const MAX_GOAL_CHARS = 500;
const MAX_ENVELOPE_CHARS = 2000;
const MAX_ACCUMULATED_CHARS = 1500;
const MAX_FINDINGS = 16;
const MAX_SPAN_CHARS = 120;
const CACHE_MAX_ENTRIES = 256;
const CACHE_MAX_CHARS = 1_000_000;

const ZERO_WIDTH = /[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/gu;
const FLAT_WHITESPACE = /[^\S\n]+/gu;

/** R5 compares this form on both sides, so punctuation and whitespace edits cannot smuggle text through. */
const DROPPED_FOR_COPY = /[\p{P}\p{S}\p{Z}\s]/u;

interface Comparison { flat: string; all: string[]; kept: string[]; at: number[] }
interface Normalized { lines: string; flat: string; comparison?: Comparison }

const normalizeCache = new Map<string, Normalized>();
let cachedChars = 0;

function remember(source: string, value: Normalized) {
  if (source.length > CACHE_MAX_CHARS) return;
  normalizeCache.set(source, value);
  cachedChars += source.length;
  while (normalizeCache.size > CACHE_MAX_ENTRIES || cachedChars > CACHE_MAX_CHARS) {
    const oldest = normalizeCache.keys().next();
    if (oldest.done || oldest.value === source) break;
    cachedChars -= oldest.value.length;
    normalizeCache.delete(oldest.value);
  }
}

/** NFKC, zero-width removal and whitespace folding, keeping the line breaks structure rules need. */
export function normalizeDispatchText(value: string): { lines: string; flat: string } {
  const { lines, flat } = cachedNormalize(value);
  return { lines, flat };
}

function cachedNormalize(value: unknown): Normalized {
  const source = typeof value === "string" ? value : String(value ?? "");
  const cached = normalizeCache.get(source);
  if (cached) return cached;
  const lines = source.normalize("NFKC").replace(ZERO_WIDTH, "").replace(/\r\n?/gu, "\n")
    .split("\n").map((line) => line.replace(FLAT_WHITESPACE, " ").trimEnd()).join("\n").replace(/\n{3,}/gu, "\n\n").trim();
  const flat = lines.replace(/\s+/gu, " ").trim();
  const result: Normalized = { lines, flat };
  remember(source, result);
  return result;
}

/**
 * Comparison form for R5: NFKC + zero-width removal, then punctuation, symbols and whitespace are
 * dropped and letters lower-cased. `at[i]` maps a kept code point back to its index in `all`, so a
 * match is reported from the original fragment rather than from the stripped form.
 */
function comparisonFor(text: string): Comparison {
  const record = cachedNormalize(text);
  if (record.comparison) return record.comparison;
  const all = [...record.flat];
  const kept: string[] = [];
  const at: number[] = [];
  for (let i = 0; i < all.length; i++) {
    const ch = all[i]!.toLowerCase();
    if (DROPPED_FOR_COPY.test(ch)) continue;
    kept.push(ch);
    at.push(i);
  }
  const comparison: Comparison = { flat: record.flat, all, kept, at };
  record.comparison = comparison;
  return comparison;
}

const codePointLength = (value: string) => [...value].length;

function span(value: string) {
  const text = value.replace(/\s+/gu, " ").trim();
  return text.length > MAX_SPAN_CHARS ? text.slice(0, MAX_SPAN_CHARS - 1) + "…" : text;
}

function truncateForReason(value: string) {
  const text = value.replace(/\s+/gu, " ").trim();
  return text.length > 60 ? text.slice(0, 59) + "…" : text;
}

// ---------------------------------------------------------------- R1: position

const EDIT_VERB = /(改成|改写成|改写|修改|重写|替换|插入|删除|删掉|去掉|移除|加入|加上|添加|补充|调整|移动|搬|提到|(?<!参)加|(?<!改)改(?![善进良变])|\bchange[ds]?\b|\bedit(?:ed|s)?\b|\brewrite\b|\brewrote\b|\breplace[ds]?\b|\binsert(?:ed|s)?\b|\bdelete[ds]?\b|\bremove[ds]?\b|\b(?:drop(?:ped|s)?|strip(?:ped|s)?|trim(?:med|s)?|append(?:ed|s)?|prepend(?:ed|s)?|patch(?:ed|es)?|split)\b|\badd(?:ed|s)?\b|\bupdate[ds]?\b|\bmove[ds]?\b|\brename[ds]?\b)/i;
const SUBFILE_LOCATION = /(第\s*[0-9一二三四五六七八九十百]+\s*(?:小节|章节|节|章|段落|段|行|条|句|部分|层|块)|§\s*[0-9][0-9.]*|\bline\s+[0-9]+\b|行号|函数名|方法名|字段名|变量名|类名|[A-Za-z_$][\w.$]*\s*(?:函数|方法|字段)|(?<!大)函数|方法|字段|(?:错误处理|安装|配置|认证|验证|解析|说明|文档)部分|小节|章节|段落|标题(?:栏)?|(?:这|那|该|本|此|前|后|上|下|整)(?:一)?段(?!落)|(?:这|那|该|本|此)(?:一)?部分|正文第|\bsection\b|\bparagraph\b|\bheading\b|\b(?:function|method|field)\s+name\b|\b[\w.$]+\s+(?:function|method|field)\b|\b(?:function|method|field)\s+[\w.$]+|\b(?:function|method|field)\b|\bline\s+number\b|\bthe\s+install\s+section\b)/i;
const CLAUSE_SEPARATOR = /[，,；;。！？!?、\n]/u;

function positionFindings(flat: string): DispatchFinding[] {
  const findings: DispatchFinding[] = [];
  // A leading location followed by a comma is still attached to the same edit.
  const prose = flat.replace(/(\b(?:at|on|in)\s+(?:line\s+\d+|(?:the|this|that)\s+(?:[\w.$+-]+\s+)?(?:section|paragraph|heading|function|method)|(?:section|paragraph|heading|function|method)\s+[\w.$+-]+)|(?:第\s*[\d一二三四五六七八九十百]+\s*(?:小节|章节|段落|部分|节|章|行|段))|(?:(?:这|那|该|本|此)(?:一|个)?(?:小节|章节|段落|部分|函数|方法)))\s*[,，]\s*/gi, "$1 ");
  for (const clause of prose.split(CLAUSE_SEPARATOR)) {
    if (!EDIT_VERB.test(clause) || !SUBFILE_LOCATION.test(clause)) continue;
    findings.push({ class: "D1", rule: "R1", span: span(clause), reason: "edit verb next to a sub-file location" });
    if (findings.length >= 4) break;
  }
  return findings;
}

// ---------------------------------------------------------------- R2: wording

const STYLE_WORD = /(首句|第一句|结尾一句|开头一句|标题叫|小标题叫|措辞|语气|(?<!(?:以|由|从)[^，,；;。！？!?\n]{0,24})(?:开头|结尾)(?!(?:到|至)结尾)|起首|\bfirst sentence\b|\bopening line\b|\bclosing line\b|\btitle it\b|\bword it\b|\bphrase it\b|\bwording\b)/i;
const FENCED_BLOCK = /(^|\n)\s*(?:```|~~~)/u;
const BLOCKQUOTE_LINE = /(^|\n)\s*>\s?\S/u;
/** Quote first, framing verb after it: `"…" 写成` / `"…" as`. */
const VERB_AFTER_QUOTE = /^[\s，,：:；;、—\-]*(?:写成|改写成|改成|说成|称为|称作|写作|表述为|表达为|输出为|as\b|say\b|phrases?\b|word\s+it\s+as\b)/i;
/** Framing verb first, quote after it: `写成 “…”` / `word it as "…"`. */
const VERB_BEFORE_QUOTE = /(写成|改写成|用|改成|说成|称为|称作|写作|表述为|表达为|输出为|as|say|phrase|word it as)[\s，,：:；;、—\-]*$/i;
const QUOTE_PAIRS: readonly (readonly [string, string])[] = [["“", "”"], ["「", "」"], ["『", "』"], ["‘", "’"], ["\"", "\""], ["'", "'"]];

function verbatimQuote(flat: string): string | undefined {
  for (const [open, close] of QUOTE_PAIRS) {
    let from = flat.indexOf(open);
    while (from >= 0) {
      const to = flat.indexOf(close, from + open.length);
      if (to < 0) break;
      const body = flat.slice(from + open.length, to);
      const after = flat.slice(to + close.length);
      const before = flat.slice(Math.max(0, from - 24), from);
      if (codePointLength(body) >= 12 && (VERB_BEFORE_QUOTE.test(before) || VERB_AFTER_QUOTE.test(after))) return body;
      from = flat.indexOf(open, to + close.length);
    }
  }
  return undefined;
}

function wordingFindings(lines: string, flat: string): DispatchFinding[] {
  const findings: DispatchFinding[] = [];
  const quote = verbatimQuote(flat);
  if (quote) findings.push({ class: "D2", rule: "R2", span: span(quote), reason: "quoted wording to be written verbatim" });
  if (FENCED_BLOCK.test(lines)) findings.push({ [STRUCTURAL]: true, class: "D2", rule: "R2", span: "```", reason: "fenced block supplies finished text" });
  if (BLOCKQUOTE_LINE.test(lines)) findings.push({ class: "D2", rule: "R2", span: ">", reason: "blockquote supplies finished text" });
  const style = STYLE_WORD.exec(flat);
  if (style) findings.push({ class: "D2", rule: "R2", span: span(style[0]), reason: "specifies phrasing or where the text goes" });
  return findings;
}

// ---------------------------------------------------------------- R3: structure

const LIST_LINE = /^\s*(?:[-*+•·]|(?:\d+|[一二三四五六七八九十]+)[.)、](?!\d)\s*(?=\S))/u;
/** Only counts enumerations, not decimals or version numbers ("1.2", "22.19"). */
const INLINE_ENUM = /(?:^|[\s，,；;、：:])[0-9]+[.)、](?!\d)\s*(?=\S)/gu;
const SEGMENT_COUNT = /(分\s*[0-9一二三四五六七八九十百两]+\s*(?:个\s*)?(?:段|步骤?|部分|块|章)|拆成\s*[0-9一二三四五六七八九十百两]+\s*(?:个\s*)?(?:步骤?|段|部分|块)|共\s*[0-9一二三四五六七八九十百两]+\s*个?\s*部分|\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:paragraphs?|sections?|steps?|parts?|bullets?)\b|\bin\s+\d+\s+(?:paragraphs?|sections?|steps?)\b)/i;
const ORDER_CHAIN = /(先[\s\S]{0,200}?再[\s\S]{0,200}?最后|第一步[\s\S]{0,200}?第二步|\bfirst\b[\s\S]{0,200}?\bthen\b[\s\S]{0,200}?\bfinally\b|\bstep\s*1\b[\s\S]{0,200}?\bstep\s*2\b)/i;
const STEP_LIST_INTRO = /(步骤\s*[:：]|清单(?:形式)?[^:\n]{0,12}\s*[:：]|checklist\s*:|\bsteps\s*:|\bprocedure\s*:)/i;

function structureFindings(lines: string, flat: string): DispatchFinding[] {
  const findings: DispatchFinding[] = [];
  const listLines = lines.split("\n").filter((line) => LIST_LINE.test(line));
  let inline = 0;
  for (const _ of flat.matchAll(INLINE_ENUM)) inline++;
  if (listLines.length >= 3) findings.push({ class: "D3", rule: "R3", span: span(listLines.slice(0, 3).join(" / ")), reason: `${listLines.length} list items` });
  else if (inline >= 3) findings.push({ class: "D3", rule: "R3", span: span(flat.slice(0, MAX_SPAN_CHARS)), reason: `${inline} inline enumerations` });
  const count = SEGMENT_COUNT.exec(flat);
  if (count) findings.push({ class: "D3", rule: "R3", span: span(count[0]), reason: "prescribes how many parts the work has" });
  const chain = ORDER_CHAIN.exec(flat);
  if (chain) findings.push({ class: "D3", rule: "R3", span: span(chain[0]), reason: "prescribes an ordered procedure" });
  const intro = STEP_LIST_INTRO.exec(flat);
  if (intro && (listLines.length >= 2 || inline >= 2)) findings.push({ class: "D3", rule: "R3", span: span(intro[0]), reason: "checklist of steps" });
  return findings;
}

// ---------------------------------------------------------------- R4: size

/**
 * Numbers may be ASCII or Chinese ("三句话", "200 字以内"), and a counter may sit between the
 * number and the unit ("12 个字符"). ASCII lookbehinds keep versions and dates out; Chinese
 * numerals are skipped after a demonstrative or ordinal ("这一段", "第 3 段") and only take
 * unambiguous units, because "一段代码" is ordinary prose rather than a size.
 */
const SIZE_UNIT = /(?<!第\s*)(?<![\w.\-/])(?:[0-9]+(?:[.,][0-9]+)?|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|hundred)\b)\s*(?:个|条|份)?\s*(?:字符|字|词|行|句|段|页|千字|字节|words?|chars?|characters?|lines?|sentences?|paragraphs?|pages?|tokens?|bytes?|kib|mib|gib|kb|mb|gb)(?!\w|\.[\w])|(?<![\w.\-/这那另每同前后上下哪某第])(?:[一二三四五六七八九十百千万两几]+\s*(?:个|条|份)?\s*(?:字符|字|词|行|句|页|千字|字节)|[二三四五六七八九十百千万两]+\s*(?:个)?\s*段)(?!\w|\.[\w])/iu;

function sizeFindings(flat: string): DispatchFinding[] {
  const match = SIZE_UNIT.exec(flat);
  return match ? [{ class: "D4", rule: "R4", span: span(match[0]), reason: "prescribes a size; cite an independent source via limits.size" }] : [];
}

// ---------------------------------------------------------------- R5: transcription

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
          return dispatch.all.slice(dispatchFrom, Math.min(dispatchTo, dispatchFrom + MAX_SPAN_CHARS)).join("");
      }
    }
    if (i + width >= have.length) return undefined;
    current = (Math.imul(current - Math.imul(pointValue(have, i), POWERS), HASH_BASE) + pointValue(have, i + width)) | 0;
  }
}

function transcriptionFindings(dispatchText: string, corpus: readonly string[]): DispatchFinding[] {
  if (dispatchText.length < COPY_HASH_WINDOW) return [];
  const dispatch = comparisonFor(dispatchText);
  if (dispatch.kept.length < COPY_HASH_WINDOW) return [];
  // Every corpus entry is scanned (LG7): a byte budget here would silently miss a paste in the
  // part it skipped. The caller bounds the corpus by design (24h boards + the last 20 outputs).
  for (const entry of corpus) {
    if (typeof entry !== "string" || !entry) continue;
    const candidate = comparisonFor(entry);
    if (candidate.kept.length < COPY_HASH_WINDOW) continue;
    const overlap = copiedFragment(dispatch, candidate);
    if (overlap) return [{ class: "D5", rule: "R5", span: span(overlap), reason: "copies another role's board or output" }];
  }
  return [];
}

// ---------------------------------------------------------------- R6: length

function lengthFindings(text: string, rendered: string): DispatchFinding[] {
  const findings: DispatchFinding[] = [];
  const goal = Math.max(codePointLength(text), codePointLength(normalizeDispatchText(text).flat));
  if (goal > MAX_GOAL_CHARS) findings.push({ class: "D6", rule: "R6", span: `text ${goal}/${MAX_GOAL_CHARS}`, reason: "goal exceeds the per-dispatch limit" });
  const envelope = Math.max(codePointLength(rendered), codePointLength(normalizeDispatchText(rendered).lines));
  if (envelope > MAX_ENVELOPE_CHARS) findings.push({ class: "D6", rule: "R6", span: `envelope ${envelope}/${MAX_ENVELOPE_CHARS}`, reason: "envelope exceeds the per-dispatch limit" });
  return findings;
}

// ---------------------------------------------------------------- assembly

function inspectOne(lines: string, flat: string, corpus: readonly string[]): DispatchFinding[] {
  return [...positionFindings(flat), ...wordingFindings(lines, flat), ...structureFindings(lines, flat), ...sizeFindings(flat), ...transcriptionFindings(flat, corpus)];
}

/**
 * R7: a dispatch split into fragments still prescribes once the fragments are read together.
 * `priorTexts` must be the caller's complete accumulation window (every dispatch to this session
 * inside 10 minutes, oldest first); this module never trims it, because a sampled window is what
 * LG8 forbids — the window boundary is the only cut.
 */
function accumulatedFindings(text: string, priorTexts: readonly string[], corpus: readonly string[]): DispatchFinding[] {
  if (!priorTexts.length) return [];
  const normalized = priorTexts.map(entry => cachedNormalize(entry));
  const prior = normalized.filter(entry => entry.flat);
  const findings: DispatchFinding[] = [];
  const current = cachedNormalize(text);
  const total = priorTexts.reduce((sum, entry, i) => sum + Math.max(codePointLength(entry), codePointLength(normalized[i]!.flat)), 0) +
    Math.max(codePointLength(text), codePointLength(current.flat));
  if (total > MAX_ACCUMULATED_CHARS) {
    findings.push({ class: "D6", rule: "R7", span: `${total}/${MAX_ACCUMULATED_CHARS} chars in the window`, reason: "the same target accumulates too much dispatch text" });
  }
  if (!prior.length) return findings;
  const copy = transcriptionFindings(prior.map((entry) => entry.flat).join("") + current.flat, corpus)[0];
  const addCopy = () => {
    if (copy) findings.push({ class: "D5", rule: "R7", span: span(copy.span), reason: "fragments reassemble another role's text" });
  };
  if (inspectOne(current.lines, current.flat, []).length) {
    addCopy();
    return findings;
  }

  // Phrase rules read the fragments as one clause stream; structure rules need the line breaks. The
  // separator-free reading is what a fragmented prescription looks like once it is read together
  // (one message carries the verb, another the sub-file location).
  const readings: { lines: string; flat: string }[] = [
    cachedNormalize(prior.map((entry) => entry.flat).join("") + current.flat),
    cachedNormalize(prior.map((entry) => entry.flat).join("，") + "，" + current.flat),
    cachedNormalize(prior.map((entry) => entry.lines).join("\n") + "\n" + current.lines),
  ];
  for (const reading of readings) {
    const first = inspectOne(reading.lines, reading.flat, []).find((finding) => finding.class !== undefined);
    if (!first) continue;
    findings.push({ class: first.class, rule: "R7", span: span(first.span),
      reason: `fragments read together hit ${first.rule} (${truncateForReason(first.span)})` });
    break;
  }
  // R1 also survives lost clause structure: one message carries the verb, another the sub-file
  // location, and no single message looks prescriptive on its own (LG8).
  if (!findings.some((finding) => finding.rule === "R7")) {
    const fragments = [...prior.map((entry) => entry.flat), current.flat].filter(Boolean);
    const verb = fragments.find((fragment) => EDIT_VERB.test(fragment));
    const place = fragments.find((fragment) => SUBFILE_LOCATION.test(fragment));
    const oneFragmentHasBoth = fragments.some((fragment) => EDIT_VERB.test(fragment) && SUBFILE_LOCATION.test(fragment));
    if (verb && place && !oneFragmentHasBoth) {
      findings.push({ class: "D1", rule: "R7", span: span(`${verb} … ${place}`),
        reason: "the edit verb and the sub-file location were split across dispatches" });
    }
  }
  addCopy();
  return findings;
}

export function inspectDispatch(input: DispatchInspectionInput, prioritizeBlocking = false): DispatchFinding[] {
  const text = typeof input?.text === "string" ? input.text : "";
  const doneWhen = Array.isArray(input?.doneWhen) ? input.doneWhen : [];
  const rendered = typeof input?.rendered === "string" ? input.rendered : "";
  const priorTexts = Array.isArray(input?.priorTexts) ? input.priorTexts : [];
  const otherRoleTexts = Array.isArray(input?.otherRoleTexts) ? input.otherRoleTexts : [];

  const goal = normalizeDispatchText(text);
  const findings = inspectOne(goal.lines, goal.flat, otherRoleTexts);
  for (const item of doneWhen) {
    const value = normalizeDispatchText(typeof item === "string" ? item : "");
    if (!value.flat) continue;
    for (const finding of inspectOne(value.lines, value.flat, otherRoleTexts)) findings.push({ ...finding, reason: `done_when: ${finding.reason ?? ""}`.trim() });
  }
  findings.push(...lengthFindings(text, rendered), ...accumulatedFindings(text, priorTexts, otherRoleTexts));

  if (prioritizeBlocking) findings.sort((a, b) => Number(blocksDispatch(b)) - Number(blocksDispatch(a)));
  const unique: DispatchFinding[] = [];
  const seen = new Set<string>();
  for (const finding of findings) {
    const key = `${finding.rule}\u0000${finding.span}\u0000${blocksDispatch(finding)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(finding);
    if (unique.length >= MAX_FINDINGS) break;
  }
  return unique;
}
