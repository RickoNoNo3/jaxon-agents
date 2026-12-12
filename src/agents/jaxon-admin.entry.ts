import { stationModes, cuePermissions, coordinationPriorities, dispatchBoundaries, agentActivities } from "../stations/coordination.ts";
import { adminScope } from "./admin-scope.ts";
import { platform } from "../platform/index.ts";
import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import { sessionSwitchValues } from "./session-switch.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { computeFingerprint } from "../daemon/fingerprint.ts";
import { ipcHeader } from "../platform/ipc.ts";
import { RELEASE, STATE } from "../root.ts";

// Old daemons only check client fingerprints on MCP connections.
function probeDaemonFingerprint(): string | undefined {
  const socketPath = process.env.MCP_DAEMON_SOCKET;
  if (!socketPath || RELEASE) return;
  try {
    const fingerprint = computeFingerprint();
    if (!fingerprint) return;
    const socket = platform.connectIpc(socketPath);
    const timeout = setTimeout(() => socket.destroy(), 1_000).unref();
    socket.once("connect", async () => {
      try { socket.end(JSON.stringify(await ipcHeader(socket, STATE, { type: "mcp", fingerprint })) + "\n"); }
      catch { socket.destroy(); }
    });
    socket.once("error", () => socket.destroy());
    socket.once("close", () => clearTimeout(timeout));
    return fingerprint;
  } catch {
    // The probe is best effort; never prevent JaXon from using the control channel.
  }
}

// Kept separate to make the wire result explicit and avoid exposing any credential APIs.
async function operation(op: string, params: Record<string, unknown>, fingerprint?: string) {
  const socketPath = process.env.MCP_DAEMON_SOCKET!;
  return await new Promise<any>((resolve, reject) => {
    const socket = platform.connectIpc(socketPath);
    const id = randomUUID();
    const timer = setTimeout(() => { socket.destroy(); reject(new Error("DAEMON_CONTROL_TIMEOUT")); }, 65_000);
    let buffer = "";
    socket.on("connect", async () => {
      try {
        const header = await ipcHeader(socket, STATE, { type: "control", identity: "jaxon", fingerprint,
          session_id: process.env.MCP_SESSION_ID, instance_id: process.env.MCP_INSTANCE_ID, jaxon_token: process.env.MCP_JAXON_ADMIN_TOKEN });
        socket.on("data", onData);
        socket.write(JSON.stringify(header) + "\n" + JSON.stringify({ id, op, params }) + "\n");
      } catch (error) { clearTimeout(timer); socket.destroy(); reject(error); }
    });
    socket.setEncoding("utf8");
    const onData = (chunk: string) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      clearTimeout(timer);
      socket.destroy();
      try {
        const response = JSON.parse(buffer.slice(0, end));
        if (response.error) reject(new Error(`${response.error.code}: ${response.error.message}`));
        else resolve(response.result);
      } catch (e) { reject(e); }
    };
    socket.on("error", (e) => { clearTimeout(timer); reject(e); });
    socket.on("end", () => { clearTimeout(timer); reject(new Error("DAEMON_CONTROL_DISCONNECTED")); });
  });
}

export default function jaxonAdmin(pi: ExtensionAPI) {
  const fingerprint = probeDaemonFingerprint();
  pi.on("before_agent_start", async event => ({ systemPrompt: event.systemPrompt + "\n\n" + adminScope }));

  const Patch = Type.Record(Type.String(), Type.Union([Type.String(), Type.Null()]));
  const tool = (name: string, description: string, parameters: any, op = name) =>
    pi.registerTool({
      name, label: name, description, parameters,
      async execute(_id: string, params: any) {
        const result = await operation(op, params, fingerprint);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: {} };
      },
    } as any);

  const session_switch = Type.Optional(Type.Union([...sessionSwitchValues.map(value => Type.Literal(value)), Type.Null()],
    { description: "How much context redundancy this role tolerates. Null clears it to Balanced. Not applicable to JaXon." }));
  tool("agent_list", "List presets with connections and readiness.", Type.Object({}));
  tool("agent_get", "Get a preset's redacted files, revisions and readiness.", Type.Object({ name: Type.String() }));
  tool("agent_create", "Create a preset. A connection is optional but required before it can become ready.", Type.Object({
    name: Type.String(), description: Type.String(), provider: Type.Optional(Type.String()), model: Type.Optional(Type.String()),
    connection: Type.Optional(Type.Union([Type.String(), Type.Null()])), thinking: Type.Optional(Type.String()),
    tools: Type.Optional(Type.Array(Type.String())), instructions: Type.Optional(Type.String()), files: Type.Optional(Patch), session_switch,
  }));
  tool("agent_duplicate", "Duplicate a preset with optional overrides. Shared model auth is reused; MCP auth is not copied.", Type.Object({
    source: Type.String(), name: Type.String(), description: Type.Optional(Type.String()), from_revision: Type.Optional(Type.String()),
    instructions: Type.Optional(Type.String()), tools: Type.Optional(Type.Array(Type.String())), thinking: Type.Optional(Type.String()),
    model: Type.Optional(Type.String()), connection: Type.Optional(Type.Union([Type.String(), Type.Null()])), patch: Type.Optional(Patch), session_switch,
  }));
  tool("agent_update", "Publish a revision, change description/connection, or roll back from_revision. apply_to_sessions pushes the revision's source to live sessions; source_revision applies an existing revision's source.", Type.Object({
    name: Type.String(), patch: Type.Optional(Patch), description: Type.Optional(Type.String()),
    connection: Type.Optional(Type.Union([Type.String(), Type.Null()])), from_revision: Type.Optional(Type.String()), expected_rev: Type.Optional(Type.String()), session_switch,
    apply_to_sessions: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("none"), Type.Array(Type.String())],
      { description: "Which live sessions of this preset take the new source (global scope: all targets standalone sessions only; Station scope: explicit Station session_ids or none/[]). Defaults to all when the revision's source fields change, otherwise none." })),
    source_revision: Type.Optional(Type.String({ description: "Apply an existing revision's source to the selected sessions without publishing a revision." })),
  }));
  tool("agent_delete", "Delete a non-JaXon preset.", Type.Object({ name: Type.String(), expected_rev: Type.Optional(Type.String()) }));
  tool("agent_test", "Run or await a real Pi readiness test.", Type.Object({ name: Type.String(), wait_ms: Type.Optional(Type.Number()) }));
  tool("connection_list", "List sanitized connections; secrets are never returned.", Type.Object({}));
  const optText = Type.Optional(Type.String());
  const station = Type.String();
  const agents = Type.Array(Type.String());
  const literalUnion = (values: readonly string[]) => Type.Union(values.map(value => Type.Literal(value)));
  const mode = Type.Optional(literalUnion(stationModes));
  const coordination = Type.Optional(Type.Object({
    cue_hop_limit: Type.Optional(Type.Integer({ minimum: 0, maximum: 32 })),
    cue_permission: Type.Optional(literalUnion(cuePermissions)),
    coordination_priority: Type.Optional(literalUnion(coordinationPriorities)),
    dispatch_boundary: Type.Optional(literalUnion(dispatchBoundaries)),
    agent_activity: Type.Optional(literalUnion(agentActivities)),
  }, { additionalProperties: false }));
  tool("station_search", "Find Stations by name, ID, or keywords.", Type.Object({ query: optText }));
  tool("station_get", "Read shared Station rules, member presets, and revision history.", Type.Object({ station, revision: optText }));
  tool("station_create", "Create a Station with natural-language rules and a member roster.", Type.Object({
    name: Type.String(), description: Type.String(), station_md: Type.String(), agents, local_prompts: Type.Optional(Type.Record(Type.String(), Type.String())), mode, coordination,
  }));
  tool("station_duplicate", "Duplicate Station configuration without activating it or copying sessions. Optionally map roles and copy the master board.", Type.Object({
    source: Type.String(), name: Type.String(), description: optText, from_revision: optText, station_md: optText,
    agent_map: Type.Optional(Type.Record(Type.String(), Type.String())),
    include_boards: Type.Optional(Type.Union([Type.Literal("none"), Type.Literal("master"), Type.Literal("all")])), mode, coordination,
  }));
  tool("station_update", "Publish a new Station revision or restore a previous revision. Send only changed fields.", Type.Object({
    station, station_md: optText, description: optText, agents: Type.Optional(agents), local_prompts: Type.Optional(Patch), from_revision: optText, expected_rev: optText, coordination,
  }));
  tool("station_delete", "Delete a Station only if no member sessions are open.", Type.Object({ station, expected_rev: optText }));
}
