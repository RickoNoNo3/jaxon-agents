import type { NormalizedEvent } from "../contract.ts";
import { safeDetail } from "../failure.ts";
import { AGY_SURFACE } from "./cli.ts";

/**
 * The headless fallback: `agy -p <text> --output-format json`, with
 * `--conversation <id>` to continue. It is used only when the ACP server is not
 * available on the installed CLI, because ACP is the surface that can confirm a
 * stop and stream turn-level events (research note, Antigravity ACP/headless).
 *
 * The headless stream is not the Claude control protocol: it has no in-turn
 * steer and no `control_request/response`, so nothing here pretends otherwise.
 */

export function headlessArguments(input: string, backendSessionId?: string): string[] {
  return [
    AGY_SURFACE.prompt, input,
    ...(backendSessionId === undefined ? [] : [AGY_SURFACE.conversation, backendSessionId]),
    ...AGY_SURFACE.outputFormat,
  ];
}

export interface HeadlessOutput {
  backendSessionId?: string;
  text: string;
  stopReason?: string;
  error?: string;
}

const SESSION_KEYS = ["session_id", "sessionId", "conversation_id", "conversationId"] as const;
const TEXT_KEYS = ["response", "result", "text", "content", "output"] as const;

const textOf = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (typeof (value as { text?: unknown })?.text === "string") return (value as { text: string }).text;
  return undefined;
};

function absorb(document: any, output: HeadlessOutput) {
  if (!document || typeof document !== "object") return;
  for (const key of SESSION_KEYS) {
    const value = (document as Record<string, unknown>)[key];
    if (typeof value === "string" && value) { output.backendSessionId = value; break; }
  }
  for (const key of TEXT_KEYS) {
    const text = textOf((document as Record<string, unknown>)[key]);
    if (text !== undefined) { output.text = output.text ? `${output.text}${text}` : text; break; }
  }
  const stop = (document as Record<string, unknown>).stopReason ?? (document as Record<string, unknown>).stop_reason;
  if (typeof stop === "string") output.stopReason = stop;
  const error = (document as Record<string, unknown>).error;
  if (typeof error === "string") output.error = safeDetail(error);
  else if (error && typeof (error as { message?: unknown }).message === "string") output.error = safeDetail((error as { message: string }).message);
  if ((document as Record<string, unknown>).type === "error" && typeof (document as Record<string, unknown>).message === "string")
    output.error = safeDetail((document as Record<string, unknown>).message);
}

/**
 * Accepts either one JSON document or a stream of them. A stream that cannot be
 * parsed at all yields no session ID and no text, which the adapter maps to an
 * unattributable result instead of claiming success (§3.3).
 */
export function parseHeadlessOutput(stdout: string): HeadlessOutput {
  const output: HeadlessOutput = { text: "" };
  const trimmed = stdout.trim();
  if (!trimmed) return output;
  try {
    const document = JSON.parse(trimmed);
    if (Array.isArray(document)) for (const entry of document) absorb(entry, output);
    else absorb(document, output);
    return output;
  } catch { /* fall through to a line-by-line stream */ }
  for (const line of trimmed.split("\n")) {
    const entry = line.trim();
    if (!entry.startsWith("{") && !entry.startsWith("[")) continue;
    try { absorb(JSON.parse(entry), output); } catch { /* a log line, not a result */ }
  }
  return output;
}

/** A diagnostic for the turn history: bounded, never the raw stream (§6). */
export function headlessDiagnostics(stderr: string, limit = 3): NormalizedEvent[] {
  return stderr.split("\n").map((line) => line.trim()).filter(Boolean).slice(-limit)
    .map((line) => ({ type: "diagnostic" as const, level: "error" as const, text: safeDetail(line) }));
}
