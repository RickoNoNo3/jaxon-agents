import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { fail, errorData } from "../ops/errors.ts";
import { operationSchema } from "../ops/catalog.ts";
import { APP_VERSION } from "../root.ts";
import type { OperationsCore } from "../ops/core.ts";

export const SERVER_INSTRUCTIONS = `jaxon-agents hosts isolated Pi sub-agent sessions. Start work with session_start,
follow up with session_send, answer blocking prompts with session_reply, and close
sessions you no longer need. Delegate authority: pass the goal, hard boundaries and
board references, never micromanage steps, specify which sections/lines to edit, or
pre-write checklists—leave how to plan, code, test or review to the sub-agent.

Waiting policy
- Do not block right after starting or sending to a sub-agent. First start other
  independent sub-agents or do your own parallel work.
- Block only when nothing else can proceed: session_read(after=<latest cursor>,
  wait_ms) for one session, or session_list(wait_ms) for whichever busy session
  finishes first. Both return as soon as a turn ends, waits for input or fails,
  so a generous wait_ms costs nothing when the work finishes early.
- wait_ms has no upper limit. Choose it heuristically and adapt it. Start from
  the task size and phase (e.g. 60-120 s for research or coding, 20-40 s for a
  short follow-up). If a call returns return_reason=timeout while the new history
  shows early or mid-stage work, roughly double the next wait. If it shows final
  verification, a report or a closing summary, shorten it to 20-30 s.
- Natural waiting instinct: while the sub-agent keeps calling tools (read, grep,
  edit, write, bash) with no sign of wrapping up, it is still deep in the work;
  lengthen the next wait (e.g. 60 s -> 120 s -> 240 s). Never shorten it just
  because it has already run for a while. Members also update boards mid-turn,
  so a board_write alone is not a wrap-up sign; shorten only when its content
  or the actions show final checks, delivery or a closing summary.
- Never poll in a tight loop and always pass the latest cursor. If your client
  times out a wait, simply call it again with the same cursor.

What you see
- history shows text, tool calls/results and image refs, never thinking
  (thinking_omitted counts removed blocks). Judge progress by actions, boards
  and outcomes. Usage includes reasoning tokens.

Human-only blocks and retries
- On NEEDS_HUMAN_AUTH, relay user_action and console_url to the user, then retry
  resume.operation with resume.arguments unchanged. Never ask for secrets.
- Write operations accept client_request_id; reuse it when retrying after
  DAEMON_RESTARTED. Reads can simply be retried.

Stations
- Run specialised agents inside a Station: find it with station_search and pass
  station=<id or name> to session_start. Running without a station works but is
  not recommended.
- You and every member share the same Station description. When no member of a
  Station is active, your first call for that Station also returns the full
  description as station_context; read it before dispatching. Later calls do not
  repeat it; use station_get to read it again.
- Each agent owns one board. At the start of every turn each member sees the
  full master board and its own board in its system prompt; it may edit only its
  own board and reads other members' boards with board_read. Keep the goal,
  constraints, acceptance criteria, the final plan reference and your decisions
  on the master board, and read members' boards instead of asking them to repeat.
  Write the master board before dispatching. After that, you and every member
  update boards whenever useful (phase change, key step done, problem or blocker
  found, wrap-up), not just once at the end: a write never alters a running turn,
  members see the latest boards at their next turn. Dispatch with short
  instructions that point to boards rather than pasting plans, reports or reviews.
- While several members are busy, wait with session_list(station=..., wait_ms)
  sized by the member expected to finish first.
- A result carrying station_pending means a roster change is queued. It applies
  by itself once no member turn is in flight and every leaving member's session
  is closed. Stop dispatching new turns, let busy turns finish, answer or close
  the blocked_by sessions, then read station_context(reason=revised). Remove
  temporary members once the task is done.
- You alone decide every next step; boards never trigger anything.`;

const ok = (data: any, images: any[] = []) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }, ...images],
  structuredContent: data,
});
const err = (e: unknown) => {
  const error = errorData(e);
  return { content: [{ type: "text" as const, text: JSON.stringify({ error }, null, 2) }], structuredContent: { error }, isError: true };
};

/** The agent front door: only operations marked public in the shared catalog. */
export function createMcpServer(ops: OperationsCore, connectionSignal?: AbortSignal) {
  const server = new McpServer({ name: "jaxon-agents", version: APP_VERSION }, {
    instructions: SERVER_INSTRUCTIONS,
    capabilities: { tools: { listChanged: true } },
  });
  const tools = ops.publicOperationMetadata().map(({ name, description, schema }) => ({ name, description,
    inputSchema: z.toJSONSchema(operationSchema({ name, schema }), { target: "draft-07", io: "input" }) as { type: "object" },
  }));
  const names = new Set(tools.map((tool) => tool.name));
  // Use the protocol handlers so raw arguments reach the shared validation/error schema.
  server.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.server.setRequestHandler(CallToolRequestSchema, async ({ params: request }, extra) => {
    try {
      const { name, arguments: params = {} } = request;
      if (!names.has(name)) fail("UNKNOWN_OPERATION", name);
      const token = request._meta?.progressToken;
      const options = {
        signal: connectionSignal ? AbortSignal.any([connectionSignal, extra.signal]) : extra.signal,
        progress: token === undefined ? undefined : (progress: number, summary: unknown) => {
          void extra.sendNotification({ method: "notifications/progress", params: {
            progressToken: token, progress, message: JSON.stringify(summary),
          } }).catch(() => {});
        },
      };
      if (name === "session_read") {
        const { result, images } = await ops.readSession(params, options);
        return ok(result, images);
      }
      return ok(await ops.execute("agent", name, params, "master", options));
    } catch (e) { return err(e); }
  });
  return server;
}
