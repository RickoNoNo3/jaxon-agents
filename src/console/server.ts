import { businessDirectory } from "../release/opening-state.ts";
import { DATA_ROOT } from "../root.ts";
import { consoleJaXonCaller } from "../ops/promise.ts";
import { getPresetRedacted, JAXON, listMcpServers, listPresets } from "../agents/directory-store.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import * as http from "node:http";
import { pipeline } from "node:stream/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { OperationsCore } from "../ops/core.ts";
import { errorData, fail } from "../ops/errors.ts";
import { APP_JS, JAXON_LOGO_URL, STYLE_CSS } from "./assets.ts";
import { CHAT_JS } from "./chat-library.ts";
import {
  agentDetailPage, agentResourceRegions, agentsPage, connectionsPage, dashboardContent, dashboardPage, flowLiveRegions, flowPage, layout,
  sessionDetailPage, sessionHistoryContent, sessionsPage, simplePage,
} from "./pages.ts";
import { usagePage } from "./usage-page.ts";
import { parseUsageQuery } from "./usage-range.ts";
import { STATE, errorPage, sanitize, secretValues } from "./util.ts";
import {
  hasRosterControls, matchesStationStatus, stationDetailPage, stationLiveRegions, stationRevisionPage, stationsPage, stationStatusFilter, stationView,
  type StationSummary,
} from "./station-pages.ts";
import { PAGE_SIZE, PageQuery } from "./pagination.ts";
import { setBlockedTerms } from "../dispatch/settings.ts";
import { dispatchSettingsPage, setActivitySettings } from "./dispatch-settings.ts";
import { clerkSettingsCard } from "./clerk-settings.ts";
import { resolveClerk, setClerkConfig } from "../clerk/runtime.ts";
import { continuityGate, continuityLedger, setContinuityGate } from "../sessions/continuity.ts";
import { withArchiveReads } from "../sessions/archive.ts";
import { nativeModelCatalog } from "../native-cli/model-catalog.ts";
import { decideRetryCapability, listRetryCapabilities, probeRegisteredRetryCapability } from "../readiness/retry-capability.ts";

const JSON_LIMIT = 2 * 1024 * 1024;
const MCP_JSON_LIMIT = 4 * 1024 * 1024;
const SESSION_JSON_LIMIT = 88 * 1024 * 1024;
const attachmentOperations = new Set(["session_start", "session_send", "session_duplicate"]);

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".gif": "image/gif",
};

const ALLOWED_OPERATIONS = new Set([
  "session_start", "session_duplicate", "session_read", "session_send", "session_reply", "session_interrupt", "session_close", "session_list",
  "ask_jaxon", "agent_list", "agent_get", "agent_create", "agent_duplicate", "agent_update", "agent_delete", "agent_test",
  "connection_list", "service_status", "dispatch_settings", "blocked_terms_settings", "clerk_settings", "activity_settings", "continuity_settings", "connection_create", "connection_relogin", "connection_test", "connection_delete",
  "connection_rename", "connection_detect", "connection_update", "connection_confirm_terms", "native_model_catalog_refresh", "login_cancel", "agent_resources", "agent_resource_clone", "mcp_server_update", "mcp_auth_set", "session_screen", "usage_summary",
  "login_flow_get", "login_flow_respond", "station_search", "station_get", "station_create", "station_duplicate", "station_update", "station_delete",
  "board_read", "board_write", "board_clear",
  "retry_capability_list", "retry_capability_decide", "retry_capability_probe",
]);

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

function send(response: ServerResponse, status: number, body = "", headers: Record<string, string> = {}) {
  if (response.headersSent) return;
  response.writeHead(status, { ...SECURITY_HEADERS, "Cache-Control": "no-store", ...headers });
  response.end(body);
}

function sendJson(response: ServerResponse, status: number, value: unknown) {
  send(response, status, JSON.stringify(value), { "Content-Type": "application/json; charset=utf-8" });
}

function sendHtml(response: ServerResponse, status: number, body: string) {
  send(response, status, body, { "Content-Type": "text/html; charset=utf-8" });
}

function decodeSegment(value: string) {
  const decoded = decodeURIComponent(value);
  if (!decoded || decoded.includes("/") || decoded.includes("\\") || decoded.includes("\0")) throw new Error("Invalid path segment");
  return decoded;
}

async function readBody(request: IncomingMessage): Promise<{ text: string; bytes: number }> {
  const declared = Number(request.headers["content-length"] ?? 0);
  if (declared > SESSION_JSON_LIMIT) {
    request.resume();
    throw Object.assign(new Error("JSON body is too large"), { status: 413 });
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  let tooLarge = false;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > SESSION_JSON_LIMIT) { tooLarge = true; break; }
    chunks.push(buffer);
  }
  if (tooLarge) {
    request.resume();
    throw Object.assign(new Error("JSON body is too large"), { status: 413 });
  }
  return { text: Buffer.concat(chunks).toString("utf8"), bytes };
}

export class WebConsole {
  private readonly server: http.Server;
  ops!: OperationsCore;
  private readonly logo: string;
  private port: number;

  constructor(ops?: OperationsCore) {
    if (ops) this.ops = ops;
    // Keep the served asset with this release while a new dist is staged and published.
    this.logo = fs.readFileSync(new URL("./jaxon-logo.svg", import.meta.url), "utf8");
    this.port = 7391;
    this.server = http.createServer((request, response) => {
      if (!this.ops) { sendHtml(response, 503, simplePage("JaXon is starting", "Please retry shortly.")); return; }
      this.handle(request, response).catch((error) => {
        if (response.headersSent) { response.destroy(); return; }
        const status = typeof error?.status === "number" ? error.status : 500;
        const message = status === 500 ? "The console could not complete this request." : String(error.message ?? error);
        if (request.url?.startsWith("/api/")) sendJson(response, status, { ok: false, error: { code: status === 500 ? "INTERNAL_ERROR" : "BAD_REQUEST", message: status === 500 ? "Internal console error" : message } });
        else sendHtml(response, status, simplePage("Console error", message));
      });
    });
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async listen(preferredPort = 7391): Promise<number> {
    if (!Number.isInteger(preferredPort) || preferredPort < 1 || preferredPort > 65535) throw new Error("Invalid console port");
    for (let port = preferredPort; port <= 65535; port++) {
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (error: NodeJS.ErrnoException) => reject(error);
          this.server.once("error", onError);
          this.server.listen(port, "127.0.0.1", () => {
            this.server.off("error", onError);
            resolve();
          });
        });
        this.port = port;
        return port;
      } catch (error: any) {
        if (error?.code !== "EADDRINUSE") throw error;
      }
    }
    throw new Error("No available loopback console port");
  }

  close() {
    this.server.close();
    this.server.closeAllConnections();
  }

  private validSource(request: IncomingMessage) {
    const host = request.headers.host;
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return false;
    const origin = request.headers.origin;
    if (origin !== undefined) {
      if (typeof origin !== "string") return false;
      try {
        const parsed = new URL(origin);
        if (parsed.origin !== `http://${host}`) return false;
      } catch { return false; }
    }
    return true;
  }

  private async execute(name: string, params: any, signal?: AbortSignal, consoleBrowser = false) {
    // This operation exists only behind the loopback, same-origin human console.
    // It is deliberately absent from OperationsCore and every agent tool registry.
    if (name === "clerk_settings") return sanitize({ clerk: setClerkConfig(params) });
    if (name === "activity_settings") return setActivitySettings(params);
    if (name === "native_model_catalog_refresh") {
      await nativeModelCatalog.refresh();
      return { harnesses: nativeModelCatalog.models(), status: nativeModelCatalog.status() };
    }
    if (name === "dispatch_settings") fail("INVALID_ARGUMENT", "global_dispatch_removed", { reason: "global_dispatch_removed" });
    if (name === "blocked_terms_settings") return { blocked_terms: setBlockedTerms(params?.blocked_terms) };
    if (name === "continuity_settings") return sanitize({ continuity_gate: setContinuityGate(params?.gate, "human_console") });
    if (name === "retry_capability_list") return { capabilities: listRetryCapabilities() };
    if (name === "retry_capability_decide" || name === "retry_capability_probe") {
      if (!consoleBrowser) fail("OP_NOT_ALLOWED");
      const decide = name === "retry_capability_decide";
      if (typeof params?.fingerprint !== "string" || Object.keys(params).some(key => key !== "fingerprint" && !(decide && key === "decision")))
        fail("INVALID_ARGUMENT");
      const supervisor = this.ops.supervisor;
      function* runtimeSources() {
        try { yield resolveClerk(false).retrySource; }
        catch { /* A source with no current Clerk binding cannot match. */ }
        yield* supervisor.retryCapabilitySources();
      }
      return withArchiveReads(async () => ({ capability: decide
        ? decideRetryCapability(params.fingerprint, params.decision, runtimeSources)
        : await probeRegisteredRetryCapability(params.fingerprint, runtimeSources) }));
    }
    const result = await this.ops.execute("human", name, params, "human", { signal, consoleBrowser, jaxonCaller: name === "ask_jaxon" ? consoleJaXonCaller : undefined });
    return sanitize(result, secretValues(name, params));
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    if (!this.validSource(request)) {
      send(response, 403, "Forbidden: invalid Host or Origin", { "Content-Type": "text/plain; charset=utf-8" });
      return;
    }
    let url: URL;
    try {
      url = new URL(request.url ?? "/", `http://${request.headers.host}`);
      if (url.host !== request.headers.host || url.protocol !== "http:") throw new Error("Invalid request URL");
    } catch {
      send(response, 400, "Bad request URL", { "Content-Type": "text/plain; charset=utf-8" });
      return;
    }
    const method = request.method ?? "GET";
    const pathname = url.pathname;

    if (method === "GET" && pathname === "/assets/style.css") {
      send(response, 200, STYLE_CSS, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "private, max-age=60" });
      return;
    }
    if (method === "GET" && pathname === "/assets/app.js") {
      send(response, 200, APP_JS, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "private, max-age=60" });
      return;
    }
    if (method === "GET" && pathname === "/assets/jaxon-chat.js") {
      send(response, 200, CHAT_JS, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "private, max-age=60" });
      return;
    }
    if (method === "GET" && pathname === JAXON_LOGO_URL) {
      send(response, 200, this.logo, { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "private, max-age=60" });
      return;
    }
    if (method === "GET" && pathname === "/favicon.ico") { send(response, 204); return; }

    if (pathname === "/api/diagnostics/agent-latency") {
      if (method !== "GET") { sendJson(response, 405, { error: { code: "METHOD_NOT_ALLOWED" } }); return; }
      sendJson(response, 200, await this.ops.executions.snapshot());
      return;
    }

    if (pathname === "/api/overview/activity") {
      if (method !== "GET") { sendJson(response, 405, { error: { code: "METHOD_NOT_ALLOWED" } }); return; }
      const abort = new AbortController();
      const closed = () => abort.abort();
      response.once("close", closed);
      try {
        const result = await this.ops.activityGraph.overview(url.searchParams.get("window") ?? "10m",
          url.searchParams.get("since") ?? undefined, Number(url.searchParams.get("wait_ms") ?? 0), abort.signal);
        sendJson(response, 200, sanitize(result));
      } catch (error) {
        const data = errorData(error);
        sendJson(response, data.code === "INVALID_WINDOW" ? 400 : 500, { error: data });
      } finally { response.off("close", closed); }
      return;
    }

    const activityMatch = pathname.match(/^\/api\/stations\/([^/]+)\/activity$/);
    if (activityMatch) {
      if (method !== "GET") { sendJson(response, 405, { error: { code: "METHOD_NOT_ALLOWED" } }); return; }
      const abort = new AbortController();
      const closed = () => abort.abort();
      response.once("close", closed);
      try {
        const snapshot = await this.ops.activityGraph.snapshot(decodeSegment(activityMatch[1]!), url.searchParams.get("window") ?? "10m",
          url.searchParams.get("since") ?? undefined, Number(url.searchParams.get("wait_ms") ?? 0), abort.signal);
        sendJson(response, 200, sanitize(snapshot));
      } catch (error) {
        const data = errorData(error);
        sendJson(response, data.code === "STATION_NOT_FOUND" ? 404 : data.code === "INVALID_WINDOW" ? 400 : 500, { error: data });
      } finally { response.off("close", closed); }
      return;
    }

    if (pathname === "/api/op") {
      await this.handleOperation(request, response);
      return;
    }
    if (method === "GET" && pathname === "/api/native-model-catalog") {
      await nativeModelCatalog.pageCheck();
      sendJson(response, 200, { harnesses: nativeModelCatalog.models(), status: nativeModelCatalog.status() });
      return;
    }
    if (method !== "GET") {
      send(response, 405, "Method not allowed", { "Content-Type": "text/plain; charset=utf-8", "Allow": "GET, POST" });
      return;
    }
    const pages = new PageQuery(url.searchParams);
    const view = url.searchParams.get("view") ?? "";
    if (pathname === "/events") {
      this.dashboardEvents(response, pages);
      return;
    }
    const flowEvents = pathname.match(/^\/flows\/([^/]+)\/events$/);
    if (flowEvents) {
      this.loginFlowEvents(response, decodeSegment(flowEvents[1]!), pages);
      return;
    }
    const stationEvents = pathname.match(/^\/stations\/([^/]+)\/events$/);
    if (stationEvents) {
      this.stationEvents(response, decodeSegment(stationEvents[1]!), pages, stationView(view));
      return;
    }
    if (pathname === "/artifacts") {
      await withArchiveReads(() => this.artifact(response, url.searchParams.get("session"), url.searchParams.get("path")));
      return;
    }

    try {
      if (pathname === "/settings") {
        sendHtml(response, 200, dispatchSettingsPage(pages, {
          gate: continuityGate(),
        }, clerkSettingsCard(this.ops.connections.listPi(), "Model"), listRetryCapabilities()));
        return;
      }
      if (pathname === "/") {
        if (this.ops.admission.closed) {
          const service = await this.execute("service_status", {});
          sendHtml(response, 200, dashboardPage({ service, agents: [], sessions: [] }, pages));
          return;
        }
        const [service, agentResult, sessionResult] = await Promise.all([
          this.execute("service_status", {}), this.execute("agent_list", {}), this.execute("session_list", {}),
        ]);
        sendHtml(response, 200, dashboardPage({ service, agents: agentResult?.agents ?? [], sessions: sessionResult?.sessions ?? [] }, pages));
        return;
      }
      if (pathname === "/connections") {
        void nativeModelCatalog.pageCheck();
        const result = await this.execute("connection_list", {});
        const resultId = url.searchParams.get("result");
        let flow;
        if (resultId && /^flow_[a-f0-9]+$/.test(resultId)) {
          try { flow = await this.execute("login_flow_get", { flow_id: resultId }); }
          catch (e) { if (errorData(e).code !== "LOGIN_FLOW_NOT_FOUND") throw e; }
        }
        const focus = url.searchParams.get("connection");
        const index = focus ? result?.connections?.findIndex((c: { connection_id: string }) => c.connection_id === focus) ?? -1 : -1;
        const targetPage = index < 0 ? null : 1 + Math.floor(index / PAGE_SIZE);
        if (targetPage !== null && !url.searchParams.has("page")) url.searchParams.set("page", String(targetPage));
        sendHtml(response, 200, connectionsPage(result?.connections ?? [], new PageQuery(url.searchParams), flow,
          !!resultId || url.searchParams.has("callback"), focus));
        return;
      }
      if (pathname === "/agents") {
        const connectionResult = await this.execute("connection_list", {});
        const agents = view === "new" ? [] : this.ops.consoleAgentList();
        sendHtml(response, 200, agentsPage(agents, connectionResult?.connections ?? [], pages, url.searchParams, view));
        return;
      }
      const cloneSource = url.searchParams.get("clone") === "1" ? (url.searchParams.get("source") ?? "") : "";
      const resourceMatch = pathname.match(/^\/agents\/([^/]+)\/resources$/);
      if (resourceMatch) {
        const resources = await this.execute("agent_resources", { name: decodeSegment(resourceMatch[1]!), source: cloneSource || undefined });
        const { directory, revision, source_revision } = resources;
        sendJson(response, 200, { directory, revision, source_revision, regions: agentResourceRegions(resources, pages, cloneSource) });
        return;
      }
      const agentMatch = pathname.match(/^\/agents\/([^/]+)$/);
      if (agentMatch) {
        const name = decodeSegment(agentMatch[1]!);
        if (view === "access") {
          const agent = getPresetRedacted(name, false);
          const clone = url.searchParams.get("clone") === "1";
          const model = { ...agent, readiness: this.ops.readiness.status(name), clone_view: clone, clone_source: cloneSource,
            resources: await this.execute("agent_resources", { name, source: cloneSource || undefined }),
            mcp_servers: clone ? [] : listMcpServers(name, agent.revision) };
          sendHtml(response, 200, agentDetailPage(model, [], pages, view));
          return;
        }
        const [agent, connectionResult, sessionResult] = await Promise.all([
          this.execute("agent_get", { name }), this.execute("connection_list", {}), this.execute("session_list", { agent: name }),
        ]);
        const sessions = (sessionResult?.sessions ?? []).filter((session: any) => session.status !== "closed");
        sendHtml(response, 200, agentDetailPage(agent, connectionResult?.connections ?? [], pages, view, url.searchParams.get("duplicate") === "1", sessions));
        return;
      }
      if (pathname === "/stations") {
        const query = url.searchParams.get("query") ?? "";
        const status = stationStatusFilter(url.searchParams.get("status") ?? "");
        const agent = url.searchParams.get("agent") ?? "";
        const [{ stations }, { agents }] = await Promise.all([
          this.execute("station_search", { query }), this.execute("agent_list", {}),
        ]);
        const names = [...agents.map((a: { name: string }) => a.name), ...stations.flatMap((s: StationSummary) => s.agents)];
        const filtered = stations.filter((s: StationSummary) => (!agent || s.agents.includes(agent)) && matchesStationStatus(s, status));
        sendHtml(response, 200, stationsPage(filtered, names, { query, status, agent }, pages, view === "new"));
        return;
      }
      const stationMatch = pathname.match(/^\/stations\/([^/]+)$/);
      if (stationMatch) {
        const revision = url.searchParams.get("revision") ?? undefined;
        const station = await this.execute("station_get", { station: decodeSegment(stationMatch[1]!), revision });
        if (revision) sendHtml(response, 200, stationRevisionPage(station, pages));
        else {
          const selected = stationView(view);
          const { members, boards, presetNames } = await this.stationCollections(station.station_id, selected);
          sendHtml(response, 200, stationDetailPage(station, members, boards, pages, selected, presetNames, url.searchParams.get("duplicate") === "1"));
        }
        return;
      }
      if (pathname === "/sessions") {
        const filters = Object.fromEntries(["agent", "status", "task_id", "station"].map((key) => [key, url.searchParams.get(key) || undefined]).filter(([, value]) => value !== undefined));
        const [sessionResult, agentResult] = await Promise.all([this.execute("session_list", filters), this.execute("agent_list", {})]);
        const historyAgents = view === "new" ? [] : this.ops.supervisor.sessionAgentNames();
        sendHtml(response, 200, sessionsPage(sessionResult?.sessions ?? [], agentResult?.agents ?? [], pages, filters, view, historyAgents));
        return;
      }
      const thinkingMatch = pathname.match(/^\/sessions\/([^/]+)\/thinking(?:\/(events))?$/);
      if (thinkingMatch) {
        const id = decodeSegment(thinkingMatch[1]!);
        if (thinkingMatch[2]) {
          const ids = [...new Set([id, ...url.searchParams.getAll("also")])];
          if (ids.length > 8 || ids.some(id => !/^ses_[a-f0-9]{12}$/.test(id))) {
            sendJson(response, 400, { error: { code: "INVALID_ARGUMENT" } });
            return;
          }
          this.thinkingEvents(response, ids);
        } else sendJson(response, 200, this.thinkingFrame(this.ops.supervisor.consoleThinking(id)));
        return;
      }
      const sessionMatch = pathname.match(/^\/sessions\/([^/]+)(?:\/(live|history))?$/);
      if (sessionMatch) {
        const id = decodeSegment(sessionMatch[1]!);
        const view = sessionMatch[2];
        const language = /^zh(?:[-,;]|$)/i.test(request.headers["accept-language"]?.trim() ?? "") ? "zh-CN" : "en";
        const turn = view !== "live" ? url.searchParams.get("turn") : null;
        const atLeaf = turn ? this.ops.consoleCueTurnLeaf(id, turn) ?? undefined : undefined;
        if (view === "history") {
          const before = url.searchParams.get("before");
          if (!before) {
            sendJson(response, 400, { error: { code: "INVALID_ARGUMENT", message: "A history anchor is required." } });
            return;
          }
          const { history, history_before, history_reset } = sanitize(this.ops.consoleSessionHistoryBefore(id, before, atLeaf));
          sendJson(response, 200, { conversation: sessionHistoryContent(id, history, language), before: history_before, reset: history_reset });
          return;
        }
        const after = view === "live" ? url.searchParams.get("after") ?? undefined : undefined;
        const screenPromise = this.execute("session_screen", { session_id: id }).catch(() => ({ screen: "", alive: false }));
        const [read, screen] = await Promise.all([
          this.ops.consoleSessionRead(id, after, atLeaf).then(data => sanitize(data)), screenPromise,
        ]);
        if (view === "live") {
          const { history, ...state } = read;
          sendJson(response, 200, { read: state, screen, topic: this.ops.activityGraph.boardTopic(id) ?? null,
            conversation: sessionHistoryContent(id, history, language) });
        } else {
          const meta = this.ops.supervisor.sessions.get(id)?.meta;
          const duplicate = meta?.agent === "JaXon" ? undefined : { open: url.searchParams.get("duplicate") === "1",
            history: this.ops.supervisor.duplicationEstimate(id) };
          sendHtml(response, 200, sessionDetailPage(id, read, screen, meta?.agent === "JaXon", language, atLeaf ? turn! : undefined, duplicate, pages));
        }
        return;
      }
      const flowMatch = pathname.match(/^\/flows\/([^/]+)$/);
      if (flowMatch) {
        const id = decodeSegment(flowMatch[1]!);
        let flow;
        try { flow = await this.execute("login_flow_get", { flow_id: id }); }
        catch (e) { if (errorData(e).code !== "LOGIN_FLOW_NOT_FOUND") throw e; }
        if (!flow || flow.status !== "running") {
          send(response, 303, "", { Location: "/connections?result=" + encodeURIComponent(id) });
          return;
        }
        sendHtml(response, 200, flowPage(flow, pages));
        return;
      }
      if (pathname === "/usage") {
        const { query, bounds } = parseUsageQuery(url.searchParams);
        sendHtml(response, 200, usagePage(this.ops.consoleUsage(bounds), bounds, query, pages));
        return;
      }
      sendHtml(response, 404, simplePage("Not found", "The requested console page does not exist."));
    } catch (error) {
      const data = sanitize(errorData(error));
      const rendered = errorPage(`${data.code ?? "ERROR"}: ${data.message ?? "Operation failed"}`,
        ["STATION_NOT_FOUND", "REVISION_NOT_FOUND"].includes(data.code) ? 404 : 500);
      sendHtml(response, rendered.status, layout("Operation failed", rendered.body));
    }
  }

  private async handleOperation(request: IncomingMessage, response: ServerResponse) {
    if (request.method !== "POST") {
      sendJson(response, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "Use POST with a JSON body." } });
      return;
    }
    const contentType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
    if (contentType !== "application/json") {
      sendJson(response, 415, { ok: false, error: { code: "JSON_REQUIRED", message: "Content-Type must be application/json." } });
      return;
    }
    let operation = "";
    let params: any = {};
    try {
      const body = await readBody(request);
      let envelope: any;
      try { envelope = JSON.parse(body.text); } catch {
        sendJson(response, 400, { ok: false, error: { code: "INVALID_JSON", message: "The request body is not valid JSON." } });
        return;
      }
      if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) || typeof envelope.name !== "string") {
        sendJson(response, 400, { ok: false, error: { code: "INVALID_OPERATION", message: "Expected {name, params}." } });
        return;
      }
      operation = envelope.name;
      params = envelope.params ?? {};
      if (!params || typeof params !== "object" || Array.isArray(params)) {
        sendJson(response, 400, { ok: false, error: { code: "INVALID_ARGUMENT", message: "params must be a JSON object." } });
        return;
      }
      const limit = attachmentOperations.has(operation) && Array.isArray(params.attachments) ? SESSION_JSON_LIMIT
        : operation === "mcp_auth_set" ? MCP_JSON_LIMIT : JSON_LIMIT;
      if (body.bytes > limit) {
        sendJson(response, 413, { ok: false, error: { code: "BODY_TOO_LARGE", message: `This operation is limited to ${limit} bytes.` } });
        return;
      }
      if (!ALLOWED_OPERATIONS.has(operation) || Object.hasOwn(params, "user_mandates")) {
        sendJson(response, 403, { ok: false, error: { code: "OP_NOT_ALLOWED", message: "This operation is not available through the web API." } });
        return;
      }
      const abort = new AbortController();
      const closed = () => abort.abort();
      response.once("close", closed);
      try {
        // The Console treats same-origin browser traffic on its loopback listener as local UI traffic.
        const consoleBrowser = request.headers.origin === `http://${request.headers.host}` &&
          request.headers["sec-fetch-site"] === "same-origin" && request.headers["sec-fetch-dest"] === "empty";
        const result = await this.execute(operation, params, abort.signal, consoleBrowser);
        sendJson(response, 200, { ok: true, result });
      } finally { response.off("close", closed); }
    } catch (error) {
      const status = typeof (error as any)?.status === "number" ? (error as any).status : 0;
      const data = sanitize(errorData(error), operation ? secretValues(operation, params) : []);
      const httpStatus = status || (data.code === "INTERNAL_ERROR" ? 500 :
        ["BOARD_VERSION_CONFLICT", "REVISION_CONFLICT"].includes(data.code) ? 409 : 400);
      sendJson(response, httpStatus, { ok: false, error: data });
    }
  }

  private sseHeaders(response: ServerResponse) {
    response.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-store",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    });
    response.flushHeaders();
    response.write("retry: 3000\n\n");
  }

  private thinkingFrame(state: ReturnType<OperationsCore['supervisor']['consoleThinking']>) {
    return state ? { generation: `${state.instance_id}:${state.turn_id}`, seq: state.seq, blocks: state.blocks }
      : { generation: null, seq: 0, blocks: [] };
  }

  private thinkingEvents(response: ServerResponse, ids: string[]) {
    this.sseHeaders(response);
    const previous = new Map<string, { generation: string | null; seq: number; shape: string; positions: Map<string, number> }>();
    const queues = new Map<string, string>();
    let blocked = false;
    const write = (data: string) => {
      if (response.write(data)) return true;
      blocked = true;
      response.once("drain", () => { blocked = false; });
      return false;
    };
    const publish = () => {
      if (blocked || response.destroyed) return;
      for (const id of ids) {
        const queue = this.ops.supervisor.consoleQueueSignature(id);
        if (queues.get(id) !== queue) {
          queues.set(id, queue);
          if (!write(`event: session-queue\ndata: ${JSON.stringify(id)}\n\n`)) return;
        }
        let state: ReturnType<OperationsCore['supervisor']['consoleThinking']> = null;
        try { state = this.ops.supervisor.consoleThinking(id); } catch { /* One removed session must not affect the other subscribers. */ }
        const frame = this.thinkingFrame(state);
        const old = previous.get(id);
        const seq = old?.seq ?? 0;
        const shape = frame.blocks.map(b => b.watermark.thinking_block_id + (b.finalized ? '!' : '')).join(',');
        const watermarks = frame.blocks.map(block => block.watermark);
        const positions = new Map(watermarks.map(mark => [mark.thinking_block_id, mark.through_position]));
        const rollback = old?.generation === frame.generation && [...positions].some(([key, position]) => position < (old.positions.get(key) ?? 0));
        const events = state?.events.filter(event => event.seq > seq) ?? [];
        const reset = old?.generation !== frame.generation || seq > frame.seq || rollback ||
          (seq < frame.seq && events[0]?.seq !== seq + 1) || (seq === frame.seq && shape !== old?.shape);
        if (!reset && !events.length) continue;
        const payload = { session_id: id, generation: frame.generation, seq: frame.seq, reset, watermarks, events: reset ? (state?.events ?? []) : events };
        previous.set(id, {generation:frame.generation, seq:frame.seq, shape, positions});
        if (!write(`event: thinking\ndata: ${JSON.stringify(payload)}\n\n`)) return;
      }
    };
    const timer = setInterval(publish, 150).unref();
    const heartbeat = setInterval(() => { if (!blocked && !response.destroyed) write(": keep-alive\n\n"); }, 15_000).unref();
    response.once('close', () => { clearInterval(timer); clearInterval(heartbeat); });
    publish();
  }

  private dashboardEvents(response: ServerResponse, pages: PageQuery) {
    this.sseHeaders(response);
    let active = true;
    let running = false;
    const publish = async () => {
      if (!active || running) return;
      running = true;
      try {
        const [service, agents, sessions] = await Promise.all([
          this.execute("service_status", {}), this.execute("agent_list", {}), this.execute("session_list", {}),
        ]);
        const content = dashboardContent({ service, agents: agents?.agents ?? [], sessions: sessions?.sessions ?? [] }, pages);
        if (active) response.write(`event: snapshot\ndata: ${JSON.stringify({ content })}\n\n`);
      } catch (error) {
        if (active) response.write(`event: console_error\ndata: ${JSON.stringify(sanitize(errorData(error)))}\n\n`);
      } finally { running = false; }
    };
    const timer = setInterval(publish, 3000).unref();
    response.once("close", () => { active = false; clearInterval(timer); });
    void publish();
  }

  private async stationCollections(station: string, view: string) {
    const members = view === "members" || view === "overview" ? (await this.execute("session_list", { station })).sessions.filter((m: any) => m.status !== "closed") : [];
    if (members.length) {
      // Tier changes belong to a preset, so many events have no Station id.
      // Match that preset against this Station's effective role roster instead.
      const roster = new Set(this.ops.activity.roster(this.ops.stations.resolve(station)));
      if (continuityGate() === "on") {
        const loosened = new Set(continuityLedger.read(Date.now() - 10 * 60 * 1000)
          .filter(event => event.kind === "loosened_after_advice" && event.loosened_after_advice === true && roster.has(event.agent ?? ""))
          .map(event => event.agent));
        for (const member of members) if (loosened.has(member.agent)) member.loosened_after_advice = true;
      }
    }
    const boards = view === "boards" ? sanitize(this.ops.stationBoardSnapshot(station)) : [];
    const presetNames = hasRosterControls(view) || view === "settings" ? listPresets().map(({ name }) => name)
      .filter(name => name !== JAXON && name !== "master").sort((a, b) => a.localeCompare(b)) : [];
    return { members, boards, presetNames };
  }

  private stationEvents(response: ServerResponse, station: string, pages: PageQuery, view: string) {
    try { station = this.ops.stations.resolve(station).station_id; }
    catch (e) { sendJson(response, 404, { error: errorData(e) }); return; }
    this.sseHeaders(response);
    let closed = false, running = false, dirty = false;
    const publish = async () => {
      if (closed) return;
      if (running) { dirty = true; return; }
      running = true;
      try {
        const [details, { members, boards, presetNames }] = await Promise.all([
          this.execute("station_get", { station }), this.stationCollections(station, view),
        ]);
        const regions = stationLiveRegions(details, members, boards, pages, view, presetNames);
        if (!closed) response.write(`event: station\ndata: ${JSON.stringify(regions)}\n\n`);
      } catch (error) {
        if (!closed) response.write(`event: console_error\ndata: ${JSON.stringify(sanitize(errorData(error)))}\n\n`);
      } finally {
        running = false;
        if (dirty) { dirty = false; queueMicrotask(() => void publish()); }
      }
    };
    const unsubscribe = view === "boards" ? this.ops.activityGraph.onBoardActivity(station, () => queueMicrotask(() => void publish()))
      : this.ops.onStationChange((id) => { if (id === station) queueMicrotask(() => void publish()); });
    const heartbeat = setInterval(() => {
      if (closed) return;
      // Preset installs/deletions (including those by JaXon) don't emit Station events.
      if (view === "boards" || hasRosterControls(view)) void publish();
      else response.write(": keep-alive\n\n");
    }, 20_000).unref();
    response.once("close", () => { closed = true; unsubscribe(); clearInterval(heartbeat); });
    void publish();
  }

  private loginFlowEvents(response: ServerResponse, flowId: string, pages: PageQuery) {
    this.sseHeaders(response);
    let active = true;
    let running = false;
    const publish = async () => {
      if (!active || running) return;
      running = true;
      try {
        const flow = await this.execute("login_flow_get", { flow_id: flowId });
        const snapshot = { status: flow.status, hasPrompts: !!flow.prompts?.length, regions: flowLiveRegions(flow, pages) };
        if (active) response.write(`event: flow\ndata: ${JSON.stringify(snapshot)}\n\n`);
        if (flow?.status && flow.status !== "running") {
          active = false;
          clearInterval(timer);
          response.end();
        }
      } catch (error) {
        if (active) response.write(`event: console_error\ndata: ${JSON.stringify(sanitize(errorData(error)))}\n\n`);
      } finally { running = false; }
    };
    const timer = setInterval(publish, 1000).unref();
    response.once("close", () => { active = false; clearInterval(timer); });
    void publish();
  }

  private async artifact(response: ServerResponse, sessionId: string | null, requestedPath: string | null) {
    if (!sessionId || !/^[A-Za-z0-9_-]+$/.test(sessionId) || !requestedPath || requestedPath.length > 32768) {
      send(response, 400, "Invalid artifact request", { "Content-Type": "text/plain; charset=utf-8" });
      return;
    }
    try {
      const original = path.join(businessDirectory(DATA_ROOT, "sessions"), sessionId, "artifacts");
      const relative = path.relative(original, path.resolve(original, requestedPath));
      if (!relative || path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)) {
        send(response, 403, "Artifact path is outside this session", { "Content-Type": "text/plain; charset=utf-8" });
        return;
      }
      const file = this.ops.supervisor.storedFile(sessionId, `artifacts/${relative.split(path.sep).join("/")}`);
      const existing = fs.lstatSync(file, { throwIfNoEntry: false });
      const real = existing?.isFile() ? fs.realpathSync(file) : undefined;
      const root = real ? fs.realpathSync(path.resolve(file, ...relative.split(path.sep).map(() => ".."))) : undefined;
      if (real && root && !real.startsWith(root + path.sep)) {
        send(response, 403, "Artifact path is outside this session", { "Content-Type": "text/plain; charset=utf-8" });
        return;
      }
      const data = real ? undefined : this.ops.supervisor.archivedImage(sessionId, relative);
      const mime = MIME[path.extname(relative).toLowerCase()];
      if ((!real && !data) || !mime) {
        send(response, 404, "Image artifact not found", { "Content-Type": "text/plain; charset=utf-8" });
        return;
      }
      response.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Type": mime,
        "Content-Length": String(data?.length ?? existing?.size),
        "Content-Disposition": "inline",
        "Cache-Control": "private, max-age=60",
      });
      if (real) await pipeline(fs.createReadStream(real), response);
      else response.end(data);
    } catch {
      if (response.headersSent) response.destroy();
      else send(response, 404, "Image artifact not found", { "Content-Type": "text/plain; charset=utf-8" });
    }
  }
}

export default WebConsole;
