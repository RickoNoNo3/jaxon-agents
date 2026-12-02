import { z } from "zod";
import { MANDATE_HEADER } from "./presentation.ts";

const printable = (max: number) => z.string().min(1).max(max).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);
const ref = z.union([
  z.strictObject({ board: z.string().regex(/^[A-Za-z0-9_-]+(?:@\d{1,15})?$/) }),
  z.strictObject({ file: printable(300), sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional() }),
  z.strictObject({ session: printable(128), leaf: printable(128).optional() }),
  z.strictObject({ url: printable(300).refine(value => {
    try { const url = new URL(value); return /^https?:$/.test(url.protocol) && !url.username && !url.password; }
    catch { return false; }
  }, "Expected an HTTP(S) URL without credentials") }),
]);
const positive = z.number().positive();
const limits = z.strictObject({
  time_ms: positive.int().optional(),
  budget: z.number().nonnegative().optional(),
  size: z.strictObject({ value: positive,
    unit: z.string().regex(/^(?:B|KB|KiB|MB|MiB|GB|GiB|bytes?|words?|chars?|characters?|lines?|sentences?|paragraphs?|pages?|tokens?|字|词|字符|字节|行|句|段|页)$/i),
    source: ref.optional(),
  }).optional(),
});

export const goal = z.string().describe("State the goal: the outcome you want and why. The member decides how; put explicit human-user mandates in user_mandates, and everything else in refs, done_when and limits.");
export const dispatchFields = {
  user_mandates: z.array(z.string().min(1).superRefine((value, context) => {
    if (value && !folded(value)) context.addIssue({ code: "too_small", origin: "string", minimum: 1, inclusive: true });
  })).min(1).max(6).optional()
    .describe("Direct instructions, exact wording, locations, or commands explicitly mandated by the human user (1-6 non-empty items, no character length limit). Exempt from D1-D4 prescriptive checks and S1 length limits; NEVER put your own implementation ideas here."),
  refs: z.array(ref).max(12).optional().describe("Pointers the member should read: boards, files (with sha256), sessions. Reference, do not paste."),
  done_when: z.array(z.string().refine(value => Array.from(value).length <= 160, "Use at most 160 characters")).max(6)
    .optional().describe("Observable conditions that make the result acceptable. Describe the result, not the steps."),
  limits: limits.optional().describe("Time, budget and size limits. A size limit needs a source: a file or a non-master board that states it."),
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
  const lines = ["[dispatch from master]", `Goal: ${project(folded(input.prompt))}`];
  if (input.user_mandates?.length) lines.push(MANDATE_HEADER, ...input.user_mandates.map(item => `- ${item}`));
  if (input.refs?.length) lines.push("Read:", ...input.refs.map(item => `- ${project(referenceLabel(item))}`));
  if (input.done_when?.length) lines.push("Done when:", ...input.done_when.map(item => `- ${project(folded(item))}`));
  const values: string[] = [];
  const { time_ms, budget, size } = input.limits ?? {};
  if (time_ms !== undefined) values.push(`time: ${time_ms} ms`);
  if (budget !== undefined) values.push(`budget: ${budget}`);
  if (size) values.push(`size: ${size.value} ${size.unit}${size.source ? ` (${referenceLabel(size.source)})` : ""}`);
  if (values.length) lines.push(`Limits: ${project(values.join("; "))}`);
  return lines.join("\n");
}
