import type { Socket } from "node:net";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { JSONRPCErrorResponseSchema, JSONRPCResultResponseSchema, JSONRPCNotificationSchema, JSONRPCRequestSchema,
  ListResourcesResultSchema, ListResourceTemplatesResultSchema, ListToolsResultSchema,
  type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

export type RpcId = number | string;
export type Discovery = { tools: unknown[]; resources: unknown[]; resourceTemplates: unknown[] };
export type WireResponse = { result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown } };
export type WireNotification = { method: string; params?: Record<string, unknown> };
type SpecialFrame = { type: "handoff_pending" | "relay_error"; code?: string; phase?: string; retry_after_ms?: number; handoff_id?: string };
export type { SpecialFrame };
export class BackendRpcError extends Error {
  readonly response: NonNullable<WireResponse["error"]>;
  constructor(response: NonNullable<WireResponse["error"]>) {
    super("BACKEND_RPC_FAILED");
    this.response = response;
  }
}

const validators = {
  tools: ListToolsResultSchema,
  resources: ListResourcesResultSchema,
  resourceTemplates: ListResourceTemplatesResultSchema,
};
const methods = { tools: "tools/list", resources: "resources/list", resourceTemplates: "resources/templates/list" } as const;
const keys = ["tools", "resources", "resourceTemplates"] as const;

export function snapshot(value: Discovery): Discovery {
  for (const key of keys) validators[key].parse({ [key]: value[key] });
  return value;
}

export class BackendWire {
  private readonly pending = new Map<RpcId, { reply: (response: WireResponse) => void; lost: () => void }>();
  private sequence = 0;
  private closed = false;
  private input = "";
  onNotification?: (notice: WireNotification) => void;
  onSpecial?: (frame: SpecialFrame) => void;
  onClose?: () => void;

  private readonly socket?: Socket;
  private readonly http?: StreamableHTTPClientTransport;
  transportError?: unknown;

  constructor(connection: Socket | StreamableHTTPClientTransport) {
    if (connection instanceof StreamableHTTPClientTransport) {
      this.http = connection;
      connection.onmessage = message => this.message(message);
      connection.onerror = error => this.httpFailure(error);
      connection.onclose = () => this.finish();
    } else {
      this.socket = connection;
      connection.setEncoding("utf8");
      connection.on("data", (chunk: string) => this.receive(chunk));
      connection.on("error", () => connection.destroy());
      connection.once("close", () => this.finish());
      connection.resume();
    }
  }

  static async viaHttp(endpoint: URL) {
    let wire: BackendWire;
    const http = new StreamableHTTPClientTransport(endpoint, {
      fetch: async (url, init) => {
        const response = await fetch(url, { ...init, redirect: "error" });
        if (!response.ok || init?.method !== "POST" || typeof init.body !== "string") return response;
        const request = JSONRPCRequestSchema.safeParse(JSON.parse(init.body));
        if (!request.success) return response;
        const { id } = request.data;
        if (!response.body || response.status === 202) throw new Error("HTTP_MCP_RESPONSE_MISSING");
        const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          flush() {
            // Give the SDK's JSON/SSE reader a turn to deliver the last frame before checking the ID.
            setImmediate(() => {
              if (wire.pending.has(id)) wire.httpFailure(new Error("HTTP_MCP_RESPONSE_MISSING"));
            });
          },
        }));
        return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
      },
      reconnectionOptions: {
        maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1,
      },
    });
    wire = new BackendWire(http);
    await http.start();
    return wire;
  }

  private finish() {
    if (this.closed) return;
    this.closed = true;
    this.onClose?.();
    for (const request of this.pending.values()) request.lost();
    this.pending.clear();
  }

  private httpFailure(error: unknown) {
    this.transportError ??= error;
    this.destroy();
  }

  get alive() { return !this.closed && (!this.socket || !this.socket.destroyed && this.socket.writable); }
  destroy() {
    this.socket?.destroy();
    if (this.http && !this.closed) {
      this.finish();
      void this.http.close().catch(() => {});
    }
  }

  setProtocolVersion(version: string) { this.http?.setProtocolVersion(version); }

  private receive(chunk: string) {
    this.input += chunk;
    for (;;) {
      const next = this.input.indexOf("\n");
      if (next < 0) break;
      const line = this.input.slice(0, next);
      this.input = this.input.slice(next + 1);
      if (!line.trim()) continue;
      let raw: any;
      try { raw = JSON.parse(line); } catch { this.destroy(); return; }
      if (raw?.type === "handoff_pending" || raw?.type === "relay_error") {
        this.onSpecial?.(raw);
        this.destroy();
        return;
      }
      if (!this.message(raw)) return;
    }
  }

  private message(value: unknown) {
    const result = JSONRPCResultResponseSchema.safeParse(value);
    const failure = result.success ? undefined : JSONRPCErrorResponseSchema.safeParse(value);
    const response = result.data ?? failure?.data;
    if (response) {
      if (response.id === undefined) return true;
      const entry = this.pending.get(response.id);
      if (!entry) return true;
      this.pending.delete(response.id);
      entry.reply(value as WireResponse);
      return true;
    }
    const notice = JSONRPCNotificationSchema.safeParse(value);
    if (notice.success) { this.onNotification?.(notice.data); return true; }
    const request = this.http && JSONRPCRequestSchema.safeParse(value);
    if (request?.success) {
      const { id, method } = request.data;
      void this.write(method === "ping" ? { jsonrpc: "2.0", id, result: {} }
        : { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
      return true;
    }
    this.destroy();
    return false;
  }

  private write(message: JSONRPCMessage) {
    if (this.http) return this.http.send(message).catch(error => this.httpFailure(error));
    this.socket?.write(JSON.stringify(message) + "\n");
  }

  notify(method: string, params?: Record<string, unknown>) {
    if (this.alive) return this.write({ jsonrpc: "2.0", method, params });
  }

  send(method: string, params: Record<string, unknown> | undefined, reply: (response: WireResponse) => void, lost: () => void) {
    if (!this.alive) return undefined;
    const id = ++this.sequence;
    this.pending.set(id, { reply, lost });
    // From this point a write failure does not prove the request was not executed.
    void this.write({ jsonrpc: "2.0", id, method, params });
    return id;
  }

  async rpc(method: string, params: Record<string, unknown> | undefined, signal: AbortSignal) {
    signal.throwIfAborted();
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const fail = () => reject(new Error("BACKEND_RPC_FAILED"));
      const onAbort = () => { if (id !== undefined) this.pending.delete(id); fail(); };
      const cleanup = () => signal.removeEventListener("abort", onAbort);
      const id = this.send(method, params, response => {
        cleanup();
        if (response.result !== undefined) resolve(response.result);
        else if (this.http && response.error) reject(new BackendRpcError(response.error));
        else fail();
      }, () => { cleanup(); fail(); });
      if (id === undefined) fail();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  async discover(signal: AbortSignal): Promise<Discovery> {
    const entries = await Promise.all(keys.map(async key => {
      const values: unknown[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await this.rpc(methods[key], cursor === undefined ? undefined : { cursor }, signal);
        validators[key].parse(page);
        values.push(...page[key] as unknown[]);
        cursor = page.nextCursor as string | undefined;
        if (cursor !== undefined) {
          if (cursors.has(cursor)) throw new Error("DISCOVERY_CURSOR_CYCLE");
          cursors.add(cursor);
        }
      } while (cursor !== undefined);
      const names = values.map(item => (item as Record<string, string>)[key === "tools" ? "name" : key === "resources" ? "uri" : "uriTemplate"]);
      if (new Set(names).size !== names.length) throw new Error("DISCOVERY_DUPLICATE");
      return [key, values] as const;
    }));
    return Object.fromEntries(entries) as Discovery;
  }
}
