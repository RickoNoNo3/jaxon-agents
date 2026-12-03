import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, SubscribeRequestSchema, UnsubscribeRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { fail, errorData } from "../ops/errors.ts";
import { operationSchema } from "../ops/catalog.ts";
import { APP_VERSION } from "../root.ts";
import { consoleInfoFrom, consoleUrl } from "../console/console-info.ts";
import type { OperationsCore } from "../ops/core.ts";
import type { UpdateNotice } from "../release/update.ts";
import { operationOutputSchema } from "./mcp-output-schemas.ts";
import { blockedWarningLine, type BlockedTermWarning } from "../dispatch/blocked-terms.ts";
import { BlockedWarningObserver } from "../dispatch/blocked-observation.ts";

export const SERVER_INSTRUCTIONS = `jaxon-agents hosts isolated Pi sub-agent sessions. Start work with session_start, follow up with session_send, answer blocking prompts with session_reply, and close sessions you no longer need.
Dispatch goals, not methods: a prompt to a Station member states the goal (\`text\`), \`refs\`, \`done_when\` and independently sourced \`limits\`, and the member decides how. If the human user explicitly mandates specific wording, locations, or commands, pass them verbatim in \`user_mandates\`; the daemon rejects master-authored prescriptions of edit locations, wording, structure, size, or another member's text (\`DISPATCH_PRESCRIPTIVE\`).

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
- Write operations accept client_request_id; reuse it when retrying after DAEMON_RESTARTED. Reads can simply be retried.

Stations
- Run specialised agents inside a Station: find it with station_search and pass station=<id or name> to session_start. Prefer a Station over running without one.
- You and every member share the same Station description. When no member is active, your first call for that Station also returns station_context; read it before dispatching, and use station_get to read it again.
- Put goals, constraints, final plan and decisions on master before dispatching, and update boards at phase changes, blockers and wrap-up. Writes apply next turn: dispatch short instructions pointing to boards instead of pasting plans or reports.
- Use session_send to continue a session; busy calls queue, and delivery=steer redirects the current turn. Use session_start for a fresh, parallel context. Members use cue to remind peers to read boards (wakes idle peers; cue chain stops after 5 hops). Write conclusions on boards first.
- A result carrying station_pending means a roster change is queued; it applies once no member turn is in flight and every leaving member's session is closed. Stop dispatching new turns, let busy turns finish, answer or close the blocked_by sessions, then read station_context(reason=revised). Remove temporary members once done.
- *_duplicate copies configuration or session context; runtime state belongs to the new object.`;

const ok = (data: any, images: any[] = []) => ({
  content: [{ type: "text" as const, text: [JSON.stringify(data, null, 2),
    ...(data.blocked_term_warnings ?? []).map((warning: BlockedTermWarning) => blockedWarningLine(warning))].join("\n") },
    ...(typeof data.queue_notice === "string" ? [{ type: "text" as const, text: data.queue_notice }] : []), ...images],
  structuredContent: data,
});
const err = (e: unknown) => {
  const error = errorData(e);
  return { content: [{ type: "text" as const, text: JSON.stringify({ error }, null, 2) }], structuredContent: { error }, isError: true };
};

/** The agent front door: only operations marked public in the shared catalog. */
export function createMcpServer(ops: OperationsCore, connectionSignal?: AbortSignal, availableUpdate?: () => UpdateNotice | undefined) {
  const callerId = randomUUID();
  const blockedWarningObserver = new BlockedWarningObserver();
  const notifiedVersions = new Set<string>();
  const withUpdateNotice = (name: string, result: Record<string, unknown>) => {
    const notice = availableUpdate?.();
    if (!notice) return result;
    if (name !== "service_status") {
      if (notifiedVersions.has(notice.latest)) return result;
      notifiedVersions.add(notice.latest);
    }
    return { ...result, update_notice: notice };
  };
  const server = new McpServer({ name: "jaxon-agents", version: APP_VERSION }, {
    instructions: SERVER_INSTRUCTIONS,
    capabilities: { tools: { listChanged: true }, resources: { listChanged: true, subscribe: true } },
  });
  const tools = ops.publicOperationMetadata().map(({ name, description, schema }) => ({ name, description,
    inputSchema: z.toJSONSchema(operationSchema({ name, schema }), { target: "draft-07", io: "input" }) as { type: "object" },
    outputSchema: operationOutputSchema(name),
  }));
  const names = new Set<string>(tools.map((tool) => tool.name));
  // Use the protocol handlers so raw arguments reach the shared validation/error schema.
  server.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.server.setRequestHandler(CallToolRequestSchema, async ({ params: request }, extra) => {
    try {
      const { name, arguments: params = {} } = request;
      if (!names.has(name)) fail("UNKNOWN_OPERATION", name);
      const token = request._meta?.progressToken;
      const client = server.server.getClientVersion();
      const options = {
        dispatchClient: client ? { name: client.name, version: client.version } : undefined,
        callerId, blockedWarningObserver,
        signal: connectionSignal ? AbortSignal.any([connectionSignal, extra.signal]) : extra.signal,
        progress: token === undefined ? undefined : (progress: number, summary: unknown) => {
          void extra.sendNotification({ method: "notifications/progress", params: {
            progressToken: token, progress, message: JSON.stringify(summary),
          } }).catch(() => {});
        },
      };
      if (name === "session_read") {
        const { result, images } = await ops.readSession(params, options);
        return ok(withUpdateNotice(name, result), images);
      }
      return ok(withUpdateNotice(name, await ops.execute("agent", name, params, "master", options)));
    } catch (e) { return err(e); }
  });

  // jaxon://console: the master's reference entry to the local console (PLAN §20.2.2).
  // It carries no credentials; resources are not part of the 27-tool front door.
  const subscriptions = new Set<string>();
  const consoleInfo = () => consoleInfoFrom(ops.serviceInfo?.() ?? { console_url: ops.connections.consoleUrl });
  server.registerResource("JaXon console", "jaxon://console", {
    mimeType: "application/json",
    description: "Local JaXon console address for reference: when human action is needed, relay the relevant page link to the user; do not push it repeatedly. The human entry point is `jaxon-agents console`.",
  }, (uri) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(consoleInfo(), null, 2) }] }));
  server.registerResource("JaXon console station", new ResourceTemplate("jaxon://console/stations/{station}", { list: undefined }), {
    mimeType: "application/json",
    description: "Same as jaxon://console, plus the full URL of one Station page.",
  }, (uri, variables) => {
    const info = consoleInfo();
    const station = String(variables.station ?? "");
    return { contents: [{ uri: uri.href, mimeType: "application/json",
      text: JSON.stringify({ ...info, station, station_url: consoleUrl(info, "/stations/" + encodeURIComponent(station)) }, null, 2) }] };
  });
  server.server.setRequestHandler(SubscribeRequestSchema, async ({ params }) => { subscriptions.add(params.uri); return {}; });
  server.server.setRequestHandler(UnsubscribeRequestSchema, async ({ params }) => { subscriptions.delete(params.uri); return {}; });
  // A relay replay of notifications/initialized (daemon restart, possibly a new port) must
  // refresh tools and resources, and re-notify anyone subscribed to the console resource.
  server.server.oninitialized = () => {
    const send = (action: Promise<void>) => { void action.catch(() => {}); };
    send(server.server.sendToolListChanged());
    send(server.server.sendResourceListChanged());
    for (const uri of subscriptions) send(server.server.sendResourceUpdated({ uri }));
  };
  return server;
}
