import * as fs from "node:fs";
import { createHash } from "node:crypto";

/** Extract only visible assistant text; tool calls, reasoning and attachments are not topic input. */
export function assistantText(message: { role?: string; content?: unknown } | undefined) {
  if (message?.role !== "assistant") return "";
  const content = message.content;
  const text = typeof content === "string" ? content : Array.isArray(content)
    ? content.filter(part => part?.type === "text" && typeof part.text === "string").map(part => part.text).join("\n") : "";
  return text.replace(/<attachment\b[^>]*>[\s\S]*?(?:<\/attachment>|$)/gi, " ");
}

export type Content = string | Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;

/** imageData=false hashes text plus image count only, so it survives Pi re-encoding images. */
export function contentSha256(content: Content, imageData = true) {
  const parts = typeof content === "string" ? [{ type: "text", text: content }]
    : content.map((p) => (p.type === "text" ? { type: "text", text: p.text } : imageData ? { type: "image", mimeType: p.mimeType, data: p.data } : { type: "image" }));
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Entries are tagged with _sid so usage from several sessions can be merged without id collisions. */
export function readEntries(sessionFile: string, sessionId = ""): any[] {
  if (!fs.existsSync(sessionFile)) return [];
  return fs.readFileSync(sessionFile, "utf8").split("\n").flatMap((l) => {
    try {
      const e = JSON.parse(l);
      return e.id && e.type !== "session" ? [{ ...e, _sid: sessionId }] : [];
    } catch {
      return [];
    }
  });
}

/** Origin follows the native branch, not global entry order (forks can diverge). */
export function cueOriginEntries(entries: any[]) {
  const cue = new Set<string>();
  return entries.filter(entry => {
    const intent = entry.type === "custom" && entry.customType === "mcp_turn_intent";
    if (intent ? entry.data?.origin !== "cue" : !cue.has(entry.parentId)) return false;
    cue.add(entry.id);
    return true;
  });
}

/** A turn is persisted only if a native user message hangs directly under its mcp_turn_intent with matching content. */
export function findPersistedUser(entries: any[], turnId: string): string | null {
  for (const intent of entries) {
    if (intent.type !== "custom" || intent.customType !== "mcp_turn_intent" || intent.data?.turn_id !== turnId) continue;
    const user = entries.find((e) => e.type === "message" && e.message?.role === "user" && e.parentId === intent.id
      && contentSha256(e.message.content) === intent.data.content_sha256);
    if (user) return user.id;
  }
  return null;
}

export function branch(entries: any[], leafId: string | null) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const out: any[] = [];
  for (let e = byId.get(leafId); e; e = byId.get(e.parentId)) out.push(e);
  return out.reverse();
}

export { sumUsage } from "../sessions/usage-ledger.ts";
