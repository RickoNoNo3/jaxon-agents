import { z } from "zod";
import { MANDATE_HEADER } from "./presentation.ts";

const printable = (max: number) => z.string().min(1).max(max).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);
export const dispatchReferenceSchema = (board: RegExp) => z.union([
  z.strictObject({ board: z.string().regex(board) }),
  z.strictObject({ file: printable(300), sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional() }),
  z.strictObject({ session: printable(128), leaf: printable(128).optional() }),
  z.strictObject({ url: printable(300).refine(value => {
    try { const url = new URL(value); return /^https?:$/.test(url.protocol) && !url.username && !url.password; }
    catch { return false; }
  }, "Expected an HTTP(S) URL without credentials") }),
]);
const ref = dispatchReferenceSchema(/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?(?:@\d{1,15})?$/);
const positive = z.number().positive();
export const dispatchLimitsSchema = (sourceRef: ReturnType<typeof dispatchReferenceSchema>) => z.strictObject({
  time_ms: positive.int().optional(),
  budget: z.number().nonnegative().optional(),
  size: z.strictObject({ value: positive,
    unit: z.string().regex(/^(?:B|KB|KiB|MB|MiB|GB|GiB|bytes?|words?|chars?|characters?|lines?|sentences?|paragraphs?|pages?|tokens?|字|词|字符|字节|行|句|段|页)$/i),
    source: sourceRef.optional(),
  }).optional(),
});

export const goal = z.string().describe("State the desired outcome and any essential observable condition it must meet, not the method. Add a brief reason only if it helps.");
export const followupGoal = z.string().describe("State the desired outcome and any essential observable condition it must meet, not the method. Add a brief reason only if it helps. To follow up, you may accept, return the work with a reference to the reason, or change the goal.");
const recordedQuestion = z.strictObject({ type: z.enum(["message", "system_event"]), id: printable(200) });
const originalText = z.string().min(1).refine(value => Boolean(folded(value)) && Buffer.from(value).toString() === value,
  "Expected nonempty losslessly encoded text");
/** A media object the human attached to one of their own messages; it is addressed by that message, not by a path. */
const humanMedia = z.strictObject({
  human_message_id: printable(200),
  attachment_id: z.string().regex(/^att_[\da-f-]{36}$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  media_type: printable(255),
  ordinal: z.number().int().nonnegative().max(15),
});
export type HumanMediaRef = z.infer<typeof humanMedia>;
const mandate = z.union([
  z.string().min(1).superRefine((value, context) => {
    if (value && !folded(value)) context.addIssue({ code: "too_small", origin: "string", minimum: 1, inclusive: true });
  }),
  z.strictObject({
    question: originalText,
    answer: originalText,
    source_ref: z.union([recordedQuestion, z.strictObject({ type: z.literal("caller_asserted") })]),
    human_media: z.array(humanMedia).min(1).max(16).optional(),
  }),
  z.strictObject({
    text: originalText,
    human_media: z.array(humanMedia).min(1).max(16),
  }),
]);
export type UserMandate = z.infer<typeof mandate>;

/**
 * A Q/A item is only usable when it names one recorded question. Schema failures here would
 * otherwise surface as anonymous field errors, so this check reports the one reason the master
 * can act on: the provenance of the question was not established.
 */
export function mandateSourceInvalid(raw: unknown) {
  if (!Array.isArray(raw)) return false;
  return raw.some(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const value = item as Record<string, unknown>;
    if ("text" in value) return false;
    if (!["question", "answer", "source_ref"].some(key => key in value)) return false;
    if (Object.keys(value).some(key => !["question", "answer", "source_ref", "human_media"].includes(key))) return true;
    if (!originalText.safeParse(value.question).success || !originalText.safeParse(value.answer).success) return true;
    const ref = value.source_ref;
    if (!ref || typeof ref !== "object" || Array.isArray(ref)) return true;
    const { type, id } = ref as Record<string, unknown>;
    if (type === "caller_asserted") return Object.keys(ref).some(key => key !== "type");
    if (type !== "message" && type !== "system_event") return true;
    return Object.keys(ref).some(key => !["type", "id"].includes(key)) || typeof id !== "string" || !id.trim();
  });
}
export type RecordedQuestion = z.infer<typeof recordedQuestion>;
export type QuestionAuthor = "master" | "member" | "system" | "human";
export const verifiedMandateQuestions = Symbol("verifiedMandateQuestions");
export const dispatchFields = {
  user_mandates: z.array(mandate).min(1).max(6).optional().describe(
    "Copy only the human user's exact instructions. A Q/A item pairs the original question with the exact human answer and a source_ref from session_read or caller_asserted. A text item carries human_media as listed on that human message in session_read history. Question context is checked as ordinary dispatch text. Never add your own instructions."),
  refs: z.array(ref).max(12).optional().describe("Structured pointers to boards, files, sessions, or URLs. Reference the source; do not paste its contents."),
  limits: dispatchLimitsSchema(ref).optional().describe("Time, budget and size limits. A size limit needs a source: a file or a non-master board that states it."),
};

export type DispatchReference = z.infer<typeof ref>;
export type DispatchInput = { prompt: string } & { [K in keyof typeof dispatchFields]?: z.infer<(typeof dispatchFields)[K]> };

export function referenceLabel(ref: DispatchReference) {
  if ("board" in ref) return `board: ${ref.board}`;
  if ("file" in ref) return `file: ${ref.file}${ref.sha256 ? ` (sha256: ${ref.sha256.toLowerCase()})` : ""}`;
  if ("session" in ref) return `session: ${ref.session}${ref.leaf ? ` (leaf: ${ref.leaf})` : ""}`;
  return `url: ${ref.url}`;
}

/** Canonical free text: the master controls meaning, not insignificant layout. */
export function folded(value: string) {
  return value.normalize("NFKC").replace(/[\p{Cf}\s]+/gu, " ").trim();
}

/** Human-authored wording that must reach the member verbatim. */
export function mandateOrigin(item: UserMandate): string {
  if (typeof item === "string") return item;
  return "text" in item ? item.text : item.answer;
}

/** The question of a Q/A mandate is ordinary context, not a human instruction. */
export function mandateQuestions(input: DispatchInput) {
  return (input.user_mandates ?? []).flatMap(item => typeof item === "string" || "text" in item ? [] : [item.question]);
}

export function mandateHumanMedia(input: DispatchInput): HumanMediaRef[] {
  return (input.user_mandates ?? []).flatMap(item => typeof item === "string" ? [] : item.human_media ?? []);
}

export function dispatchText(input: DispatchInput) {
  return [input.prompt, ...mandateQuestions(input).map(question => `Question context:\n${question}`)].join("\n");
}

export function renderDispatch(input: DispatchInput, project: (text: string) => string = text => text) {
  const lines = ["[dispatch from master]", `Goal: ${project(input.prompt)}`];
  for (const ref of input.refs ?? []) {
    const quote = JSON.stringify;
    const location = "board" in ref ? `board: ${quote(ref.board)}`
      : "file" in ref ? `file: ${quote(ref.file)}${ref.sha256 ? `, sha256: ${quote(ref.sha256)}` : ""}`
      : "session" in ref ? `session: ${quote(ref.session)}${ref.leaf ? `, leaf: ${quote(ref.leaf)}` : ""}`
      : `url: ${quote(ref.url)}`;
    lines.push(`- ${project(location)}`);
  }
  const mandates = input.user_mandates ?? [];
  if (mandates.length) lines.push(MANDATE_HEADER);
  for (const item of mandates) {
    // The human's own wording keeps its literal tags; it carries no control authority, and the
    // presentation projection never rewrites words the human is responsible for.
    if (typeof item === "string" || "text" in item) { lines.push(`- ${typeof item === "string" ? item : item.text}`); continue; }
    // Strict code-point blocks: a line break or a label inside the wording never closes the private section.
    lines.push(`Question context: ${[...item.question].length}`, project(item.question),
      `Human answer: ${[...item.answer].length}`, item.answer);
  }
  const values: string[] = [];
  const { time_ms, budget, size } = input.limits ?? {};
  if (time_ms !== undefined) values.push(`time: ${time_ms} ms`);
  if (budget !== undefined) values.push(`budget: ${budget}`);
  if (size) values.push(`size: ${size.value} ${size.unit}${size.source ? ` (${referenceLabel(size.source)})` : ""}`);
  if (values.length) lines.push(`Limits: ${project(values.join("; "))}`);
  return lines.join("\n");
}

export function dispatchEnvelopeSize(input: DispatchInput) {
  const fields: (string | number)[] = [dispatchText(input)];
  const referenceValues = (ref: DispatchReference) => Object.values(ref);
  for (const ref of input.refs ?? []) fields.push(...referenceValues(ref));
  const { time_ms, budget, size } = input.limits ?? {};
  if (time_ms !== undefined) fields.push(time_ms);
  if (budget !== undefined) fields.push(budget);
  if (size) fields.push(size.value, size.unit, ...(size.source ? referenceValues(size.source) : []));
  return fields.reduce<number>((total, value) => total + [...String(value)].length, 0);
}
