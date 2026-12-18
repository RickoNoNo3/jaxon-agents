# Native harness member injection

This is the standard path for giving a Station member session the same four
member tools Pi gets (`board_read`, `board_write`, `cue`, `abort`) when the
member runs on an ACP native CLI such as Antigravity.

## 1. Descriptor

`src/stations/member-mcp.ts` builds one `NativeMcpServer` descriptor:

- command: the current Node executable
- args: the absolute `dist/stations/station-member-mcp.entry.js`
- env: `MCP_DAEMON_SOCKET`, `MCP_SESSION_ID`, `MCP_INSTANCE_ID`,
  `MCP_MEMBER_TOKEN`, `MCP_STATION_MEMBER_LANGUAGE`

The MCP entry publishes the four tools and forwards calls over the existing
member IPC channel through `member-control.ts`. There is no second
implementation of board/cue rules.

## 2. Session credentials

`SessionSupervisor.nativeMemberMcp()` ensures a per-session member token:

- the raw token lives only in the session-private `native-member-token` file
  (mode `0600`);
- `meta.station.member_token_sha256` stores only its digest;
- the same token is reused on resume so the already-running MCP server stays
  valid;
- `instance_id` is allocated once per session.

## 3. Transport

The ACP adapter passes the descriptor to `session/new` and `session/load` as:

```json
{
  "type": "stdio",
  "name": "jaxon-station-member",
  "command": "/absolute/path/to/node",
  "args": ["/absolute/path/to/station-member-mcp.entry.js"],
  "env": [{ "name": "MCP_SESSION_ID", "value": "ses_..." }]
}
```

The descriptor is only sent when the handshake says the host supports stdio
MCP. ACP v1 always does; ACP v2 must advertise `session.mcp.stdio`. If member
tools are required and the host does not support them, the turn fails with
`native_mcp_unsupported` instead of silently running without tools.

## 4. Version robustness

No branch is keyed on a numeric CLI version. The adapter probes, then chooses:

- identity: any name containing `Antigravity` (ACP server, CLI, Google prefix);
- version banner: bare semver or labelled semver, parsed tolerantly;
- system prompt: `_meta.antigravity.systemPrompt.append` when advertised,
  otherwise ACP `sessionCapabilities.systemPrompt`;
- model: `session/set_model`;
- thinking: `session/set_config_option` with `thought_level`;
- capabilities: camelCase and snake_case spellings are both accepted.

A missing capability fails that operation explicitly; it never changes the
connection identity or silently drops a requested setting.

## 5. Permissions

Pi member sessions run with `--no-approve`. The ACP bridge mirrors that policy
for tool calls: when the host requests `session/request_permission`, the bridge
selects an offered `allow_once` (then `allow_always`) option. If no allow option
exists it returns `cancelled`; it never invents an option ID.