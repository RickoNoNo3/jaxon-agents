import { z } from "zod";
import { operationDefs, operationSchema } from "../ops/catalog.ts";
import { promiseDescription, promiseInstructions } from "./promise-copy.ts";
import { promiseRequired } from "../ops/promise.ts";
import { operationOutputSchema, promiseOutputSchema } from "./mcp-output-schemas.ts";

export const MCP_SERVER_NAME = "jaxon-agents";
export const MCP_CAPABILITIES = { tools: { listChanged: true }, resources: { listChanged: true, subscribe: true } };

export const MASTER_PRODUCT_PROMPT = `jaxon-agents hosts isolated Pi sub-agent sessions. Start work with session_start, follow up with session_send, answer blocking prompts with session_reply, and close sessions you no longer need.
State the desired outcome; let the member choose how. In user_mandates, copy human instructions verbatim. In a Q/A item, only the verbatim answer is a mandate. The dispatch gate rejects prohibited prescriptions (DISPATCH_PRESCRIPTIVE).

Cold start (JaXon)
- When JaXon is uninitialized (\`ask_jaxon\` returns \`AGENT_NOT_READY\` with \`hint: "init_jaxon"\`), call \`connection_list\` first: for API/OAuth providers, ask the user to add credentials at \`/connections\` (via \`jaxon://console\`) if none are usable; for credential-free local loopback models (\`127.0.0.1\`, \`localhost\`, \`[::1]\`), pass \`base_url\` directly. Call \`init_jaxon\` once with \`model\` (never pass secrets), then use \`ask_jaxon\` for all agent/station management.

Waiting policy
- Supervise with event-driven checkpoints (\`session_read(session_id, after=cursor, wait_ms=...)\`, default \`wait_until="checkpoint"\`, capped at \`240000ms\`): checkpoints wake immediately on board/cue updates, write-phase entry, every 3 tool steps, drift/tool errors, or same-station events. Start with \`wait_ms=20000–30000\` for the initial probe; once direction is confirmed or if a slice returns \`timeout\` during a healthy long generation or command, progressively lengthen \`wait_ms\` (\`60000 -> 120000 -> 240000\`) instead of polling at a fixed short interval.
- While using session_read, refresh the full snapshot with unfiltered session_list() at least every 10 minutes. After 30 minutes without a full snapshot, only session_list() is allowed while a read is recent.

What you see
- History omits thinking by default and counts it in thinking_omitted. include_thinking opts in; thinking greatly enlarges context, so prefer actions, boards and results. Usage includes reasoning tokens.

Human-only blocks and retries
- On NEEDS_HUMAN_AUTH, relay user_action and console_url to the user, then retry resume.operation with resume.arguments unchanged. Credentials stay out of context; never ask for secrets.
- Console address: read resource jaxon://console or service_status.console_url.
- Bridge errors: retry only if retryable=true and ready. For not_executed, reuse args and any original key. For DAEMON_RESTARTED (unknown), retry only pure reads or idempotent calls with the original valid client_request_id and args. Otherwise verify the outcome; new event-consuming reads show current state, not lost replies. If blocked, relay message to the human; keep MCP open.`;

export const STATION_PRODUCT_PROMPT = `Stations
- Run specialised agents inside a Station: find it with station_search and pass station=<id or name> to session_start. Prefer a Station over running without one.
- You and every member share the same Station description. When no member is active, your first call for that Station also returns station_context; read it before dispatching, and use station_get to read it again.
- Put goals, constraints, final plan and decisions on master before dispatching, and update boards at phase changes, blockers and wrap-up. Writes apply next turn: dispatch short instructions pointing to boards instead of pasting plans or reports.
- Use session_send to continue a session; busy calls queue, and delivery=steer redirects the current turn. Use session_start for a fresh, parallel context. Members use cue to remind peers to read boards (wakes idle peers; cue chain stops after 5 hops). Write conclusions on boards first.
- A result carrying station_pending means a roster change is queued; it applies once no member turn is in flight and every leaving member's session is closed. Stop dispatching new turns, let busy turns finish, answer or close the blocked_by sessions, then read station_context(reason=revised). Remove temporary members once done.
- *_duplicate copies configuration or session context; runtime state belongs to the new object.`;
export const SERVER_INSTRUCTIONS = `${MASTER_PRODUCT_PROMPT}\n\n${STATION_PRODUCT_PROMPT}`;

export function publicDiscovery() {
  const tools = operationDefs.map(({ name, description, schema }) => ({ name, description,
    inputSchema: z.toJSONSchema(operationSchema({ name, schema }), { target: "draft-07", io: "input" }) as { type: "object" },
    outputSchema: operationOutputSchema(name),
  }));
  return {
    tools,
    resources: [{ name: "JaXon console", uri: "jaxon://console", mimeType: "application/json",
      description: "Local JaXon console address for reference: when human action is needed, relay the relevant page link to the user; do not push it repeatedly. The human entry point is `jaxon-agents console`.",
    }] as const,
    resourceTemplates: [{ name: "JaXon console station", uriTemplate: "jaxon://console/stations/{station}", mimeType: "application/json",
      description: "Same as jaxon://console, plus the full URL of one Station page.",
    }] as const,
  };
}

export function promisedDiscovery(description: string) {
  const current = publicDiscovery();
  const tools = current.tools.map(tool => {
    const required = promiseRequired.has(tool.name);
    const schema: z.core.JSONSchema.JSONSchema = tool.inputSchema;
    const sourceKey = tool.name === "station_duplicate";
    const inputSchema = required
      ? { ...schema, type: "object" as const, properties: { ...schema.properties, promise_key: { type: "string" }, ...(sourceKey ? { source_promise_key: { type: "string" } } : {}) }, required: [...(schema.required ?? []), "promise_key", ...(sourceKey ? ["source_promise_key"] : [])] }
      : { ...schema, type: "object" as const, not: { required: ["promise_key"] } };
    return { ...tool, inputSchema, promise_requirement: required ? "required" as const : "exempt" as const };
  });
  return { ...current, tools: [...tools, {
    name: "promise", description, promise_requirement: "exempt" as const,
    inputSchema: z.toJSONSchema(z.strictObject({ station: z.string().regex(/\S/).optional() }), { target: "draft-07", io: "input" }) as { type: "object" },
    outputSchema: promiseOutputSchema(),
  }] };
}

const externalPromiseEnabled = false;
export function publicPromiseContract(): { description: string; instructions: string } | undefined {
  return externalPromiseEnabled ? { description: promiseDescription, instructions: promiseInstructions } : undefined;
}

export function packageDiscovery() {
  const contract = publicPromiseContract();
  return contract ? promisedDiscovery(contract.description) : publicDiscovery();
}
