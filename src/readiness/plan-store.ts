import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { PromiseCommit } from "../ops/promise.ts";
import { atomic } from "../stations/station-store.ts";
import { writeJson } from "../agents/directory-store.ts";
import type { PiRunResult } from "../connections/health.ts";

/** §26.3: the probe window and cadence. */
export const WINDOW_MS = 60_000;
/** Only the newest failure completions are needed; the diagnostic count saturates here. */
export const WINDOW_SAMPLES = 11;
/** `> 10` failures inside the open window is "too many" (§26.3). */
export const WINDOW_TOO_MANY = 10;
export const HOURLY_MS = 3_600_000;
export const NORMAL_BASE_MS = 1_000;
export const NORMAL_MAX_MS = 60_000;
export const PROBE_BUDGET_MS = 60_000;
const DIAGNOSTIC_LIMIT = 64;

export type RetryMode = "normal" | "hourly";

export interface ReadinessResult {
  passed: boolean;
  error?: string;
  tested_at: number;
  generation: number;
}

export interface FailureSample {
  /** The probe claim that produced this completion; one probe counts at most once. */
  id: string;
  at: number;
}

export interface ProbeClaim {
  id: string;
  seq: number;
  claimed_at: number;
  /** Persisted UTC time of the physical launch; `null` while claimed but not started. */
  started_at: number | null;
  mode: RetryMode;
  /** Snapshot of the retry chain before this probe ran. */
  consecutive_failures: number;
  window_failures: number;
  preserve_ready: boolean;
}

export interface KeyPlan {
  /** 待开始 / 在途; a final decision always removes the plan or rewrites it as scheduled. */
  phase: "scheduled" | "in_flight";
  next_attempt_at: number | null;
  consecutive_failures: number;
  window_failures: number;
  mode: RetryMode;
  last_failed_at: number | null;
  /** Last probe sequence allocated for this detection key. */
  seq: number;
  preserve_ready: boolean;
  claim?: ProbeClaim;
}

export type ProbeOutcome =
  | "claimed"
  | "started"
  | "passed"
  | "network"
  | "failed"
  | "blocked"
  | "discarded"
  | "recovered"
  | "purged";

/** Scheduling diagnostics: no prompts, model text, credentials or raw network errors. */
export interface DiagnosticEntry {
  at: number;
  key: string;
  outcome: ProbeOutcome;
  agent?: string;
  revision?: string;
  probe_id?: string;
  probe_seq?: number;
  started_at?: number;
  finished_at?: number;
  mode?: RetryMode;
  consecutive_failures?: number;
  window_failures?: number;
  next_attempt_at?: number;
  reason?: string;
}

interface StoreState {
  version: 1;
  results: Record<string, ReadinessResult>;
  keys: Record<string, KeyPlan>;
  failure_window: FailureSample[];
  diagnostics: DiagnosticEntry[];
}

export type CommitDecision =
  | { kind: "passed"; result: ReadinessResult }
  | { kind: "failed"; result: ReadinessResult }
  | {
    kind: "network";
    /** Monotonic launch/预算 anchors; the hourly deadline counts from the actual start. */
    mono_started_at: number | null;
    mono_now: number;
  }
  | { kind: "blocked"; reason: string; retry_at: number }
  | { kind: "discard"; reason: string };

/** `1/2/4/8/16/32/60/60 s` for the 1st, 2nd, … consecutive network failure. */
export function normalRetryDelayMs(consecutiveFailures: number): number {
  const step = Math.max(1, Math.floor(consecutiveFailures));
  return Math.min(NORMAL_MAX_MS, NORMAL_BASE_MS * 2 ** (step - 1));
}

/** Failures whose completion lies in the open window `(now - 60 s, now]`. */
export function windowFailureCount(window: readonly FailureSample[], now: number): number {
  return window.filter((sample) => sample.at > now - WINDOW_MS).length;
}

/** Keep only the newest `WINDOW_SAMPLES` completions; stable on equal timestamps. */
export function trimWindow(window: readonly FailureSample[]): FailureSample[] {
  if (window.length <= WINDOW_SAMPLES) return [...window];
  return [...window].sort((a, b) => a.at - b.at).slice(-WINDOW_SAMPLES);
}

const NETWORK_FAILURE =
  /ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|fetch failed|socket hang up|getaddrinfo|connect(?:ion)? (?:refused|timed out|reset|closed|error)|network (?:error|unreachable|request failed)|TLS handshake|underlying connection/i;

/**
 * Only failures attributable to the network stage keep retrying (§26.3). A spent probe
 * budget or a plain non-zero exit without network evidence is a non-network terminal.
 */
export function classifyProbeFailure(run: PiRunResult): "network" | "failed" {
  return NETWORK_FAILURE.test(`${run.stderr}\n${run.stdout}`) ? "network" : "failed";
}

const emptyState = (): StoreState => ({ version: 1, results: {}, keys: {}, failure_window: [], diagnostics: [] });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * Durable readiness state: probe sequence, claim, retry plan, the数据根-wide 60 s failure
 * window and the final results. One file, one atomic rename per decision — a crash can
 * never leave a counted failure without its successor plan (§26.3).
 */
export class ReadinessPlanStore {
  private state: StoreState;
  private readonly file: string;
  private readonly legacy: string;

  constructor(dir: string, now = Date.now()) {
    this.file = path.join(dir, "plans.json");
    this.legacy = path.join(dir, "results.json");
    this.state = this.load();
    this.recover(now);
  }

  private load(): StoreState {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (isRecord(parsed) && parsed.version === 1) {
        return {
          version: 1,
          results: isRecord(parsed.results) ? parsed.results as Record<string, ReadinessResult> : {},
          keys: isRecord(parsed.keys) ? parsed.keys as Record<string, KeyPlan> : {},
          failure_window: Array.isArray(parsed.failure_window) ? parsed.failure_window as FailureSample[] : [],
          diagnostics: Array.isArray(parsed.diagnostics) ? parsed.diagnostics as DiagnosticEntry[] : [],
        };
      }
    } catch { /* first start or an unreadable file: fall through to the legacy results */ }
    const state = emptyState();
    try {
      // 0.5.4 kept only final results; they stay readable and seed the new state once.
      const legacy: unknown = JSON.parse(fs.readFileSync(this.legacy, "utf8"));
      if (isRecord(legacy)) state.results = legacy as Record<string, ReadinessResult>;
    } catch { /* nothing to migrate */ }
    return state;
  }

  private save(commit?: PromiseCommit) {
    this.state.diagnostics = this.state.diagnostics.slice(-DIAGNOSTIC_LIMIT);
    if (commit) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      atomic(this.file, JSON.stringify(this.state, null, 2) + "\n", commit);
    }
    else writeJson(this.file, this.state, 0o600);
  }

  private diagnose(entry: DiagnosticEntry) {
    this.state.diagnostics.push(entry);
  }

  /** A lost claim is not a failure: restore one immediately executable attempt (§26.3). */
  private recover(now: number) {
    let changed = false;
    for (const [key, plan] of Object.entries(this.state.keys)) {
      if (plan.phase !== "in_flight") continue;
      const claim = plan.claim;
      const { claim: _claim, ...rest } = plan;
      this.state.keys[key] = {
        ...rest,
        phase: "scheduled",
        next_attempt_at: now,
        preserve_ready: plan.preserve_ready,
      };
      this.diagnose({
        at: now,
        key,
        outcome: "recovered",
        probe_id: claim?.id,
        probe_seq: claim?.seq,
        ...(claim?.started_at != null ? { started_at: claim.started_at } : {}),
        mode: plan.mode,
        consecutive_failures: plan.consecutive_failures,
        window_failures: plan.window_failures,
        reason: claim?.started_at != null ? "in_flight_at_startup" : "claimed_at_startup",
      });
      changed = true;
    }
    if (changed) this.save();
  }

  result(key: string): ReadinessResult | undefined {
    return this.state.results[key];
  }

  plan(key: string): KeyPlan | undefined {
    return this.state.keys[key];
  }

  planKeys(): string[] {
    return Object.keys(this.state.keys);
  }

  resultKeys(): string[] {
    return Object.keys(this.state.results);
  }

  diagnostics(): readonly DiagnosticEntry[] {
    return this.state.diagnostics;
  }

  failureWindow(): readonly FailureSample[] {
    return this.state.failure_window;
  }

  /**
   * A key that needs a probe gets a durable due plan first, so a start blocked by a hard
   * gate leaves exactly one runnable item behind instead of an untracked attempt (§26.3).
   */
  ensureScheduled(key: string, preserveReady: boolean, now = Date.now()): KeyPlan {
    const existing = this.state.keys[key];
    if (existing) return existing;
    const plan: KeyPlan = {
      phase: "scheduled",
      next_attempt_at: now,
      consecutive_failures: 0,
      window_failures: 0,
      mode: "normal",
      last_failed_at: null,
      seq: 0,
      preserve_ready: preserveReady,
    };
    this.state.keys[key] = plan;
    this.save();
    return plan;
  }

  /** A background recheck keeps a passing result visible while its probe runs (0.5.4 behaviour). */
  markPreserve(key: string, preserveReady = true) {
    const plan = this.state.keys[key];
    if (!plan || plan.preserve_ready === preserveReady) return;
    plan.preserve_ready = preserveReady;
    this.save();
  }

  /** Persist the claim before any physical launch; a claim already in flight is a caller bug. */
  claim(key: string, target: { agent: string; revision: string }, preserveReady: boolean, now = Date.now(), commit?: PromiseCommit): ProbeClaim {
    const existing = this.state.keys[key];
    if (existing?.phase === "in_flight" && existing.claim)
      throw new Error(`readiness key ${key} already holds an in-flight probe ${existing.claim.seq}`);
    const plan: KeyPlan = existing ?? {
      phase: "scheduled",
      next_attempt_at: now,
      consecutive_failures: 0,
      window_failures: 0,
      mode: "normal",
      last_failed_at: null,
      seq: 0,
      preserve_ready: preserveReady,
    };
    const claim: ProbeClaim = {
      id: randomUUID(),
      seq: plan.seq + 1,
      claimed_at: now,
      started_at: null,
      mode: plan.mode,
      consecutive_failures: plan.consecutive_failures,
      window_failures: plan.window_failures,
      preserve_ready: preserveReady,
    };
    // The due time stays visible until the probe physically starts (§26.3 projection).
    const diagnostics = commit ? this.state.diagnostics.slice() : undefined;
    this.state.keys[key] = { ...plan, phase: "in_flight", seq: claim.seq, preserve_ready: preserveReady, claim };
    this.diagnose({
      at: now, key, outcome: "claimed", agent: target.agent, revision: target.revision,
      probe_id: claim.id, probe_seq: claim.seq, mode: plan.mode,
      consecutive_failures: plan.consecutive_failures, window_failures: plan.window_failures,
      ...(plan.next_attempt_at !== null ? { next_attempt_at: plan.next_attempt_at } : {}),
    });
    try { this.save(commit); }
    catch (error) {
      if (commit) {
        this.state.diagnostics = diagnostics!;
        if (existing) this.state.keys[key] = existing;
        else delete this.state.keys[key];
      }
      throw error;
    }
    return claim;
  }

  markStarted(key: string, claimId: string, now = Date.now()): boolean {
    const plan = this.state.keys[key];
    if (!plan?.claim || plan.claim.id !== claimId) return false;
    plan.claim.started_at = now;
    plan.next_attempt_at = null;
    const claim = plan.claim;
    this.diagnose({
      at: now, key, outcome: "started", probe_id: claim.id, probe_seq: claim.seq,
      started_at: now, mode: claim.mode,
      consecutive_failures: claim.consecutive_failures, window_failures: claim.window_failures,
    });
    this.save();
    return true;
  }

  /**
   * Finalize once: consume the claim, write the result, count a network failure in the
   * data-root window and persist the successor plan in the same atomic write.
   */
  commit(key: string, claimId: string, decision: CommitDecision, now = Date.now()): boolean {
    const plan = this.state.keys[key];
    if (!plan?.claim || plan.claim.id !== claimId) {
      // A cancelled, replaced or already-consumed sequence has no effect (§26.3).
      this.diagnose({ at: now, key, outcome: "discarded", reason: "stale_claim", probe_id: claimId });
      this.save();
      return false;
    }
    const claim = plan.claim;
    const base: Omit<DiagnosticEntry, "outcome"> = {
      at: now, key, probe_id: claim.id, probe_seq: claim.seq, finished_at: now,
      mode: claim.mode, ...(claim.started_at != null ? { started_at: claim.started_at } : {}),
    };
    const schedule = (fields: Partial<KeyPlan>, reason?: string, outcome: ProbeOutcome = "blocked") => {
      const { claim: _claim, ...rest } = plan;
      this.state.keys[key] = { ...rest, phase: "scheduled", claim: undefined, ...fields };
      const successor = this.state.keys[key];
      // The diagnostic reports the plan that was just stored: its mode and due time.
      this.diagnose({ ...base, ...(reason ? { reason } : {}), outcome,
        mode: successor.mode,
        consecutive_failures: successor.consecutive_failures,
        window_failures: successor.window_failures,
        ...(successor.next_attempt_at !== null ? { next_attempt_at: successor.next_attempt_at } : {}) });
    };
    switch (decision.kind) {
      case "passed":
        this.state.results[key] = decision.result;
        delete this.state.keys[key];
        this.diagnose({ ...base, outcome: "passed" });
        break;
      case "failed":
        this.state.results[key] = decision.result;
        delete this.state.keys[key];
        this.diagnose({ ...base, outcome: "failed" });
        break;
      case "network": {
        // A network failure keeps the target on `draft`; the stale pass no longer holds.
        delete this.state.results[key];
        this.state.failure_window = trimWindow([...this.state.failure_window, { id: claim.id, at: now }]);
        const windowFailures = windowFailureCount(this.state.failure_window, now);
        const consecutiveFailures = claim.consecutive_failures + 1;
        const mode: RetryMode = windowFailures > WINDOW_TOO_MANY ? "hourly" : "normal";
        const startedMono = decision.mono_started_at;
        // The hourly interval counts from the actual start, not the failure completion.
        const hourlyDelay = startedMono === null
          ? (claim.started_at === null ? HOURLY_MS : Math.max(0, claim.started_at + HOURLY_MS - now))
          // Monotonic readings are fractional; the persisted deadline stays whole UTC milliseconds.
          : Math.max(0, Math.round(startedMono + HOURLY_MS - decision.mono_now));
        const nextAttemptAt = now + (mode === "hourly" ? hourlyDelay : normalRetryDelayMs(consecutiveFailures));
        schedule({
          consecutive_failures: consecutiveFailures,
          window_failures: windowFailures,
          mode,
          last_failed_at: now,
          next_attempt_at: nextAttemptAt,
          preserve_ready: false,
        }, undefined, "network");
        break;
      }
      case "blocked":
        // A hard gate that never let the probe run is not a probe and not a failure.
        schedule({ next_attempt_at: decision.retry_at }, decision.reason, "blocked");
        break;
      case "discard":
        schedule({ next_attempt_at: now }, decision.reason, "discarded");
        break;
    }
    this.save();
    return true;
  }

  /** Record a hard-gate block without creating or advancing a probe plan. */
  recordBlocked(key: string, reason: string, now = Date.now()) {
    this.diagnose({ at: now, key, outcome: "blocked", reason });
    this.save();
  }

  /** No valid target uses this key any more: drop the plan, the claim and any stale result. */
  purge(key: string, reason = "no_targets", now = Date.now()) {
    if (!this.state.keys[key] && !this.state.results[key]) return;
    const plan = this.state.keys[key];
    delete this.state.keys[key];
    delete this.state.results[key];
    this.diagnose({
      at: now, key, outcome: "purged", reason,
      ...(plan?.claim ? { probe_id: plan.claim.id, probe_seq: plan.claim.seq } : {}),
    });
    this.save();
  }
}
