import { z } from "zod";
import { MANDATE_HEADER } from "./presentation.ts";

const printable = (max: number) => z.string().min(1).max(max).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);
const reference = (board: RegExp) => z.union([
  z.strictObject({ board: z.string().regex(board) }),
  z.strictObject({ file: printable(300), sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional() }),
  z.strictObject({ session: printable(128), leaf: printable(128).optional() }),
  z.strictObject({ url: printable(300).refine(value => {
    try { const url = new URL(value); return /^https?:$/.test(url.protocol) && !url.username && !url.password; }
    catch { return false; }
  }, "Expected an HTTP(S) URL without credentials") }),
]);
const legacyRef = reference(/^[A-Za-z0-9_-]+(?:@\d{1,15})?$/);
const ref = reference(/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?(?:@\d{1,15})?$/);
const positive = z.number().positive();
const limitShape = (sourceRef: typeof ref) => z.strictObject({
  time_ms: positive.int().optional(),
  budget: z.number().nonnegative().optional(),
  size: z.strictObject({ value: positive,
    unit: z.string().regex(/^(?:B|KB|KiB|MB|MiB|GB|GiB|bytes?|words?|chars?|characters?|lines?|sentences?|paragraphs?|pages?|tokens?|字|词|字符|字节|行|句|段|页)$/i),
    source: sourceRef.optional(),
  }).optional(),
});

export const goal = z.string().describe("State the desired outcome and any essential observable condition it must meet, not the method. Add a brief reason only if it helps.");
export const followupGoal = z.string().describe("State the desired outcome and any essential observable condition it must meet, not the method. Add a brief reason only if it helps. To follow up, you may accept, return the work with a reference to the reason, or change the goal.");
export const dispatchFields = {
  user_mandates: z.array(z.string().min(1).superRefine((value, context) => {
    if (value && !folded(value)) context.addIssue({ code: "too_small", origin: "string", minimum: 1, inclusive: true });
  })).min(1).max(6).optional()
    .describe("Copy only the human user's exact words specifying a method, wording, location, or command (1-6 non-empty items; no character length limit). Never add your own instructions."),
  refs: z.array(ref).max(12).optional().describe("Structured pointers to boards, files, sessions, or URLs. Reference the source; do not paste its contents."),
  limits: limitShape(ref).optional().describe("Time, budget and size limits. A size limit needs a source: a file or a non-master board that states it."),
};

// Preserve the old input validation and field order only for historical request digests.
export const retiredDispatchFields = {
  user_mandates: dispatchFields.user_mandates,
  refs: z.array(legacyRef).max(12).optional(),
  done_when: z.array(z.string().refine(value => Array.from(value).length <= 160)).max(6).optional(),
  limits: limitShape(legacyRef).optional(),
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
  if (input.user_mandates?.length) lines.push(MANDATE_HEADER, ...input.user_mandates.map(item => `- ${item}`));
  const values: string[] = [];
  const { time_ms, budget, size } = input.limits ?? {};
  if (time_ms !== undefined) values.push(`time: ${time_ms} ms`);
  if (budget !== undefined) values.push(`budget: ${budget}`);
  if (size) values.push(`size: ${size.value} ${size.unit}${size.source ? ` (${referenceLabel(size.source)})` : ""}`);
  if (values.length) lines.push(`Limits: ${project(values.join("; "))}`);
  return lines.join("\n");
}

export function dispatchEnvelopeSize(input: DispatchInput) {
  const fields: (string | number)[] = [input.prompt];
  const referenceValues = (ref: DispatchReference) => Object.values(ref);
  for (const ref of input.refs ?? []) fields.push(...referenceValues(ref));
  const { time_ms, budget, size } = input.limits ?? {};
  if (time_ms !== undefined) fields.push(time_ms);
  if (budget !== undefined) fields.push(budget);
  if (size) fields.push(size.value, size.unit, ...(size.source ? referenceValues(size.source) : []));
  return fields.reduce<number>((total, value) => total + [...String(value)].length, 0);
}
