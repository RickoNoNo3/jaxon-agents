import { displayText } from "../stations/context-blocks.ts";
import { publicDispatchText } from "../dispatch/presentation.ts";
import type { Content } from "../pi-host/history-reader.ts";
import type { AttachmentRecord } from "./attachments.ts";

export const BATCH_TRIGGER = "jaxon.merge_execution";

export type SteerEvent = {
  event_id: string;
  turn_id: string;
  type: "steer";
  at: number;
  instruction_turn_id?: string;
  segment_leaf_id?: string;
  absorbed_turn_ids: string[];
};

export type BatchCommit = {
  batch_id: string;
  turn_id: string;
  allocated_seq: number;
  absorbed_turn_ids: string[];
  event?: SteerEvent;
  transition_id?: string;
  retry_attempt_id: string;
  resumed_queue?: true;
  committed_input?: true;
  reopens_closed?: true;
  resolves_unknown?: { turn_id: string; action: "retry" | "abandon" };
  independent?: { group: string; origin: "context_update" | "cue"; index: number };
  authorization: { turn_ids: string[]; committed_at: number };
};

export type BatchState = {
  first_dispatch_state: "not_sent" | "sent_or_unknown";
  batch_retry_state: "eligible" | "running" | "consumed";
  retry_dispatch_state: "not_sent" | "sent_or_unknown" | "settled";
  terminal?: { outcome: "completed" | "failed" | "stopped"; error_code?: string; stop_reason?: "interrupt" | "member_abort"; failure?: import("./turn-failure.ts").TurnFailure };
};

export type BatchInput = { content: Content; attachments?: AttachmentRecord[]; dispatchProjection?: string; outbound?: Exclude<Content, string>; control?: boolean };

export function mergeInputs(inputs: BatchInput[]) {
  const content: Exclude<Content, string> = [];
  const projection: Exclude<Content, string> = [];
  const outbound: Exclude<Content, string> = [];
  const attachments: AttachmentRecord[] = [];
  for (const input of inputs) {
    const parts = typeof input.content === "string" ? [{ type: "text" as const, text: input.content }] : input.content;
    const safe = input.dispatchProjection;
    content.push(...parts);
    projection.push(...parts.map(part => part.type === "text" ? { ...part, text: publicDispatchText(part.text) } : part));
    outbound.push(...(input.outbound ?? (safe === undefined ? parts.map(part => part.type === "text" && !input.control ? { ...part, text: displayText(part.text) } : part)
      : [{ type: "text" as const, text: safe }, ...parts.filter(part => part.type !== "text")])));
    attachments.push(...(input.attachments ?? []));
  }
  return { content, projection, outbound, attachments };
}
