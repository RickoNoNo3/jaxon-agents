import { blockedAssistantText, uniqueBlockedWarnings, warnBlockedOutput, type BlockedTermWarning, type blockedTermPolicy, type OutputAuthor } from "./blocked-terms.ts";

type Policy = ReturnType<typeof blockedTermPolicy>;
type Entry = { id: string; customType?: string; data?: { turn_id?: string }; message?: { role: string; content: unknown } };
type Author = Omit<OutputAuthor, "turn_id">;
const intentTurn = (entry: Entry) => entry.customType === "mcp_turn_intent" ? entry.data?.turn_id : undefined;
const scan = (author: Author, turn_id: string | null, content: unknown, policy: Policy, thinking = false) =>
  [...blockedAssistantText(content, thinking)].flatMap(({ source, text }) => warnBlockedOutput({ ...author, turn_id }, source, text, policy));
// Queued turns can be promoted and delivered out of ID order.
interface Observation { completedAnchor?: string; active?: { turn: string; seen: Set<string> } }
export class BlockedWarningObserver {
  private readonly sessions = new Map<string, Observation>();
  private state(author: Author) {
    const key = author.session_id!;
    let state = this.sessions.get(key);
    if (!state) this.sessions.set(key, state = {});
    return state;
  }
  private active(state: Observation, turn: string) {
    if (state.active?.turn !== turn) state.active = { turn, seen: new Set() };
    return state.active.seen;
  }
  private complete(state: Observation, anchor: Entry) {
    state.completedAnchor = anchor.id;
    if (state.active?.turn === intentTurn(anchor)) state.active = undefined;
  }

  read(author: Author, branch: Entry[], result: {
    history: { id: string; role?: string; content?: unknown }[];
    turn_id: string | null; turn_progress?: { current_text_preview?: string } | null;
    leaf_id: string | null; view_leaf_id: string | null;
  }, running: boolean, policy: Policy, thinking: boolean, historicalPage = false) {
    const byId = new Map(result.history.map(entry => [entry.id, entry]));
    const warnings: BlockedTermWarning[] = [];
    let turn: string | null = null;
    let completed: Entry | undefined;
    for (const entry of branch) {
      const begun = intentTurn(entry);
      if (begun) {
        turn = begun;
        if (!running || turn !== result.turn_id) completed = entry;
      }
      const row = byId.get(entry.id);
      if (row?.role === "assistant" && policy.length) warnings.push(...scan(author, turn, row.content, policy, thinking));
    }
    const live = result.turn_progress?.current_text_preview;
    if (!historicalPage && running && live && result.turn_id) warnings.push(...warnBlockedOutput(
      { ...author, turn_id: result.turn_id }, "assistant_text", live, policy));
    // An explicit historical leaf must not advance the live list watermark.
    if (!historicalPage && result.view_leaf_id === result.leaf_id) {
      const state = this.state(author);
      if (completed) this.complete(state, completed);
      if (running && result.turn_id) uniqueBlockedWarnings(warnings.filter(w => w.turn_id === result.turn_id), this.active(state, result.turn_id));
    }
    return uniqueBlockedWarnings(warnings);
  }

  list(author: Author, branch: Entry[], activeTurn: string | null, running: boolean, preview: string, policy: Policy) {
    const state = this.state(author);
    const index = branch.findLastIndex(entry => {
      const turn = intentTurn(entry);
      return turn && (!running || turn === activeTurn);
    });
    const anchor = branch[index];
    const turn = running ? activeTurn : anchor && intentTurn(anchor);
    if (!turn || (!running && anchor?.id === state.completedAnchor)) return [];
    const warnings = policy.length && index >= 0 ? branch.slice(index + 1).flatMap(entry => entry.message?.role === "assistant"
      ? scan(author, turn, entry.message.content, policy) : []) : [];
    if (running && preview) warnings.push(...warnBlockedOutput({ ...author, turn_id: turn }, "assistant_text", preview, policy));
    const unseen = uniqueBlockedWarnings(warnings, this.active(state, turn));
    if (!running && anchor) this.complete(state, anchor);
    return unseen;
  }
}
