import type { CueLog } from "../stations/cues.ts";

export const CONTEXT_EXHAUSTED_LABEL = "Context exhausted (needs replacement)";

export function exhaustedCueTargets(cues: readonly CueLog[]) {
  const targets = new Set<string>();
  for (const cue of cues) {
    if (cue.delivery === "undelivered" && cue.reason === "context_exhausted" && cue.to.session_id)
      targets.add(cue.to.session_id);
  }
  return targets;
}
