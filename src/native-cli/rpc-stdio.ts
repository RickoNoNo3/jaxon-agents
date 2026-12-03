import type { ChildProcess } from "node:child_process";
import { platform } from "../platform/index.ts";

/**
 * A JSON-RPC 2.0 peer over a child's stdio. Both framings found in the wild are
 * read: newline-delimited JSON (what the ACP stdio transport uses) and
 * `Content-Length` framed messages, so an agent that adds or drops a header
 * cannot desynchronize the reader.
 *
 * The peer deliberately has no knowledge of any specific CLI: it only moves
 * messages, answers requests it has a handler for, and reports exit.
 */

export interface RpcStdioOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface RpcExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

interface Pending {
  resolve(value: any): void;
  reject(error: Error): void;
  timer?: NodeJS.Timeout;
}

export class RpcError extends Error {
  code: number;
  data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
}

const MAX_FRAME = 8 * 1024 * 1024;
const MAX_STDERR = 16 * 1024;

function frame(buffer: string): { body: string; rest: string } | null {
  if (/^content-length:/i.test(buffer)) {
    const crlf = buffer.indexOf("\r\n\r\n"), lf = buffer.indexOf("\n\n");
    const separator = crlf >= 0 && (lf < 0 || crlf < lf) ? { at: crlf, size: 4 } : lf >= 0 ? { at: lf, size: 2 } : null;
    if (!separator) return null;
    const length = Number(/content-length:\s*(\d+)/i.exec(buffer.slice(0, separator.at))?.[1] ?? NaN);
    const start = separator.at + separator.size;
    if (!Number.isFinite(length) || length < 0 || length > MAX_FRAME) return { body: "", rest: buffer.slice(start) };
    if (buffer.length < start + length) return null;
    return { body: buffer.slice(start, start + length), rest: buffer.slice(start + length) };
  }
  const newline = buffer.indexOf("\n");
  if (newline < 0) return null;
  return { body: buffer.slice(0, newline), rest: buffer.slice(newline + 1) };
}

export class JsonRpcStdioClient {
  private readonly child: ChildProcess;
  private readonly pending = new Map<number, Pending>();
  private readonly exitWaiters: Array<(exit: RpcExit) => void> = [];
  private buffer = "";
  private nextId = 1;
  private closed = false;
  private closedExit: RpcExit | null = null;

  /** Set to receive agent → client notifications. */
  onNotification: ((method: string, params: any) => void) | undefined;
  /** Set to answer agent → client requests; a missing handler is refused. */
  onRequest: ((method: string, params: any) => unknown) | undefined;
  /** Sanitized diagnostics only: the raw stream is never handed to a caller (§2). */
  onDiagnostic: ((text: string) => void) | undefined;
  private stderr = "";

  readonly exited: Promise<RpcExit>;

  constructor(options: RpcStdioOptions) {
    this.child = platform.spawnDetached(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout?.setEncoding("utf8");
    this.child.stderr?.setEncoding("utf8");
    this.child.stdout?.on("data", (chunk: string) => this.receive(chunk));
    this.child.stderr?.on("data", (chunk: string) => {
      if (this.stderr.length < MAX_STDERR) this.stderr += chunk;
    });
    this.child.stdin?.on("error", () => { /* the exit path reports the failure */ });
    this.exited = new Promise<RpcExit>((resolve) => {
      this.child.once("error", () => { this.shut({ code: null, signal: null }); resolve({ code: null, signal: null }); });
      this.child.once("exit", (code, signal) => {
        const exit = { code, signal };
        this.closedExit = exit;
        this.shut(exit);
        resolve(exit);
      });
    });
  }

  get pid() {
    return this.child.pid;
  }

  /** Recent stderr, bounded; callers classify it but never publish it (§6). */
  diagnostics() {
    return this.stderr.slice(-MAX_STDERR);
  }

  alive() {
    return this.closedExit === null;
  }

  request<T = any>(method: string, params: unknown, timeoutMs = 0): Promise<T> {
    if (this.closed) return Promise.reject(new Error("native CLI process has exited"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const entry: Pending = { resolve, reject };
      if (timeoutMs > 0) entry.timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} did not answer within ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, entry);
      try { this.write({ jsonrpc: "2.0", id, method, params }); }
      catch (error) {
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  notify(method: string, params: unknown) {
    if (this.closed) return;
    this.write({ jsonrpc: "2.0", method, params });
  }

  respond(id: unknown, result: unknown) {
    if (this.closed) return;
    this.write({ jsonrpc: "2.0", id, result });
  }

  respondError(id: unknown, code: number, message: string) {
    if (this.closed) return;
    this.write({ jsonrpc: "2.0", id, error: { code, message } });
  }

  /** Terminates the whole process group; the child may spawn helpers of its own. */
  async terminate(graceMs = 3_000) {
    if (this.closedExit) return this.closedExit;
    const pid = this.child.pid;
    if (pid === undefined) return { code: null, signal: null };
    try { platform.signalProcessGroup(pid, "SIGTERM"); } catch { /* already gone */ }
    const exited = await Promise.race([
      this.exited,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), graceMs)),
    ]);
    if (exited) return exited;
    try { platform.signalProcessGroup(pid, "SIGKILL"); } catch { /* already gone */ }
    return this.exited;
  }

  private write(message: unknown) {
    const stdin = this.child.stdin;
    if (!stdin || stdin.destroyed) throw new Error("native CLI stdin is closed");
    stdin.write(`${JSON.stringify(message)}\n`);
  }

  private shut(exit: RpcExit) {
    if (this.closed) return;
    this.closed = true;
    const error = new Error(`native CLI process exited (code ${exit.code ?? "null"}, signal ${exit.signal ?? "null"})`);
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  private receive(chunk: string) {
    this.buffer += chunk;
    while (this.buffer.length > 0) {
      const next = frame(this.buffer);
      if (!next) break;
      this.buffer = next.rest;
      const body = next.body.trim();
      if (!body) continue;
      let message: any;
      try { message = JSON.parse(body); } catch { continue; }
      this.deliver(message);
    }
    if (this.buffer.length > MAX_FRAME) this.buffer = "";
  }

  private deliver(message: any) {
    if (!message || typeof message !== "object") return;
    const hasId = Object.hasOwn(message, "id");
    if (hasId && (Object.hasOwn(message, "result") || Object.hasOwn(message, "error"))) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (message.error) {
        entry.reject(new RpcError(
          typeof message.error.code === "number" ? message.error.code : -32603,
          typeof message.error.message === "string" ? message.error.message : "JSON-RPC error",
          message.error.data,
        ));
      } else entry.resolve(message.result);
      return;
    }
    if (hasId && typeof message.method === "string") {
      if (!this.onRequest) { this.respondError(message.id, -32601, `unsupported client method ${message.method}`); return; }
      let result: unknown;
      try { result = this.onRequest(message.method, message.params); }
      catch (error) {
        this.respondError(message.id, -32000, error instanceof Error ? error.message : String(error));
        return;
      }
      this.respond(message.id, result ?? {});
      return;
    }
    if (typeof message.method === "string") this.onNotification?.(message.method, message.params);
  }
}
