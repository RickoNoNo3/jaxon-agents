import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, McpError, SubscribeRequestSchema, UnsubscribeRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { randomUUID } from "node:crypto";
import { fail, errorData } from "../ops/errors.ts";
import { APP_VERSION } from "../root.ts";
import { consoleInfoFrom, consoleUrl } from "../console/console-info.ts";
import type { OperationsCore } from "../ops/core.ts";
import { mcpRestrictedInput } from "../ops/catalog.ts";
import { separatePromise } from "../ops/promise-scope.ts";
import type { UpdateNotice } from "../release/update.ts";
import { MCP_CAPABILITIES, MCP_SERVER_NAME, promisedDiscovery, publicDiscovery, SERVER_INSTRUCTIONS } from "./mcp-discovery.ts";
import { blockedWarningLine, type BlockedTermWarning } from "../dispatch/blocked-terms.ts";
import { BlockedWarningObserver } from "../dispatch/blocked-observation.ts";
import { OBSERVATION_TRANSPORT_KEY, bridgedObservationRequest, observationTransportRequests } from "../ops/observation-request.ts";


const ok = (data: any, images: any[] = []) => ({
  content: [{ type: "text" as const, text: [JSON.stringify(data, null, 2),
    ...(data.warning === "Process not completed." ? [`warning: ${data.warning}`] : []),
    ...(data.blocked_term_warnings ?? []).map((warning: BlockedTermWarning) => blockedWarningLine(warning))].join("\n") },
    ...(typeof data.queue_notice === "string" ? [{ type: "text" as const, text: data.queue_notice }] : []), ...images],
  structuredContent: data,
});
const err = (e: unknown) => {
  const error = errorData(e);
  return { content: [{ type: "text" as const, text: JSON.stringify({ error }, null, 2) }], structuredContent: { error }, isError: true };
};

/** The agent front door: only operations marked public in the shared catalog. */
export { SERVER_INSTRUCTIONS };

export interface McpPromiseSurface {
  surface: ReturnType<OperationsCore["promiseSurface"]>;
  description: string;
  instructions: string;
}

export function createMcpServer(ops: OperationsCore, connectionSignal?: AbortSignal, availableUpdate?: () => UpdateNotice | undefined,
  bridge?: { caller: string; attachmentPrincipal?: string; release?: string; onInitialized: () => void }, authorization?: McpPromiseSurface) {
  const connection = randomUUID();
  const callerId = bridge?.caller ?? connection;
  const attachmentPrincipal = bridge?.attachmentPrincipal ?? randomUUID();
  const identity = { connection, principal: attachmentPrincipal };
  if (authorization && Buffer.byteLength(authorization.instructions, "utf8") > 4096) fail("INVALID_ARGUMENT");
  const blockedWarningObserver = new BlockedWarningObserver();
  const observationRequest = observationTransportRequests();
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
  const server = new McpServer({ name: MCP_SERVER_NAME, version: APP_VERSION }, {
    instructions: authorization?.instructions ?? SERVER_INSTRUCTIONS,
    capabilities: { ...MCP_CAPABILITIES, ...(bridge?.release ? { experimental: { "jaxon/bridge": { release: bridge.release } } } : {}) },
  });
  const { tools, resources: [{ name, uri, ...resource }], resourceTemplates: [{ name: templateName, uriTemplate, ...template }] } = authorization ? promisedDiscovery(authorization.description) : publicDiscovery();
  const names = new Set<string>(tools.map((tool) => tool.name));
  // Use the protocol handlers so raw arguments reach the shared validation/error schema.
  server.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.server.setRequestHandler(CallToolRequestSchema, async ({ params: request }, extra) => {
    try {
      const { name, arguments: params = {} } = request;
      if (!names.has(name)) fail("UNKNOWN_OPERATION", name);
      const schema = mcpRestrictedInput(name);
      if (schema) {
        const input = schema.safeParse(authorization ? separatePromise(name, params).params : params);
        if (!input.success) fail("INVALID_ARGUMENT", "", { issues: input.error.issues });
      }
      if (bridge && name === "service_status") ops.admission.assertOpen();
      const token = request._meta?.progressToken;
      const client = server.server.getClientVersion();
      const options = {
        dispatchClient: client ? { name: client.name, version: client.version } : undefined,
        callerId, attachmentPrincipal, blockedWarningObserver, trustedMaster: true,
        promiseConnectionSignal: connectionSignal,
        jaxonCaller: { identity, active: () => !(connectionSignal?.aborted ?? false) },
        observationRequestId: name === "session_read" || name === "session_list"
          ? (bridge && bridgedObservationRequest(callerId, request._meta?.[OBSERVATION_TRANSPORT_KEY])) ?? observationRequest(extra.requestId)
          : undefined,
        signal: connectionSignal ? AbortSignal.any([connectionSignal, extra.signal]) : extra.signal,
        progress: token === undefined ? undefined : (progress: number, summary: unknown) => {
          void extra.sendNotification({ method: "notifications/progress", params: {
            progressToken: token, progress, message: JSON.stringify(summary),
          } }).catch(() => {});
        },
      };
      if (name === "session_read") {
        if (authorization) separatePromise(name, params);
        const { result, images } = await ops.readSession(params, options);
        return ok(withUpdateNotice(name, result), images);
      }
      if (authorization) {
        const result = await authorization.surface.execute(identity, name, params, "master", options);
        if (name === "promise") return { content: [], structuredContent: result };
        return ok(withUpdateNotice(name, result));
      }
      return ok(withUpdateNotice(name, await ops.execute("agent", name, params, "master", options)));
    } catch (e) { return err(e); }
  });

  // jaxon://console: the master's reference entry to the local console (PLAN §20.2.2).
  // It carries no credentials; resources are not part of the 27-tool front door.
  const subscriptions = new Set<string>();
  const assertResourceAdmission = () => {
    if (!bridge) return;
    try { ops.admission.assertOpen(); }
    catch (error) {
      const data = errorData(error);
      throw new McpError(-32001, data.message, data);
    }
  };
  const consoleInfo = () => {
    assertResourceAdmission();
    return consoleInfoFrom(ops.serviceInfo?.() ?? { console_url: ops.connections.consoleUrl });
  };
  server.registerResource(name, uri, resource,
    (uri) => ({ contents: [{ uri: uri.href, mimeType: resource.mimeType, text: JSON.stringify(consoleInfo(), null, 2) }] }));
  server.registerResource(templateName, new ResourceTemplate(uriTemplate, { list: undefined }), template, (uri, variables) => {
    const info = consoleInfo();
    const station = String(variables.station ?? "");
    return { contents: [{ uri: uri.href, mimeType: "application/json",
      text: JSON.stringify({ ...info, station, station_url: consoleUrl(info, "/stations/" + encodeURIComponent(station)) }, null, 2) }] };
  });
  server.server.setRequestHandler(SubscribeRequestSchema, async ({ params }) => { assertResourceAdmission(); subscriptions.add(params.uri); return {}; });
  server.server.setRequestHandler(UnsubscribeRequestSchema, async ({ params }) => { assertResourceAdmission(); subscriptions.delete(params.uri); return {}; });
  // Older stdio bridges and direct clients still rely on the server-side initial notice.
  server.server.oninitialized = bridge?.onInitialized ?? (() => {
    const send = (action: Promise<void>) => { void action.catch(() => {}); };
    send(server.server.sendToolListChanged());
    send(server.server.sendResourceListChanged());
    for (const uri of subscriptions) send(server.server.sendResourceUpdated({ uri }));
  });
  return server;
}
