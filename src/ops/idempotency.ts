import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { STATE, writeJson } from "../agents/directory-store.ts";
import { fail } from "./errors.ts";
import { QUEUE_NOTICE } from "../sessions/queue-notice.ts";

type Saved = { tool: string; sha: string; alloc: Record<string, unknown>; result?: unknown; stationId?: string; scope?: string };
const sessionTools = new Set(["session_start", "session_send", "session_close", "session_reply", "session_interrupt", "session_duplicate"]);
function normalizeState(row: any, key: "status" | "state" = "status") {
  const status = row?.[key];
  if (["starting", "stopping", "waiting_input"].includes(status))
    return { ...row, [key]: "running", ...(status === "waiting_input" ? { waiting_input: true } : {}) };
  if (["dormant", "failed"].includes(status)) return { ...row, [key]: "closed" };
  return row;
}
function compatibleReplay(name: string, result: any) {
  if (!result || !sessionTools.has(name)) return result;
  const normalized = normalizeState(result, name === "session_duplicate" && result.state ? "state" : "status");
  const current = name === "session_send" && normalized.delivery === "queued" && typeof normalized.queue_notice !== "string"
    ? { ...normalized, queue_notice: QUEUE_NOTICE } : normalized;
  if (!Array.isArray(current.same_role_sessions)) return current;
  return { ...current, same_role_sessions: current.same_role_sessions.map((item: any) => normalizeState(item)) };
}
export type AllocationRecorder = (patch: Record<string, unknown>) => void;

function requestDigest(name: string, params: Record<string, unknown>, scope: string) {
  const { client_request_id: _, ...rest } = params;
  return createHash("sha256").update((scope === "master" ? "" : scope + "\0") + name + JSON.stringify(rest)).digest("hex");
}

export function requestIdentity(name: string, params: Record<string, unknown>, scope = "master") {
  const id = params.client_request_id;
  if (typeof id === "string" && id) return { id, sha: requestDigest(name, params, scope) };
}

/** Cross-client retry table. Allocations are durable before their side effects. */
export class IdempotencyStore {
  private records: Record<string, Saved>;
  private running = new Map<string, Promise<unknown>>();

  private recoverStatus: (sessionId: string) => string;
  constructor(recoverStatus: (sessionId: string) => string) {
    this.recoverStatus = recoverStatus;
    this.records = Object.create(null);
    try { Object.assign(this.records, JSON.parse(fs.readFileSync(path.join(STATE, "idempotency.json"), "utf8"))); } catch {}
  }

  private save() {
    writeJson(path.join(STATE, "idempotency.json"), this.records);
  }

  stationFor(key: string) { return this.records[key]?.stationId; }

  replayRetired(name: string, key: unknown, params: Record<string, unknown> | undefined, scope: string) {
    const saved = typeof key === "string" ? this.records[key] : undefined;
    if (!saved) return;
    if (params && saved.tool === name && saved.sha === requestDigest(name, params, scope)) {
      const result = compatibleReplay(name, saved.result);
      if (result && !result.recovered && result.delivery !== "not_delivered") return result;
      return;
    }
    if (saved.scope === scope) fail("REQUEST_ID_CONFLICT", String(key));
  }

  execute(name: string, params: any, action: (rec: AllocationRecorder) => Promise<unknown>, scope = "master", stationId?: string, preflight?: () => void) {
    const key = params.client_request_id as string;
    // Other principals may not replay a result generated with different permissions.
    const sha = requestDigest(name, params, scope);
    const saved = this.records[key];
    if (saved && saved.sha !== sha) fail("REQUEST_ID_CONFLICT", key);
    const running = this.running.get(key);
    if (running) return running;
    if (saved?.result !== undefined) return Promise.resolve(compatibleReplay(name, saved.result));
    if (saved && Object.keys(saved.alloc).length) {
      const sid = saved.alloc.session_id ?? params.session_id;
      saved.result = { ...saved.alloc, status: sid ? this.recoverStatus(sid) : "recovered", recovered: true };
      this.save();
      return Promise.resolve(saved.result);
    }
    preflight?.();
    const entry: Saved = (this.records[key] = { tool: name, sha, alloc: {}, stationId, scope });
    this.save();
    const rec: AllocationRecorder = (patch) => {
      Object.assign(entry.alloc, patch);
      this.save();
    };
    const promise = action(rec).then((result) => {
      entry.result = result;
      this.save();
      return result;
    }, (error) => {
      if (!Object.keys(entry.alloc).length) delete this.records[key];
      this.save();
      throw error;
    }).finally(() => this.running.delete(key));
    this.running.set(key, promise);
    return promise;
  }
}
