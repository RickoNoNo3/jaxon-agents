import { z } from "zod";

export const promptReviewSettings = z.strictObject({ enabled: z.boolean(), source: z.enum(["mode_default", "explicit"]) });
export type PromptReviewSettings = z.infer<typeof promptReviewSettings>;
export function promptReviewPolicy(mode: unknown, value?: unknown): PromptReviewSettings {
  const parsed = promptReviewSettings.safeParse(value);
  return parsed.success && parsed.data.source === "explicit" ? parsed.data : { enabled: mode !== "advice", source: "mode_default" };
}
