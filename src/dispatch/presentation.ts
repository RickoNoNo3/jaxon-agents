export const MANDATE_HEADER = "User mandates (explicitly specified by the human user):";
/**
 * Earlier envelopes split the question/answer block under its own header. Treating that
 * header as a private-section sentinel as well keeps the human's wording out of every
 * reader that renders stored history.
 */
const LEGACY_MANDATE_QA_HEADER = "Q/A dispatch context:";
const GOAL_PREFIX = /^\[dispatch from master\]\nGoal: ([^\n]*)(?:\n|$)/;

export function dispatchGoal(text: string): string | undefined {
  return GOAL_PREFIX.exec(text)?.[1];
}

export type DispatchMeta = { format: "goal_refs_v2"; goal: string };

export function topicDispatchText(text: string, meta?: unknown): string {
  if (meta !== undefined) {
    const value = meta as Partial<DispatchMeta> | null;
    return value?.format === "goal_refs_v2" && typeof value.goal === "string" ? value.goal : "";
  }
  if (!text.startsWith("[dispatch from master]\n")) return text;
  const rest = text.slice(GOAL_PREFIX.exec(text)?.[0].length ?? 0);
  return /^- (?:board|file|session|url): "/m.test(rest) && !rest.startsWith("Read:\n") ? "" : dispatchGoal(text) ?? "";
}

function privateSectionStart(text: string): number {
  const goal = GOAL_PREFIX.exec(text)?.[0];
  if (!goal) return -1;
  const positions = [MANDATE_HEADER, LEGACY_MANDATE_QA_HEADER].map(header => text.indexOf(`\n${header}\n`, goal.length - 1))
    .filter(index => index !== -1);
  return positions.length ? Math.min(...positions) : -1;
}

export function dispatchHasPrivateSection(text: unknown): boolean {
  return typeof text === "string" && privateSectionStart(text) !== -1;
}

export function publicDispatchText(text: string): string {
  // Mandates can contain line breaks and look like other envelope sections.
  const start = privateSectionStart(text);
  return start === -1 ? text : text.slice(0, start);
}
