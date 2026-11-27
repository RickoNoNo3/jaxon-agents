import { z } from "zod";
import { fail } from "../ops/errors.ts";

const name = z.string().regex(/^[A-Za-z0-9_-]+$/, "Use letters, numbers, hyphens or underscores.");
const strings = z.record(z.string(), z.string()).optional();
const target = { name: z.string(), expected_rev: z.string().regex(/^rev_\d{4,}$/), server: name };
const edit = z.object({
  ...target, action: z.enum(["add", "edit"]), enabled: z.boolean(), transport: z.enum(["stdio", "http"]),
  command: z.string().trim().min(1).optional(), args: z.array(z.string()).optional(), cwd: z.string().optional(),
  url: z.string().url().regex(/^https?:\/\//i).optional(), env: strings, headers: strings,
});
export const serverChange = z.union([edit, z.object({ ...target, action: z.literal("remove") })]);

export function changeServer(config: any, input: z.infer<typeof serverChange>) {
  const record = (v: unknown) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (!record(config) || (config.mcpServers !== undefined && !record(config.mcpServers))) {
    fail("INVALID_MCP_CONFIG", "Check mcp.json in Advanced before editing servers.");
  }
  const entries = new Map<string, any>(Object.entries(config.mcpServers ?? {}));
  const previous = entries.get(input.server);
  if (input.action === "add") {
    const namespace = (id: string) => id.replaceAll("-", "_");
    if ([...entries.keys()].some(id => namespace(id) === namespace(input.server))) fail("MCP_SERVER_EXISTS", input.server);
  } else if (!entries.has(input.server)) fail("MCP_SERVER_NOT_FOUND", input.server);
  if (input.action === "remove") {
    entries.delete(input.server);
  } else {
    if (input.action === "edit" && !record(previous)) fail("INVALID_MCP_CONFIG", input.server);
    const next = { ...previous, enabled: input.enabled };
    if (input.action === "edit" && (previous.url !== undefined ? "http" : "stdio") !== input.transport)
      fail("INVALID_MCP_CONFIG", "Create a separate server to change transport.");
    if (input.transport === "stdio") {
      if (!input.command) fail("INVALID_MCP_CONFIG", "Enter an executable.");
      next.command = input.command;
      if (input.args !== undefined) next.args = input.args;
      if (input.cwd) next.cwd = input.cwd;
      else delete next.cwd;
      if (input.env !== undefined) next.env = input.env;
    } else {
      if (!input.url) fail("INVALID_MCP_CONFIG", "Enter an HTTP or HTTPS URL.");
      next.url = input.url;
      if (input.headers !== undefined) next.headers = input.headers;
    }
    entries.set(input.server, next);
  }
  return { ...config, mcpServers: Object.fromEntries(entries) };
}
