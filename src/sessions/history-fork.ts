import * as fs from "node:fs";
import { fail } from "../ops/errors.ts";

export interface HistoryFork {
  bytes: Buffer;
  leaf: string | null;
  entries: number;
  prefixEntries: any[];
  turnSeq: number;
  tokensEst?: number;
}

interface Line {
  start: number;
  end: number;
  entry?: any;
}

function usageTokens(entry: any): number | undefined {
  if (entry?.type !== "message" || entry.message?.role !== "assistant") return;
  const usage = entry.message.usage;
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return;
  const total = usage.totalTokens ?? usage.total_tokens;
  if (typeof total === "number" && Number.isFinite(total)) return total;
  const keys = ["input", "output", "cacheRead", "cacheWrite", "cache_read", "cache_write"];
  let reported = false;
  let sum = 0;
  for (const key of keys) {
    const value = usage[key];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    // The snake_case aliases are alternatives, not additional token classes.
    if ((key === "cache_read" && typeof usage.cacheRead === "number") ||
        (key === "cache_write" && typeof usage.cacheWrite === "number")) continue;
    reported = true;
    sum += value;
  }
  return reported ? sum : undefined;
}

/** Snapshot a byte-exact JSONL prefix. An unfinished live turn is excluded by default. */
export function readHistoryFork(file: string, atLeaf: string | undefined, activeTurnId: string | null | undefined,
  activeTurnSettled: boolean): HistoryFork {
  const bytes = fs.readFileSync(file);
  const lines: Line[] = [];
  for (let start = 0; start < bytes.length;) {
    let end = bytes.indexOf(10, start);
    if (end < 0) end = bytes.length;
    else end++;
    let entry: any;
    const text = bytes.subarray(start, end).toString("utf8").trim();
    if (text) {
      try { entry = JSON.parse(text); } catch { /* A concurrently-written partial tail is not history. */ }
    }
    lines.push({ start, end, entry });
    start = end;
  }
  const eligible = (line: Line) => line.entry?.id && line.entry.type !== "session";
  const valid = lines.filter(eligible);
  let end = valid.at(-1)?.end ?? 0;
  if (atLeaf !== undefined) {
    const selected = valid.find(line => line.entry.id === atLeaf);
    if (!selected) fail("INVALID_ARGUMENT", "Fork leaf does not exist in the source session", { at_leaf: atLeaf });
    end = selected!.end;
  } else if (activeTurnId && !activeTurnSettled) {
    const live = valid.findIndex(line => line.entry.customType === "mcp_turn_intent" && line.entry.data?.turn_id === activeTurnId);
    if (live >= 0) end = valid[live]!.start;
  }
  const prefix = bytes.subarray(0, end);
  const copied = valid.filter(line => line.end <= end);
  const leafToken = [...copied].reverse().find(line => usageTokens(line.entry) !== undefined);
  const tokensEst = leafToken ? usageTokens(leafToken!.entry) : undefined;
  let turnSeq = 0;
  for (const line of copied) {
    const id = line.entry.customType === "mcp_turn_intent" ? line.entry.data?.turn_id : undefined;
    const match = typeof id === "string" ? /^turn_(\d+)$/.exec(id) : null;
    if (match) turnSeq = Math.max(turnSeq, Number(match[1]));
  }
  return { bytes: prefix, leaf: copied.at(-1)?.entry.id ?? null, entries: copied.length, prefixEntries: copied.map(line => line.entry), turnSeq,
    ...(tokensEst !== undefined ? { tokensEst } : {}) };
}
