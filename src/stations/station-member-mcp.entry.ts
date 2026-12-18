/**
 * Stdio MCP server that exposes the Station member tools to native CLI hosts.
 *
 * Pi gets these tools through a Pi extension. ACP-based hosts (`agy`) cannot
 * load that extension, so the same four operations are published over MCP and
 * launched by the agent through `session/new.mcpServers`. Authentication is the
 * existing member IPC token, passed as environment variables by the supervisor.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { operation } from "./member-control.ts";

const string = { type: "string" } as const;

const tools = [
  {
    name: "board_read",
    description: "List Station boards or read another member's board as needed.",
    inputSchema: {
      type: "object",
      properties: { owner: string, session_id: string },
      additionalProperties: false,
    },
  },
  {
    name: "board_write",
    description: "Replace your own session board (up to 16 KiB; soft limit 2 KiB). Only content and optional expected_version are valid inputs; another owner, session_id, or \"master\" is rejected.",
    inputSchema: {
      type: "object",
      properties: {
        content: string,
        owner: string,
        session_id: string,
        expected_version: { type: "integer", minimum: 0 },
      },
      required: ["content"],
      additionalProperties: false,
    },
  },
  {
    name: "cue",
    description: "Send a peer request to explicit Station member session ids, or to [NEW:<role>]<workdir> when the Station policy allows it. Write details on your own board first.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "array", items: string, minItems: 1, maxItems: 8, uniqueItems: true },
        message: string,
      },
      required: ["to"],
      additionalProperties: false,
    },
  },
  {
    name: "abort",
    description: "Stop the current turn when work cannot continue. Provide a reason.",
    inputSchema: {
      type: "object",
      properties: { reason: { type: "string", minLength: 1 } },
      required: ["reason"],
      additionalProperties: false,
    },
  },
] as const;

const server = new McpServer({ name: "jaxon-station-member", version: "1.0.0" }, { capabilities: { tools: {} } });

server.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...tools] }));
server.server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
  try {
    const result = await operation(params.name, params.arguments ?? {}, extra.signal);
    return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: "text" as const, text: message }], isError: true };
  }
});

await server.connect(new StdioServerTransport());