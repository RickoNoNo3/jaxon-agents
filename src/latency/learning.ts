import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { STATE } from "../root.ts";
import { platform } from "../platform/index.ts";
import { fail } from "../ops/errors.ts";
import { NETWORK_CONNECT_MAX_MS } from "./network.ts";

export const MAX_LATENCY_MS = 86_400_000;
const CLERK_CAP_MS = 60_000;
const NETWORK_CONNECT_MIN_MS = 5_000;
export const NETWORK_LATENCY_PREFIX = "network:";
const capOf = (key: string) => key.startsWith(NETWORK_LATENCY_PREFIX) ? NETWORK_CONNECT_MAX_MS : key === CLERK_LATENCY_KEY ? CLERK_CAP_MS : MAX_LATENCY_MS;
const WINDOW = 30 * MAX_LATENCY_MS;
const HALF_LIFE = 7 * MAX_LATENCY_MS;
const LIMIT = 128;
export const JAXON_LATENCY_KEY = "jaxon";
export const CLERK_LATENCY_KEY = "clerk";

type Sample = { at: number; ms: number; kind: "actual" | "imputed_24h" | "imputed_60s" };
type Estimate = { sample_count: number; boundary_ms: number | null; acceptable_latency_ms: number };
type Snapshot = Estimate & {
  cap_ms: number; agent_key: string; call_seq?: number; probe: boolean; selected_timeout_ms: number; effective_timeout_ms: number;
  hard_timeout_ms?: number; path: "chat" | "dispatch" | "topic";
};
type Allocation = Snapshot & { id: string; turn_ref?: string };
type Completion = { elapsed_ms: number | null; outcome: "completed" | "incomplete" | "lost"; timeout_source?: "adaptive" | "hard"; sample_kind: Sample["kind"] | "none" };
type Identity = { retired?: true; seq: number; samples: Sample[]; inflight: Allocation[]; recent: (Allocation & Completion)[] };
type Data = { now: number; identities: Record<string, Identity> };
type Admission = { path: Snapshot["path"]; hardTimeout?: number; deadline?: number; signal?: AbortSignal; check?: () => void; turnRef?: string };
export type LatencyCall = { allocation: Allocation; started: number; deadline: number };
const empty = (): Identity => ({ seq: 0, samples: [], inflight: [], recent: [] });
const elapsed = (start: number, end: number) => Math.max(1, Math.ceil(Math.round((end - start) * 1e6) / 1e6));

function estimate(samples: Sample[], now: number, cap: number): Estimate {
  const ordered = samples.map(({ ms, at, kind }) => ({ ms: kind === "imputed_24h" ? cap : ms, weight: 2 ** (-(now - at) / HALF_LIFE) })).sort((a, b) => a.ms - b.ms);
  const threshold = ordered.reduce((sum, item) => sum + item.weight, 0) * .9;
  let sum = 0;
  const boundary = ordered.find(item => (sum += item.weight) >= threshold)?.ms ?? null;
  return { sample_count: samples.length, boundary_ms: boundary,
    acceptable_latency_ms: boundary === null ? cap : Math.max(1, Math.min(cap, Math.ceil(boundary * 6 / 5))) };
}

const networkEstimate = (samples: Sample[], now: number) =>
  Math.max(NETWORK_CONNECT_MIN_MS, estimate(samples, now, NETWORK_CONNECT_MAX_MS).acceptable_latency_ms);

export class LatencyLearning {
  private data?: Data;
  private pending: Promise<unknown> = Promise.resolve();
  readonly file: string;

  constructor(file = path.join(STATE, "agent-latency.json")) { this.file = file; }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.pending.then(run);
    this.pending = next.catch(() => {});
    return next;
  }

  private refresh(data: Data) {
    data.now = Math.max(Date.now(), data.now);
    for (const state of Object.values(data.identities))
      state.samples = state.samples.filter(({ at }) => 0 <= data.now - at && data.now - at < WINDOW).slice(-LIMIT);
  }

  private async persist(data: Data, check?: () => void) {
    const dir = path.dirname(this.file);
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    platform.createPrivateDirectory(dir);
    try {
      await fs.writeFile(tmp, JSON.stringify(data), { flag: "wx", flush: true, mode: platform.privateFileMode });
      check?.();
      await fs.rename(tmp, this.file);
    } catch (error) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }

  private settle(data: Data, identity: Identity, allocation: Allocation, outcome: Completion["outcome"],
    elapsedMs: number | null, timeoutSource?: Completion["timeout_source"]) {
    identity.inflight = identity.inflight.filter(item => item.id !== allocation.id);
    const sample_kind: Completion["sample_kind"] = identity.retired || allocation.call_seq === undefined ? "none" : outcome === "completed" ? "actual"
      : allocation.probe ? allocation.agent_key === CLERK_LATENCY_KEY ? "imputed_60s" : "imputed_24h" : "none";
    if (sample_kind !== "none") identity.samples.push({ at: data.now, ms: sample_kind === "actual" ? elapsedMs! : capOf(allocation.agent_key), kind: sample_kind });
    identity.recent = [...identity.recent, { ...allocation, outcome, elapsed_ms: elapsedMs, sample_kind,
      ...(timeoutSource ? { timeout_source: timeoutSource } : {}) }].slice(-LIMIT);
  }

  private async load() {
    if (!this.data) {
      let data: Data;
      try { data = JSON.parse(await fs.readFile(this.file, "utf8")); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        data = { identities: {}, now: 0 };
      }
      this.refresh(data);
      for (const state of Object.values(data.identities))
        for (const allocation of state.inflight) this.settle(data, state, allocation, "lost", null);
      this.refresh(data);
      await this.persist(data);
      this.data = data;
    }
    return this.data;
  }

  admit(key: string, options: Admission): Promise<LatencyCall> {
    const hardDeadline = options.deadline ?? Infinity;
    const check = () => {
      options.signal?.throwIfAborted();
      options.check?.();
      if (performance.now() >= hardDeadline) fail("timeout");
    };
    return this.serial(async () => {
      check();
      const previous = await this.load();
      check();
      const data = structuredClone(previous);
      this.refresh(data);
      const identity = data.identities[key] ??= empty();
      const fixed = key === JAXON_LATENCY_KEY || identity.retired;
      const seq = fixed ? undefined : ++identity.seq;
      const probe = seq !== undefined && seq % 3 === 1;
      const cap = capOf(key);
      const fit = estimate(identity.samples, data.now, cap);
      const selected = probe || fixed ? cap : fit.acceptable_latency_ms;
      const allocation: Allocation = { ...fit, id: randomUUID(), agent_key: key, cap_ms: cap, probe, path: options.path,
        ...(seq === undefined ? {} : { call_seq: seq }), ...(options.turnRef ? { turn_ref: options.turnRef } : {}),
        selected_timeout_ms: selected, effective_timeout_ms: Math.min(selected, options.hardTimeout ?? Infinity, Math.floor(hardDeadline - performance.now())),
        ...(options.hardTimeout === undefined ? {} : { hard_timeout_ms: options.hardTimeout }) };
      identity.inflight.push(allocation);
      await this.persist(data, check);
      const started = performance.now();
      const effective = Math.min(allocation.effective_timeout_ms, Math.floor(hardDeadline - started));
      try {
        check();
        if (effective <= 0) fail("timeout");
      } catch (error) {
        await this.persist(previous);
        throw error;
      }
      allocation.effective_timeout_ms = effective;
      this.data = data;
      return { allocation, started, deadline: started + effective };
    });
  }

  finish(call: LatencyCall, completed: boolean, end = performance.now(), timedOut = end >= call.deadline) {
    return this.serial(async () => {
      const data = structuredClone(await this.load());
      const identity = data.identities[call.allocation.agent_key];
      if (!identity?.inflight.some(item => item.id === call.allocation.id)) return;
      this.refresh(data);
      this.settle(data, identity, call.allocation, completed && !timedOut ? "completed" : "incomplete", elapsed(call.started, end),
        timedOut ? call.allocation.selected_timeout_ms <= call.allocation.effective_timeout_ms ? "adaptive" : "hard" : undefined);
      this.refresh(data);
      await this.persist(data);
      this.data = data;
    });
  }

  /** Independent connection-window estimate; unlike model calls it has no learning sequence or imputed timeout sample. */
  networkTolerance(key: string) {
    return this.serial(async () => {
      const data = structuredClone(await this.load());
      this.refresh(data);
      const identity = data.identities[key] ?? empty();
      return networkEstimate(identity.samples, data.now);
    });
  }

  /** Read the last committed estimate without taking ownership of the daemon's write-side ledger. */
  async peekNetworkTolerance(key: string) {
    let data: Data;
    try { data = JSON.parse(await fs.readFile(this.file, "utf8")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return NETWORK_CONNECT_MAX_MS;
    }
    this.refresh(data);
    return networkEstimate(data.identities[key]?.samples ?? [], data.now);
  }

  networkSample(key: string, elapsedMs: number, at = Date.now()) {
    return this.serial(async () => {
      if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return;
      const data = structuredClone(await this.load());
      const identity = data.identities[key] ??= empty();
      identity.samples.push({ at: Math.max(data.now, at), ms: Math.max(1, Math.ceil(elapsedMs)), kind: "actual" });
      this.refresh(data);
      await this.persist(data);
      this.data = data;
    });
  }

  wasAdmitted(key: string, turnRef: string) {
    return this.serial(async () => {
      const state = (await this.load()).identities[key];
      return !!state && (state.inflight.some(call => call.turn_ref === turnRef) || state.recent.some(call => call.turn_ref === turnRef));
    });
  }

  restore() { return this.serial(async () => { await this.load(); }); }

  retire(key: string) {
    return this.serial(async () => {
      const data = structuredClone(await this.load());
      const identity = data.identities[key] ??= empty();
      identity.retired = true;
      identity.samples = [];
      this.refresh(data);
      await this.persist(data);
      this.data = data;
    });
  }

  diagnostics() {
    return this.serial(async () => {
      const data = structuredClone(await this.load());
      this.refresh(data);
      await this.persist(data);
      this.data = data;
      return Object.entries(data.identities).map(([agent_key, state]) => ({ agent_key,
        ...estimate(state.samples, data.now, capOf(agent_key)), cap_ms: capOf(agent_key), inflight: state.inflight, recent: state.recent }));
    });
  }
}
