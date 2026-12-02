export const MANDATE_HEADER = "User mandates (explicitly specified by the human user):";
const GOAL_PREFIX = /^\[dispatch from master\]\nGoal: ([^\n]*)(?:\n|$)/;

export function dispatchGoal(text: string): string | undefined {
  return GOAL_PREFIX.exec(text)?.[1];
}

function privateSectionStart(text: string): number {
  const goal = GOAL_PREFIX.exec(text)?.[0];
  return goal && text.startsWith(MANDATE_HEADER + "\n", goal.length) ? goal.length - 1 : -1;
}

export function dispatchHasPrivateSection(text: unknown): boolean {
  return typeof text === "string" && privateSectionStart(text) !== -1;
}

export function publicDispatchText(text: string): string {
  // Mandates can contain line breaks and look like other envelope sections.
  const start = privateSectionStart(text);
  return start === -1 ? text : text.slice(0, start);
}
