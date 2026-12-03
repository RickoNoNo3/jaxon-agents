import type { Socket } from "node:net";
import { JSONRPCErrorResponseSchema, JSONRPCResultResponseSchema, JSONRPCNotificationSchema,
  ListResourcesResultSchema, ListResourceTemplatesResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";

export type RpcId = number | string;
export type Discovery = { tools: unknown[]; resources: unknown[]; resourceTemplates: unknown[] };
export type WireResponse = { result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown } };
export type WireNotification = { method: string; params?: Record<string, unknown> };
type SpecialFrame = { type: "handoff_pending" | "relay_error"; code?: string; phase?: string; retry_after_ms?: number; handoff_id?: string };
export type { SpecialFrame };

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

  private readonly socket: Socket;

  constructor(socket: Socket) {
    this.socket = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.receive(chunk));
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      this.closed = true;
      this.onClose?.();
      for (const request of this.pending.values()) request.lost();
      this.pending.clear();
    });
    socket.resume();
  }

  get alive() { return !this.closed && !this.socket.destroyed && this.socket.writable; }
  destroy() { this.socket.destroy(); }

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
      const result = JSONRPCResultResponseSchema.safeParse(raw);
      const failure = result.success ? undefined : JSONRPCErrorResponseSchema.safeParse(raw);
      if (result.success || failure?.success) {
        const entry = this.pending.get(raw.id);
        if (!entry) continue;
        this.pending.delete(raw.id);
        entry.reply(raw);
      } else if (JSONRPCNotificationSchema.safeParse(raw).success) this.onNotification?.(raw);
      else { this.destroy(); return; }
    }
  }

  notify(method: string, params?: Record<string, unknown>) {
    if (this.alive) this.socket.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  send(method: string, params: Record<string, unknown> | undefined, reply: (response: WireResponse) => void, lost: () => void) {
    if (!this.alive) return undefined;
    const id = ++this.sequence;
    this.pending.set(id, { reply, lost });
    // From this point a write failure does not prove the request was not executed.
    this.socket.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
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
