import * as fs from "node:fs";
import * as path from "node:path";
import { platform } from "../platform/index.ts";
import { fail } from "../ops/errors.ts";
import { blockedTermPolicy, matchBlockedTerms } from "./blocked-terms.ts";
import { dispatchDirectory } from "./settings.ts";
import type { UserMandate } from "./envelope.ts";

export const checkedTextAttachments = Symbol("checkedTextAttachments");

type Field = [path: string, value: string];
export function blockedInputFields(tool: string, p: Record<string, unknown>): Field[] {
  const fields: Field[] = [];
  const add = (field: string, value: unknown) => { if (typeof value === "string" && value) fields.push([field, value]); };
  switch (tool) {
    case "session_start": case "session_send": case "session_duplicate":
      add("prompt", p.prompt);
      add("text", p.text);
      for (const [index, item] of ((p.user_mandates as UserMandate[] | undefined) ?? []).entries()) {
        // Only the recorded question is ordinary context; the human's own wording is exempt.
        if (typeof item !== "string" && "question" in item) add(`user_mandates[${index}].question`, item.question);
      }
      break;
    case "session_reply":
      add("answer.text", (p.answer as { text?: unknown } | undefined)?.text);
      add("text", p.text);
      add("reply", p.reply);
      break;
    case "board_write": add("content", p.content); break;
    case "agent_create": case "agent_update": case "agent_duplicate":
      add("description", p.description);
      add("instructions", p.instructions);
      for (const key of ["files", "patch"] as const) {
        const files = p[key];
        if (files && typeof files === "object" && !Array.isArray(files))
          for (const [file, value] of Object.entries(files)) add(`${key}[${JSON.stringify(file)}]`, value);
      }
      break;
    case "station_create": case "station_update": case "station_duplicate":
      add("description", p.description);
      add("station_md", p.station_md);
      if (p.local_prompts && typeof p.local_prompts === "object")
        for (const [agent, value] of Object.entries(p.local_prompts)) add(`local_prompts[${JSON.stringify(agent)}]`, value);
      break;
    case "station_search": add("query", p.query); break;
  }
  return fields;
}

export function rejectBlockedInput(tool: string, station_id: string | null, fields: readonly Field[], terms: ReturnType<typeof blockedTermPolicy>) {
  if (!terms.length || !fields.length) return;
  const seen = new Set<string>();
  const findings = fields.flatMap(([field, text]) => [...matchBlockedTerms(text, terms)].flatMap(match => {
    const key = JSON.stringify([match.scope, match.station_id, match.term, field]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ ...match, field }];
  })).sort((a, b) => Number(a.scope === "station") - Number(b.scope === "station"));
  if (!findings.length) return;
  try {
    platform.createPrivateDirectory(dispatchDirectory);
    fs.appendFileSync(path.join(dispatchDirectory, "rejections.jsonl"), JSON.stringify({
      kind: "blocked_term", at: Date.now(), tool, station_id, findings,
    }) + "\n", { mode: platform.privateFileMode });
  } catch (error) {
    console.error("blocked_term audit write failed", error);
  }
  fail("BLOCKED_TERM_REJECTED", "master tool call input contains blocked term(s) outside user_mandates.", {
    tool, station_id, findings, exempt_field: "user_mandates",
    fix: "Remove the blocked term(s) from master-authored natural-language fields. If the exact wording was explicitly specified by the human user, pass it verbatim in user_mandates (where supported).",
  });
}
