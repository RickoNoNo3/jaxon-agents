import type { CueLog } from "../stations/cues.ts";

export const CONTEXT_EXHAUSTED_LABEL = "Context exhausted (needs replacement)";

export function exhaustedCueTargets(cues: readonly CueLog[]) {
  const targets = new Set<string>();
  for (const cue of cues) {
    if (cue.delivery !== "undelivered" || cue.reason !== "context_exhausted") continue;
    if (cue.to.session_id) targets.add(cue.to.session_id);
    if ("exhausted_sessions" in cue)
      for (const { session_id } of cue.exhausted_sessions) if (session_id) targets.add(session_id);
  }
  return targets;
}
