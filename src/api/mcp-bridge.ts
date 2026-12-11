import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { ZodError } from "zod";
import {
  CallToolRequestSchema, CancelledNotificationSchema, ClientRequestSchema, InitializeRequestSchema, InitializeResultSchema,
  isInitializedNotification, JSONRPCNotificationSchema, JSONRPCRequestSchema, LATEST_PROTOCOL_VERSION,
  ReadResourceResultSchema, SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/sdk/types.js";
import { APP_VERSION, CODE_ROOT, DATA_ROOT, RELEASE } from "../root.ts";
import { readCurrent } from "../launcher.ts";
import { probeMcpDaemon } from "../daemon/client.ts";
import { pending } from "../release/store.ts";
import { MCP_CAPABILITIES, MCP_SERVER_NAME, publicPromiseContract, SERVER_INSTRUCTIONS } from "./mcp-discovery.ts";
import { BackendRpcError, BackendWire, snapshot, type Discovery, type RpcId, type WireNotification, type WireResponse } from "./mcp-bridge-wire.ts";
import { lostRequest, unavailable, type Outage } from "./mcp-bridge-errors.ts";
import { mcpBackendUrl } from "./mcp-backend-url.ts";
import { SupervisionGuard, type SupervisionAdmission } from "./supervision-guard.ts";
import { OBSERVATION_TRANSPORT_KEY, observationTransportRequests } from "../ops/observation-request.ts";

import { promiseRequired } from "../ops/promise.ts";
import { operationDefs } from "../ops/catalog.ts";

function promiseContract(discovery: Discovery): "legacy" | "required" | "invalid" {
  const tools = discovery.tools as { name: string; promise_requirement?: string; inputSchema?: { required?: string[]; properties?: Record<string, { type?: string }> } }[];
  if (!tools.some(tool => tool.name === "promise" || tool.promise_requirement !== undefined)) return "legacy";
  const expected = new Set([...operationDefs.map(def => def.name), "promise"]);
  if (tools.length !== expected.size || !tools.every(tool => expected.delete(tool.name))) return "invalid";
  return tools.every(tool => {
    const required = promiseRequired.has(tool.name);
    const sourceKey = tool.name === "station_duplicate";
    if ((tool.inputSchema?.required?.includes("source_promise_key") === true) !== sourceKey ||
        (sourceKey && tool.inputSchema?.properties?.source_promise_key?.type !== "string")) return false;
    return tool.promise_requirement === (required ? "required" : "exempt") &&
      (tool.inputSchema?.required?.includes("promise_key") === true) === required &&
      (required ? tool.inputSchema?.properties?.promise_key?.type === "string" : tool.inputSchema?.properties?.promise_key === undefined);
  }) ? "required" : "invalid";
}

const consoleUri = "jaxon://console";
const reconnectDelays = [1_000, 5_000, 10_000, 30_000, 60_000] as const;
const offlineProbeDelay = 60_000;
const connectBudget = 15_000;
const statusMethod = "notifications/jaxon/daemon_admission";
const lists = new Map<string, keyof Discovery>([
  ["tools/list", "tools"], ["resources/list", "resources"], ["resources/templates/list", "resourceTemplates"],
]);
const safeCode = (value: unknown, fallback: string) =>
  typeof value === "string" && /^[A-Z][A-Z_0-9]{1,79}$/.test(value) ? value : fallback;
const retryDelay = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 500;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const configuredBackend = process.env.JAXON_BACKEND;
const httpBackend = configuredBackend === undefined ? undefined : mcpBackendUrl(configuredBackend);
const invalidBackend = configuredBackend !== undefined && !httpBackend;
const httpBlocked = (reason: string): Outage => ({ phase: "blocked", reason, backend: "http" });
function explicitHttpFailure(error: unknown, transportError: unknown): Outage | undefined {
  const status = (transportError as { code?: number } | undefined)?.code;
  if (status === 401 || status === 403) return httpBlocked("BACKEND_HTTP_AUTH_REQUIRED");
  if (status === 404 || status === 405) return httpBlocked("BACKEND_HTTP_ENDPOINT_UNAVAILABLE");
  if (status === -1 || error instanceof ZodError || transportError instanceof ZodError || transportError instanceof SyntaxError)
    return httpBlocked("BACKEND_PROTOCOL_INCOMPATIBLE");
  if (error instanceof BackendRpcError) {
    const code = (error.response.data as { code?: string } | undefined)?.code;
    if (code === "HUMAN_ONLY" || code === "BACKEND_IDENTITY_REJECTED" || code === "NEEDS_HUMAN_AUTH")
      return httpBlocked("BACKEND_HTTP_AUTH_REQUIRED");
    if (code === "BACKEND_PROTOCOL_INCOMPATIBLE" || code === "RELAY_PROTOCOL_INCOMPATIBLE")
      return httpBlocked("BACKEND_PROTOCOL_INCOMPATIBLE");
    if (code === "BACKEND_GENERATION_INCOMPATIBLE") return httpBlocked(code);
    if (error.response.code === -32601 || error.response.code === -32602)
      return httpBlocked("BACKEND_PROTOCOL_INCOMPATIBLE");
  }
}

type InitParams = ReturnType<typeof InitializeRequestSchema.parse>["params"];
type Generation = {
  number: number;
  wire: BackendWire;
  release: string;
  version: string;
  address?: string;
  resourcesChanged: boolean;
  notified: boolean;
  refreshing: boolean;
  dirty: Set<string>;
  refreshTimer?: NodeJS.Timeout;
};
type Business = {
  id: RpcId;
  method: string;
  params?: Record<string, unknown>;
  admission?: SupervisionAdmission;
};
type Waiting = { request: Business; failures: number; due: number };

function timeout(parent: AbortSignal, ms: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: AbortSignal.any([parent, controller.signal]), clear: () => clearTimeout(timer) };
}

function readConsoleAddress(response: unknown) {
  const result = ReadResourceResultSchema.parse(response);
  const item = result.contents.find(content => content.uri === consoleUri);
  if (!item || !("text" in item) || typeof item.text !== "string") return undefined;
  const info = JSON.parse(item.text);
  return typeof info?.console_url === "string" ? info.console_url : undefined;
}

async function consoleAddress(wire: BackendWire, signal: AbortSignal) {
  return readConsoleAddress(await wire.rpc("resources/read", { uri: consoleUri }, signal));
}

class Bridge {
  private discovery = snapshot(JSON.parse(readFileSync(join(CODE_ROOT, "dist/api/mcp-discovery.json"), "utf8")));
  private readonly promisedProtocol = promiseContract(this.discovery);
  private readonly instance = randomUUID();
  private readonly attachmentKey = randomBytes(32).toString("hex");
  private readonly supervision = new SupervisionGuard();
  private readonly observationRequest = observationTransportRequests();
  private readonly stopped = new AbortController();
  private readonly subscriptions = new Set<string>();
  private readonly forwarded = new Map<RpcId, { generation: Generation; backendId: number }>();
  private readonly waiting = new Map<RpcId, Waiting>();
  private initializing?: InitParams;
  private awaitInitialize?: () => void;
  private initialized = false;
  private generation?: Generation;
  private probing?: BackendWire;
  private sequence = 0;
  private bound = false;
  private attempt = 0;
  private failures = 0;
  private backgroundDue = performance.now();
  private probeInFlight = false;
  private lastFailed = -Infinity;
  private downAt = performance.now();
  private outage: Outage = invalidBackend ? { phase: "blocked", reason: "INVALID_BACKEND_ADDRESS" }
    : { phase: "connecting", reason: "STARTUP" };
  private probeTimer?: NodeJS.Timeout;
  private consoleUrl?: string;

  start() {
    this.log("mcp_bridge_state");
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      input += chunk;
      for (;;) {
        const newline = input.indexOf("\n");
        if (newline < 0) break;
        const line = input.slice(0, newline);
        input = input.slice(newline + 1);
        if (line.trim()) this.receive(line);
      }
    });
    const end = () => this.stop();
    process.stdin.once("end", end).once("close", end).once("error", end);
    process.stdout.once("error", end);
    process.stdin.resume();
    this.scheduleProbe();
  }

  private stop() {
    if (this.stopped.signal.aborted) return;
    this.stopped.abort();
    clearTimeout(this.probeTimer);
    clearTimeout(this.generation?.refreshTimer);
    this.probing?.destroy();
    this.generation?.wire.destroy();
    this.subscriptions.clear();
    this.waiting.clear();
    this.forwarded.clear();
    process.exit(0);
  }

  private log(event: string, fields: Record<string, unknown> = {}) {
    const generation = this.generation;
    const outage = this.outage;
    process.stderr.write(JSON.stringify({
      event, timestamp: new Date().toISOString(), bridge_instance: this.instance, bridge_version: APP_VERSION,
      state: generation ? "ready" : outage.phase, reason: generation ? "BACKEND_READY" : outage.reason,
      attempt: this.attempt, outage_ms: Math.floor(performance.now() - this.downAt),
      handoff_id: outage.handoff_id, backend_generation: generation?.number, release: generation?.release ?? outage.release,
      backend_version: generation?.version, ...fields,
    }) + "\n");
  }

  private observe(outage: Outage) {
    if (outage.phase === "maintenance" && this.outage.phase === "maintenance" && !outage.handoff_id)
      outage = { ...outage, handoff_id: this.outage.handoff_id };
    const changed = this.outage.phase !== outage.phase || this.outage.reason !== outage.reason ||
      this.outage.handoff_id !== outage.handoff_id;
    this.outage = outage;
    if (changed) this.log("mcp_bridge_state");
  }

  private ordinary(reason: string): Outage { return { phase: this.bound ? "restarting" : "connecting", reason }; }

  private nextProbeAt() {
    let due = Infinity;
    for (const request of this.waiting.values()) due = Math.min(due, request.due);
    return this.waiting.size ? due : this.backgroundDue;
  }

  private scheduleProbe() {
    if (invalidBackend || this.stopped.signal.aborted || this.generation || this.probeInFlight) return;
    clearTimeout(this.probeTimer);
    this.probeTimer = setTimeout(() => { void this.probe(); }, Math.max(0, Math.ceil(this.nextProbeAt() - performance.now())));
  }

  private async initParams(signal: AbortSignal) {
    if (this.initializing) return this.initializing;
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => { this.awaitInitialize = undefined; reject(new Error("INITIALIZE_NOT_RECEIVED")); };
      this.awaitInitialize = () => { signal.removeEventListener("abort", abort); resolve(); };
      signal.addEventListener("abort", abort, { once: true });
    });
    return this.initializing!;
  }

  private async probe() {
    this.probeInFlight = true;
    const started = performance.now();
    const ready = [...this.waiting.values()].filter(request => request.due <= started);
    const background = this.backgroundDue <= started;
    const cycle = timeout(this.stopped.signal, connectBudget);
    const { signal } = cycle;
    let wire: BackendWire | undefined;
    let published = false;
    let candidateStatus: Outage | undefined;
    let failed = "BACKEND_NOT_READY";
    this.attempt++;
    try {
      const endpoint = httpBackend ? undefined : await probeMcpDaemon(signal, {
        bridgeInstance: this.instance, attachmentKey: this.attachmentKey, first: !this.bound,
      });
      if (endpoint?.phase) {
        const phase = endpoint.phase;
        candidateStatus = { phase, reason: safeCode(endpoint.reason, "BACKEND_NOT_READY"),
          handoff_id: endpoint.handoff_id, release: endpoint.release, retry_after_ms: endpoint.retry_after_ms };
        // A generic observation of the same handoff does not erase a known T2 gate.
        if (this.outage.phase === "maintenance" && (phase === "handoff" || phase === "rollback") &&
            (!this.outage.handoff_id || this.outage.handoff_id === endpoint.handoff_id)) {
          candidateStatus = { ...candidateStatus, phase: "maintenance", retry_after_ms: this.outage.retry_after_ms ?? 500 };
        }
      }
      if (httpBackend) wire = this.probing = await BackendWire.viaHttp(httpBackend);
      else {
        if (!endpoint?.socket) { failed = safeCode(endpoint?.reason, failed); return; }
        if (signal.aborted) { endpoint.socket.destroy(); signal.throwIfAborted(); }
        wire = this.probing = new BackendWire(endpoint.socket);
      }
      let accepting = true;
      wire.onSpecial = frame => {
        failed = safeCode(frame.code, frame.type === "handoff_pending" ? "HANDOFF_PENDING" : "RELAY_ERROR");
        if (frame.type === "handoff_pending" && (frame.phase === "handoff" || frame.phase === "maintenance" || frame.handoff_id)) candidateStatus = {
          phase: frame.phase === "maintenance" || this.outage.phase === "maintenance" ? "maintenance" : "handoff",
          reason: failed, retry_after_ms: retryDelay(frame.retry_after_ms), handoff_id: frame.handoff_id ?? candidateStatus?.handoff_id,
        };
      };
      wire.onNotification = note => {
        if (note.method === statusMethod && note.params?.phase !== "open") {
          accepting = false;
          candidateStatus = this.daemonGate(note.params);
          wire?.destroy();
        }
      };
      const client = await this.initParams(signal);
      const params = httpBackend ? { ...client, capabilities: {} } : client;
      const init = InitializeResultSchema.parse(await wire.rpc("initialize", params, signal));
      if (init.protocolVersion !== params.protocolVersion || init.serverInfo.name !== MCP_SERVER_NAME) {
        failed = "BACKEND_PROTOCOL_INCOMPATIBLE";
        if (httpBackend) candidateStatus = httpBlocked(failed);
        return;
      }
      wire.setProtocolVersion(init.protocolVersion);
      if (httpBackend) await wire.notify("notifications/initialized");
      else wire.notify("notifications/initialized");
      const discovery = await wire.discover(signal);
      const protocol = promiseContract(discovery);
      if (protocol === "invalid" || protocol !== this.promisedProtocol ||
          (protocol === "required" && (typeof init.instructions !== "string" || Buffer.byteLength(init.instructions) > 4096))) {
        failed = "BACKEND_PROTOCOL_INCOMPATIBLE";
        if (httpBackend) candidateStatus = httpBlocked(failed);
        return;
      }
      if (httpBackend && (!init.capabilities.tools ||
          !discovery.tools.some(tool => (tool as { name: string }).name === "service_status"))) {
        candidateStatus = httpBlocked("BACKEND_REQUIRED_TOOL_MISSING");
        return;
      }
      const address = await consoleAddress(wire, signal).catch(() => undefined);
      const subscribe = init.capabilities.resources?.subscribe === true;
      if (subscribe) await Promise.allSettled([...this.subscriptions].map(uri => wire!.rpc("resources/subscribe", { uri }, signal)));
      const selected = RELEASE && !httpBackend ? readCurrent(DATA_ROOT) : null;
      const committed = selected?.marker;
      const transaction = RELEASE && !httpBackend ? pending(DATA_ROOT) : null;
      const experimental = init.capabilities.experimental?.["jaxon/bridge"];
      const release = (experimental && "release" in experimental ? experimental.release : undefined) ?? endpoint?.release;
      if (RELEASE && !httpBackend && (!committed || committed.version !== init.serverInfo.version || committed.id !== release ||
          transaction && transaction.handoff_id !== selected?.current.handoff_id)) {
        failed = "BACKEND_NOT_COMMITTED";
        return;
      }
      if (!accepting || !wire.alive || signal.aborted) return;
      const previous = this.consoleUrl;
      const generation: Generation = {
        number: ++this.sequence, wire, release: committed?.id ?? (httpBackend && typeof release === "string" ? release : init.serverInfo.version),
        version: init.serverInfo.version,
        address, resourcesChanged: !same(discovery.resources, this.discovery.resources) ||
          !same(discovery.resourceTemplates, this.discovery.resourceTemplates) || !!(address && previous && address !== previous),
        notified: false, refreshing: false, dirty: new Set(),
      };
      wire.onNotification = note => this.fromBackend(generation, note);
      wire.onSpecial = () => this.drop(generation);
      wire.onClose = () => this.drop(generation);
      this.generation = generation;
      published = true;
      this.discovery = discovery;
      this.bound = true;
      this.failures = 0;
      this.log("mcp_bridge_state");
      this.attempt = 0;
      this.notifyGeneration(generation);
      const waiting = [...this.waiting.values()];
      this.waiting.clear();
      for (const { request } of waiting) this.route(request);
    } catch (error) {
      if (httpBackend) candidateStatus ??= explicitHttpFailure(error, wire?.transportError);
      failed = safeCode((error as NodeJS.ErrnoException | null)?.code, signal.aborted ? "PROBE_TIMEOUT" : failed);
    } finally {
      cycle.clear();
      this.probing = undefined;
      if (wire && this.generation?.wire !== wire) wire.destroy();
      this.probeInFlight = false;
      if (!published && !this.stopped.signal.aborted) {
        this.observe(candidateStatus ?? (this.outage.phase === "maintenance" ? this.outage : this.ordinary(failed)));
        const now = performance.now();
        if (background || !this.ordinaryOutage()) this.backgroundDue = now + this.nextBackgroundDelay();
        if (this.ordinaryOutage()) {
          for (const pending of ready) {
            const { request } = pending;
            if (this.waiting.get(request.id) !== pending) continue;
            const delay = reconnectDelays[pending.failures++];
            if (delay !== undefined) pending.due = now + delay;
            else {
              this.waiting.delete(request.id);
              this.reject(request, unavailable({ ...this.outage, retry_after_ms: offlineProbeDelay }));
            }
          }
        } else {
          for (const { request } of this.waiting.values()) this.reject(request, unavailable(this.outage));
          this.waiting.clear();
        }
        if (performance.now() - this.lastFailed >= 10_000) {
          this.lastFailed = performance.now();
          this.log("mcp_bridge_probe_failed", { next_probe_in_ms: Math.max(0, Math.ceil(this.nextProbeAt() - now)) });
        }
      }
      this.scheduleProbe();
    }
  }

  private ordinaryOutage() { return this.outage.phase === "connecting" || this.outage.phase === "restarting"; }

  private nextBackgroundDelay() {
    if (!this.ordinaryOutage()) {
      this.failures = 0;
      return this.outage.phase === "blocked" ? 5_000 : 500;
    }
    const retry = reconnectDelays[this.failures];
    if (retry !== undefined) {
      this.failures++;
      return retry;
    }
    if (this.failures === reconnectDelays.length) {
      this.failures++;
      this.log("mcp_bridge_retries_exhausted", { next_probe_in_ms: offlineProbeDelay });
    }
    return offlineProbeDelay;
  }

  private daemonGate(params?: Record<string, unknown>): Outage {
    const handoff_id = typeof params?.handoff_id === "string" ? params.handoff_id : undefined;
    if (params?.phase === "maintenance") return { phase: "maintenance", reason: "MAINTENANCE_IN_PROGRESS",
      retry_after_ms: retryDelay(params.retry_after_ms), handoff_id };
    if (params?.phase === "handoff" || (params?.phase === "quiet" && RELEASE)) return { phase: "handoff", reason: "ADMISSION_CLOSED", handoff_id };
    if (params?.phase === "rollback") return { phase: "rollback", reason: "ADMISSION_CLOSED", handoff_id };
    return this.ordinary("ADMISSION_CLOSED");
  }

  private drop(generation: Generation, outage?: Outage) {
    if (this.generation !== generation) return;
    this.generation = undefined;
    clearTimeout(generation.refreshTimer);
    this.downAt = performance.now();
    this.backgroundDue = this.downAt;
    this.outage = outage ?? this.ordinary("BACKEND_DISCONNECTED");
    this.log("mcp_bridge_state");
    // Finish parsing matched replies already received in this batch, without accepting new work.
    queueMicrotask(() => generation.wire.destroy());
    this.scheduleProbe();
  }

  private notifyGeneration(generation: Generation) {
    if (!this.initialized || generation.notified || this.generation !== generation) return;
    generation.notified = true;
    this.notify("notifications/tools/list_changed");
    if (generation.resourcesChanged) this.notify("notifications/resources/list_changed");
    this.publishAddress(generation.address);
  }

  private publishAddress(address?: string) {
    if (!address) return;
    const previous = this.consoleUrl;
    this.consoleUrl = address;
    if (previous && previous !== address) for (const uri of this.subscriptions)
      if (uri === consoleUri || uri.startsWith(consoleUri + "/stations/")) this.notify("notifications/resources/updated", { uri });
  }

  private fromBackend(generation: Generation, note: WireNotification) {
    if (this.generation !== generation) return;
    if (note.method === statusMethod) {
      if (note.params?.phase !== "open") this.drop(generation, this.daemonGate(note.params));
      return;
    }
    if (note.method === "notifications/tools/list_changed" || note.method === "notifications/resources/list_changed") {
      generation.dirty.add(note.method);
      this.refresh(generation);
    } else if (this.initialized && (note.method !== "notifications/resources/updated" ||
        typeof note.params?.uri === "string" && this.subscriptions.has(note.params.uri))) this.notify(note.method, note.params);
  }

  private refresh(generation: Generation) {
    if (generation.refreshing || generation.refreshTimer || this.generation !== generation) return;
    generation.refreshing = true;
    const cycle = timeout(this.stopped.signal, connectBudget);
    const dirty = new Set(generation.dirty);
    generation.dirty.clear();
    void (async () => {
      try {
        const discovery = await generation.wire.discover(cycle.signal);
        const protocol = promiseContract(discovery);
        if (protocol === "invalid" || protocol !== this.promisedProtocol) {
          this.drop(generation, httpBackend ? httpBlocked("BACKEND_PROTOCOL_INCOMPATIBLE") : this.ordinary("BACKEND_PROTOCOL_INCOMPATIBLE"));
          return;
        }
        let address = generation.address;
        if (dirty.has("notifications/resources/list_changed")) address = await consoleAddress(generation.wire, cycle.signal);
        if (this.generation !== generation) return;
        this.discovery = discovery;
        generation.address = address;
        if (this.initialized) {
          for (const method of dirty) this.notify(method);
          this.publishAddress(address);
        } else if (dirty.has("notifications/resources/list_changed")) generation.resourcesChanged = true;
      } catch {
        if (this.generation !== generation) return;
        for (const event of dirty) generation.dirty.add(event);
        generation.refreshTimer = setTimeout(() => {
          generation.refreshTimer = undefined;
          this.refresh(generation);
        }, 500);
      } finally {
        cycle.clear();
        generation.refreshing = false;
        if (generation.dirty.size) this.refresh(generation);
      }
    })();
  }

  private write(message: object) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n"); }
  private notify(method: string, params?: Record<string, unknown>) { this.write({ method, params }); }
  private rpcError(id: RpcId | null, code: number, message: string) { this.write({ id, error: { code, message } }); }

  private reject(request: Business, error: ReturnType<typeof unavailable>, generation?: Generation) {
    if (this.stopped.signal.aborted) return;
    const { id, method, admission } = request;
    this.log("mcp_bridge_request_error", { method, id: typeof id === "string" ? createHash("sha256").update(id).digest("hex") : id,
      state: error.phase, reason: generation ? "BACKEND_CONNECTION_LOST" : this.outage.reason,
      backend_generation: generation?.number ?? this.generation?.number, release: generation?.release ?? this.outage.release,
      code: error.code, retryable: error.retryable, outcome: error.outcome });
    if (error.outcome === "unknown" && this.outage.handoff_id) error = { ...error, handoff_id: this.outage.handoff_id };
    const response = method === "tools/call"
      ? { id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ error }) }], structuredContent: { error } } }
      : { id, error: { code: -32001, message: error.message, data: error } };
    this.write(admission ? this.supervision.complete(admission, response) : response);
  }

  private receive(line: string) {
    let message: unknown;
    try { message = JSON.parse(line); } catch { this.rpcError(null, -32700, "Parse error"); return; }
    const notification = JSONRPCNotificationSchema.safeParse(message);
    if (notification.success) {
      const { method, params } = notification.data;
      if (method === "notifications/initialized") {
        if (!this.initializing || this.initialized || !isInitializedNotification(message)) return;
        this.initialized = true;
        if (this.generation) this.notifyGeneration(this.generation);
      } else if (this.initialized) {
        if (method === "notifications/cancelled") {
          const cancelled = CancelledNotificationSchema.safeParse(notification.data);
          const id = cancelled.success ? cancelled.data.params.requestId : undefined;
          if (id === undefined) return;
          if (this.waiting.delete(id)) { this.scheduleProbe(); return; }
          const hit = this.forwarded.get(id);
          if (hit) hit.generation.wire.notify(method, { ...params, requestId: hit.backendId });
        } else this.generation?.wire.notify(method, params);
      }
      return;
    }
    const parsed = JSONRPCRequestSchema.safeParse(message);
    if (!parsed.success) { this.rpcError(null, -32600, "Invalid Request"); return; }
    const { id, method, params } = parsed.data;
    if (["initialize", "ping", "tools/call", "resources/read", "resources/subscribe", "resources/unsubscribe"].includes(method) || lists.has(method)) {
      if (!ClientRequestSchema.safeParse(parsed.data).success) { this.rpcError(id, -32602, "Invalid params"); return; }
    }
    if (method === "initialize") {
      if (this.initializing) { this.rpcError(id, -32600, "Invalid Request"); return; }
      const proposed = InitializeRequestSchema.parse(parsed.data).params;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(proposed.protocolVersion) ? proposed.protocolVersion : LATEST_PROTOCOL_VERSION;
      this.initializing = { ...proposed, protocolVersion };
      this.write({ id, result: { protocolVersion, serverInfo: { name: MCP_SERVER_NAME, version: APP_VERSION },
        capabilities: MCP_CAPABILITIES, instructions: publicPromiseContract()?.instructions ?? SERVER_INSTRUCTIONS } });
      this.awaitInitialize?.();
      this.awaitInitialize = undefined;
      return;
    }
    if (this.forwarded.has(id) || this.waiting.has(id)) return;
    if (method === "ping") { this.write({ id, result: {} }); return; }
    if (!this.initialized) { this.rpcError(id, -32600, "Invalid Request"); return; }
    const list = lists.get(method);
    if (list) { this.write({ id, result: { [list]: this.discovery[list] } }); return; }
    const request: Business = { id, method, params };
    if (method === "tools/call") {
      const call = CallToolRequestSchema.parse(parsed.data);
      if (this.promisedProtocol === "required" && this.discovery.tools.some(tool => (tool as { name: string }).name === call.params.name)) {
        const required = promiseRequired.has(call.params.name);
        const supplied = call.params.arguments && Object.hasOwn(call.params.arguments, "promise_key");
        const suppliedSource = call.params.arguments && Object.hasOwn(call.params.arguments, "source_promise_key");
        const code = call.params.name === "station_duplicate" && !suppliedSource ? "PROMISE_REQUIRED"
          : call.params.name === "station_duplicate" && typeof call.params.arguments?.source_promise_key !== "string" ? "PROMISE_INVALID"
          : suppliedSource && call.params.name !== "station_duplicate" ? "INVALID_ARGUMENT" : required ? !supplied ? "PROMISE_REQUIRED" : typeof call.params.arguments?.promise_key !== "string" ? "PROMISE_INVALID" : undefined
          : supplied ? "INVALID_ARGUMENT" : undefined;
        if (code) {
          const error = { code, message: code };
          this.write({ id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ error }) }], structuredContent: { error } } });
          return;
        }
      }
      const decision = this.supervision.admit(call.params.name, call.params.arguments);
      if (decision.rejection) { this.write({ id, result: decision.rejection }); return; }
      request.admission = decision.admission;
      if (call.params.name === "session_read" || call.params.name === "session_list") {
        request.params = { ...params, _meta: { ...call.params._meta, [OBSERVATION_TRANSPORT_KEY]: this.observationRequest(id) } };
      }
    }
    this.route(request);
  }

  private route(request: Business) {
    const { id, method } = request;
    const args = request.params?.arguments as Record<string, unknown> | undefined;
    const hasPromise = method === "tools/call" && Boolean(args && (Object.hasOwn(args, "promise_key") || Object.hasOwn(args, "source_promise_key")));
    const generation = this.generation;
    const backendId = generation?.wire.send(method, request.params, response => this.complete(request, generation, response), () => {
      this.forwarded.delete(id);
      this.reject(request, lostRequest(method, request.admission?.name, request.params?.arguments as Record<string, unknown> | undefined), generation);
    });
    if (hasPromise && args) {
      const { promise_key: _, source_promise_key: _source, ...clean } = args;
      request.params = { ...request.params, arguments: clean };
    }
    if (generation && backendId !== undefined) this.forwarded.set(id, { generation, backendId });
    else {
      if (generation) this.drop(generation);
      if (this.ordinaryOutage() && !hasPromise) {
        this.waiting.set(id, { request, failures: 0, due: performance.now() });
        this.scheduleProbe();
      } else this.reject(request, unavailable(this.outage));
    }
  }

  private complete(request: Business, generation: Generation, response: WireResponse) {
    const { id, method, params, admission } = request;
    this.forwarded.delete(id);
    if (this.stopped.signal.aborted) return;
    const structured = response.result?.structuredContent as { error?: Record<string, unknown> } | undefined;
    const data = structured?.error ?? response.error?.data as Record<string, unknown> | undefined;
    // Legacy admission rejections are distinguished by the exact pre-execution registry result.
    const admissionRejection = data?.outcome === "not_executed" ||
      data?.retryable === true && data?.message === `${data?.code}: retry after the daemon handoff`;
    if (admissionRejection && (data?.code === "DAEMON_RESTARTED" || data?.code === "MAINTENANCE_IN_PROGRESS")) {
      const observed = this.daemonGate({ phase: data.code === "DAEMON_RESTARTED" ? "quiet" : "maintenance", retry_after_ms: data.retry_after_ms });
      if (this.generation === generation) this.drop(generation, observed);
      this.reject(request, unavailable(this.outage.phase === "blocked" || this.outage.phase === "maintenance" ? this.outage : observed));
      return;
    }
    if (response.result && typeof params?.uri === "string") {
      if (method === "resources/subscribe") this.subscriptions.add(params.uri);
      if (method === "resources/unsubscribe") this.subscriptions.delete(params.uri);
      if (method === "resources/read" && params.uri === consoleUri && this.generation === generation) {
        try { this.publishAddress(readConsoleAddress(response.result)); } catch { /* keep the last known address */ }
      }
    }
    const message = { id, result: response.result, error: response.error };
    this.write(admission ? this.supervision.complete(admission, message) : message);
  }
}

export function runMcpBridge() { new Bridge().start(); }
