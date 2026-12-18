/**
 * The standard Station-member tool injection for ACP hosts.
 *
 * Pi loads `station-member.entry.ts` as an extension. ACP hosts cannot load Pi
 * extensions, so the same tools are published by `station-member-mcp.entry.ts`
 * over stdio MCP. Every ACP harness gets the identical descriptor; only the
 * per-session credentials differ.
 */
import * as path from "node:path";
import { CODE_ROOT } from "../root.ts";
import { daemonSocketPath } from "../daemon/paths.ts";
import type { NativeMcpServer } from "../native-cli/contract.ts";
import { stationMemberLanguage } from "./member-instructions.ts";

export interface StationMemberMcpInput {
  session_id: string;
  instance_id: string;
  member_token: string;
}

export function stationMemberMcpServer(input: StationMemberMcpInput): NativeMcpServer[] {
  return [{
    name: "jaxon-station-member",
    command: process.execPath,
    args: [path.join(CODE_ROOT, "dist/stations/station-member-mcp.entry.js")],
    env: {
      MCP_DAEMON_SOCKET: daemonSocketPath(),
      MCP_SESSION_ID: input.session_id,
      MCP_INSTANCE_ID: input.instance_id,
      MCP_MEMBER_TOKEN: input.member_token,
      MCP_STATION_MEMBER_LANGUAGE: stationMemberLanguage(),
    },
  }];
}