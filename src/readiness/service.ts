import { sessionSourceKind } from "../sessions/source-kind.ts";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { platform } from "../platform/index.ts";
import { childMismatch, forgetExitedChild, registerChild, registeredChildren, type ChildRegistration } from "../platform/children.ts";
import { scratchDirectory } from "../platform/temporary.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  current,
  harnessOf,
  hasDefaultModel,
  jaxonInitialization,
  JAXON,
  listPresets,
  settingsOf,
  snapshotRevision,
  STATE,
  type Patch,
  type RevisionInfo,
} from "../agents/directory-store.ts";
import type { ConnectionManager, PublicConnection } from "../connections/manager.ts";
import { runPi } from "../connections/health.ts";
import { BAILIAN, probeBailian } from "../connections/bailian.ts";
import type { ActivityRegistry } from "../daemon/activity.ts";
import { HARNESS_EXTENSION } from "../environment/pi-launch-spec.ts";
import { piExec } from "../environment/runtime-binaries.ts";
import { hasLocalModelEndpoint } from "../environment/local-model-endpoint.ts";
import type { PromiseCommit } from "../ops/promise.ts";
import { fail } from "../ops/errors.ts";
import { deadline } from "../ops/wait.ts";
import {
  ReadinessPlanStore,
  PROBE_BUDGET_MS,
  classifyProbeFailure,
  type CommitDecision,
  type KeyPlan,
  type ProbeClaim,
  type ReadinessResult,
  type RetryMode,
} from "./plan-store.ts";

export type { ReadinessResult } from "./plan-store.ts";

const READINESS = path.join(STATE, "readiness");
/**
 * Safety net for due plans that a hard gate refused or that an event, not a deadline,
 * released. Deadlines themselves are started by an exact one-shot timer so that a due
 * probe never waits for the next tick (§26.3).
 */
const PUMP_MS = 500;
/** A hard gate that refuses to launch the probe is retried soon, without counting a failure. */
const BLOCKED_RETRY_MS = 5_000;
const BLOCKED_NOTE_MS = 60_000;
const TARGET_TTL_MS = 1_000;

export type Readiness = "draft" | "degraded" | "testing" | "ready" | "test_failed";

/** §26.3 `readiness.retry`: the persisted retry chain of one detection key. */
export interface ReadinessRetry {
  reason: "network";
  consecutive_failures: number;
  window_failures: number;
  mode: RetryMode;
  last_failed_at: number;
  phase: "scheduled" | "in_flight";
  /** Present only while scheduled; a claimed-but-not-started probe still projects `scheduled`. */
  next_attempt_at?: number;
}

export interface ReadinessStatus {
  readiness: Readiness;
  reason?: string;
  last_test?: ReadinessResult;
  retry?: ReadinessRetry;
}

/** A preset revision that currently depends on one detection key. */
interface ReadyTarget {
  agent: string;
  revision: string;
}

interface RunningProbe {
  key: string;
  claim: ProbeClaim;
  /** Monotonic launch time; the hourly interval counts from the actual start. */
  monoStartedAt: number | null;
  promise: Promise<void>;
}

const boundedError = (value: unknown) => String(value || "Readiness test failed").slice(0, 8192);

const probeInstance = (claimId: string) => `readiness-probe-${claimId}`;

/**
 * A crashed daemon may have left its probe running. Kill the registered probe children
 * before the lost claims are recovered, so an old sequence can neither run nor submit.
 */
function reapStaleProbeChildren() {
  for (const child of registeredChildren(STATE)) {
    if (child.kind !== "readiness-probe") continue;
    if (!childMismatch(child)) {
      try {
        if (platform.signalIdentifiedProcess) platform.signalIdentifiedProcess(child, "SIGKILL");
        else platform.signalProcess(child.pid, "SIGKILL");
      } catch { /* already gone or inaccessible */ }
      setTimeout(() => forgetExitedChild(STATE, child), 1_000).unref();
    }
    forgetExitedChild(STATE, child);
  }
}

const projectedInFlight = (plan: KeyPlan) => plan.phase === "in_flight" && plan.claim?.started_at != null;

/** The public `readiness.retry` projection of one persisted plan (§26.3). */
export const retryStatus = (plan: KeyPlan): ReadinessRetry => {
  const inFlight = projectedInFlight(plan);
  return {
    reason: "network",
    consecutive_failures: plan.consecutive_failures,
    window_failures: plan.window_failures,
    mode: plan.mode,
    last_failed_at: plan.last_failed_at ?? plan.claim?.claimed_at ?? Date.now(),
    phase: inFlight ? "in_flight" : "scheduled",
    ...(inFlight || plan.next_attempt_at === null ? {} : { next_attempt_at: plan.next_attempt_at }),
  };
};

async function waitAtMost(promise: Promise<void>, ms: number): Promise<void> {
  let cancel: (() => void) | undefined;
  try {
    await Promise.race([promise, new Promise<void>((resolve) => { cancel = deadline(ms, resolve); })]);
  } finally { cancel?.(); }
}

export class ReadinessService {
  private readonly connections: ConnectionManager;
  private readonly admission: ActivityRegistry;
  private readonly plans: ReadinessPlanStore;
  private readonly probes = new Map<string, RunningProbe>();
  private readonly probeChildren = new Set<ChildRegistration>();
  private readonly blockedUntil = new Map<string, number>();
  private readonly blockedNotes = new Map<string, { reason: string; at: number }>();
  private targetsCache: { at: number; byKey: Map<string, ReadyTarget[]> } | null = null;
  private readonly pumpTimer: NodeJS.Timeout;
  private dueTimer: NodeJS.Timeout | null = null;
  private dueAt: number | null = null;
  private stopped = false;

  /** Supervisor hook: revisions of pending source switches waiting for readiness (§16.14). */
  pendingTargets?: () => ReadyTarget[];
  /** Supervisor hook: re-evaluate pending source switches after a probe settled. */
  onSettled?: () => void;

  constructor(connections: ConnectionManager, admission: ActivityRegistry) {
    this.admission = admission;
    this.connections = connections;
    platform.createPrivateDirectory(READINESS);
    reapStaleProbeChildren();
    this.plans = new ReadinessPlanStore(READINESS);
    this.pumpTimer = setInterval(() => this.pump(), PUMP_MS);
    this.pumpTimer.unref?.();
    // A graceful stop or re-exec must not leave this process's probe running.
    process.once("exit", () => this.killProbeChildren());
    setImmediate(() => this.pump());
  }

  stop() {
    this.stopped = true;
    clearInterval(this.pumpTimer);
    if (this.dueTimer) clearTimeout(this.dueTimer);
    this.dueTimer = null;
    this.dueAt = null;
  }

  private killProbeChildren() {
    for (const child of this.probeChildren) {
      try {
        if (platform.signalIdentifiedProcess) platform.signalIdentifiedProcess(child, "SIGKILL");
        else platform.signalProcess(child.pid, "SIGKILL");
      } catch { /* already exited or inaccessible */ }
    }
  }

  private detectionKey(dir: string, connectionOverride?: string | null): string {
    const settings = settingsOf(dir);
    const modelsFile = path.join(dir, "models.json");
    let models: unknown = null;
    try {
      const raw = fs.readFileSync(modelsFile, "utf8");
      try { models = JSON.parse(raw); } catch { models = { raw }; }
    } catch {}
    const digest = createHash("sha256").update(JSON.stringify({
      // Invalidate probes that could pass with Pi's fallback model.
      probeVersion: 2,
      defaultProvider: settings.defaultProvider ?? null,
      defaultModel: settings.defaultModel ?? null,
      defaultThinkingLevel: settings.defaultThinkingLevel ?? null,
      models,
    })).digest("hex");
    const connection = connectionOverride === undefined ? harnessOf(dir).connection : connectionOverride;
    return `${digest}|${connection ?? "none"}`;
  }

  private configuration(name: string, cur = current(name)) {
    const settings = settingsOf(cur.dir);
    const connection = harnessOf(cur.dir).connection;
    const key = this.detectionKey(cur.dir, connection);
    let result = this.plans.result(key);
    const initialized = name === JAXON ? jaxonInitialization(cur.dir)?.probe : undefined;
    if (initialized?.key === key && (!result || initialized.tested_at >= result.tested_at)) {
      result = { passed: true, tested_at: initialized.tested_at, generation: initialized.generation };
    }
    return { cur, settings, connection, key, result };
  }

  isReady(name: string, cur: RevisionInfo): boolean {
    const config = this.configuration(name, cur);
    try {
      if (sessionSourceKind(config.settings) !== "pi") return this.nativeStatus(config.settings, config.connection).readiness === "ready";
      if (!hasDefaultModel(config.settings)) return false;
      if (this.degradedReason(cur.dir, config.settings, config.connection)) return false;
      const plan = this.plans.plan(config.key);
      if (plan && plan.consecutive_failures > 0) return false;
      return Boolean(config.result?.passed);
    } catch { return false; }
  }

  private degradedReason(dir: string, settings: ReturnType<typeof settingsOf>, connection: string | null) {
    if (connection) {
      if (this.connections.getStatus(connection) === "expired") return `Connection ${connection} is expired`;
    } else if (!hasLocalModelEndpoint(dir, settings.defaultProvider, settings.defaultModel)) {
      return "No provider connection is configured";
    }
  }

  private nativeStatus(settings: any, connection: string | null): ReadinessStatus {
    const candidate = connection ? this.connections.getNative(connection) : null;
    if (!candidate || sessionSourceKind(settings) !== candidate.kind) return { readiness: "degraded", reason: "BACKEND_UNAVAILABLE" };
    if (candidate.enabled && candidate.terms_confirmed && candidate.native_cli.check_state === "ready") return { readiness: "ready" };
    return { readiness: "degraded", reason: candidate.native_cli.reason_code ?? candidate.native_cli.check_state };
  }

  status(name: string): ReadinessStatus {
    const config = this.configuration(name);
    if (sessionSourceKind(config.settings) !== "pi") return this.nativeStatus(config.settings, config.connection);
    if (!hasDefaultModel(config.settings)) {
      return { readiness: "draft", reason: "defaultProvider and defaultModel are required" };
    }
    const reason = this.degradedReason(config.cur.dir, config.settings, config.connection);
    if (reason) return { readiness: "degraded", reason };

    const plan = this.plans.plan(config.key);
    if (plan && plan.consecutive_failures > 0) {
      // From the first network failure until the next final decision the target stays `draft`.
      return { readiness: "draft", retry: retryStatus(plan) };
    }
    if (plan) {
      if (plan.preserve_ready && config.result?.passed)
        return { readiness: "ready", last_test: config.result };
      return { readiness: "testing", ...(config.result ? { last_test: config.result } : {}) };
    }
    if (config.result?.passed) return { readiness: "ready", last_test: config.result };
    if (config.result) {
      return {
        readiness: "test_failed",
        ...(config.result.error ? { reason: config.result.error } : {}),
        last_test: config.result,
      };
    }
    // An untested preset starts its first probe on read, exactly like 0.5.4.
    this.startProbe({ agent: name, revision: config.cur.rev }, config.key, false);
    return { readiness: "testing", reason: "Readiness test scheduled" };
  }

  async test(name: string, waitMs = 30_000, commit?: PromiseCommit): Promise<ReadinessStatus> {
    const config = this.configuration(name);
    if (sessionSourceKind(config.settings) !== "pi") return this.nativeStatus(config.settings, config.connection);
    if (!hasDefaultModel(config.settings))
      fail("NO_MODEL", `Preset ${name} has no defaultProvider/defaultModel`, { agent: name });
    const reason = this.degradedReason(config.cur.dir, config.settings, config.connection);
    if (reason) return { readiness: "degraded", reason };
    const plan = this.plans.plan(config.key);
    // A planned retry is reported as-is: a manual test neither accelerates nor duplicates it.
    if (plan && plan.consecutive_failures > 0) {
      const running = this.probes.get(config.key);
      if (running && projectedInFlight(plan) && waitMs > 0) await waitAtMost(running.promise, waitMs);
      return this.status(name);
    }
    const probe = this.probes.get(config.key)?.promise
      ?? this.startProbe({ agent: name, revision: config.cur.rev }, config.key, false, commit);
    if (waitMs === 0) return this.status(name);
    await waitAtMost(probe, waitMs);
    return this.status(name);
  }

  ensure(name: string, backgroundRecheck = false): void {
    const config = this.configuration(name);
    if (!hasDefaultModel(config.settings)) return;
    if (this.degradedReason(config.cur.dir, config.settings, config.connection)) return;
    const existing = this.plans.plan(config.key);
    if (existing) {
      if (backgroundRecheck) this.plans.markPreserve(config.key, true);
      return;
    }
    if (!config.result || backgroundRecheck)
      this.startProbe({ agent: name, revision: config.cur.rev }, config.key,
        backgroundRecheck && Boolean(config.result?.passed));
  }

  /** Starts one probe per detection key; concurrent callers share the running probe. */
  private startProbe(target: ReadyTarget, key: string, preserveReady: boolean, commit?: PromiseCommit): Promise<void> {
    const existing = this.probes.get(key);
    if (existing) return existing.promise;
    if (!commit) {
      this.plans.ensureScheduled(key, preserveReady);
      if (preserveReady) this.plans.markPreserve(key, true);
    }
    const leave = this.admission.tryEnter(`readiness:${key}`);
    if (!leave) {
      if (commit) { this.admission.assertOpen(); return Promise.resolve(); }
      this.noteBlocked(key, "admission"); this.armDue(); return Promise.resolve();
    }
    let claim: ProbeClaim;
    try { claim = this.plans.claim(key, target, preserveReady, Date.now(), commit); }
    catch (error) {
      if (commit) { leave(); throw error; }
      // An orphaned persisted claim has no live probe behind it: discard it, never launch twice.
      const orphan = this.plans.plan(key)?.claim;
      if (orphan) this.plans.commit(key, orphan.id, { kind: "discard", reason: "orphan_claim" });
      leave();
      this.armDue();
      console.error("Claiming a readiness probe", error);
      return Promise.resolve();
    }
    this.blockedUntil.delete(key);
    const probe: RunningProbe = { key, claim, monoStartedAt: null, promise: Promise.resolve() };
    probe.promise = this.execute(target, key, probe)
      .catch((error) => console.error("Readiness probe", key, error))
      .finally(() => {
        if (this.probes.get(key) === probe) this.probes.delete(key);
        leave();
        // The decision persisted a successor plan: its deadline is what starts next.
        this.armDue();
      });
    this.probes.set(key, probe);
    return probe.promise;
  }

  private noteBlocked(key: string, reason: string) {
    const now = Date.now();
    const previous = this.blockedNotes.get(key);
    if (previous && previous.reason === reason && now - previous.at < BLOCKED_NOTE_MS) return;
    this.blockedNotes.set(key, { reason, at: now });
    this.plans.recordBlocked(key, reason, now);
  }

  /** A key may serve several presets, so every pending switch re-reads its own readiness. */
  private notifySettled() {
    try { this.onSettled?.(); }
    catch (error) { console.error("Settling readiness switches", error); }
  }

  /**
   * Every valid target revision of a detection key, read from disk, bypassing the cache so
   * a revision replaced a moment ago is already gone. An unreadable roster keeps the
   * historical behaviour: the decision is committed and the next pump re-checks the key.
   */
  private hasLiveTargets(key: string): boolean {
    try { return (this.targets(Date.now(), true).get(key)?.length ?? 0) > 0; }
    catch { return true; }
  }

  /**
   * Finalize only while the key still has a valid target (§26.3). A decision of a probe
   * whose last target was replaced or removed must not reach the key at all: no result, no
   * failure count, no successor plan, so a re-registered target cannot inherit it. The
   * plan, the in-flight qualification and any stale result are dropped instead.
   */
  private decide(key: string, probe: RunningProbe, decision: CommitDecision): boolean {
    if (this.hasLiveTargets(key)) return this.plans.commit(key, probe.claim.id, decision);
    // Consume the claim first so the late decision is audited (a plan already gone reports
    // the stale sequence), then drop the plan and any stale result of the key (§26.3).
    this.plans.commit(key, probe.claim.id, { kind: "discard", reason: "no_targets" });
    this.blockedUntil.delete(key);
    this.blockedNotes.delete(key);
    this.plans.purge(key, "no_targets");
    return false;
  }

  /** The revision still has to be the one that asked: a key changed mid-run is discarded. */
  private async execute(target: ReadyTarget, key: string, probe: RunningProbe): Promise<void> {
    let runDir: string | undefined;
    let registration: ChildRegistration | undefined;
    try {
      runDir = scratchDirectory("readiness");
      const snapshot = path.join(runDir, "preset-snapshot");
      const frozen = await snapshotRevision(target.agent, snapshot, target.revision);
      const generation = frozen.connection ? this.connections.get(frozen.connection).generation : 0;
      if (this.detectionKey(snapshot, frozen.connection) !== key) {
        this.blockedUntil.set(key, Date.now() + BLOCKED_RETRY_MS);
        this.decide(key, probe, { kind: "discard", reason: "detection_key_changed" });
        return;
      }
      const settings = settingsOf(snapshot);
      if (this.degradedReason(snapshot, settings, frozen.connection)) {
        this.blockedUntil.set(key, Date.now() + BLOCKED_RETRY_MS);
        this.decide(key, probe, { kind: "discard", reason: "degraded" });
        return;
      }
      // The claim exists before this point; the launch time is durable before the process exists.
      probe.monoStartedAt = performance.now();
      if (!this.plans.markStarted(key, probe.claim.id, Date.now())) return;
      const { run, passed } = await this.probeSnapshot(snapshot, runDir, (pid) => {
        registration = registerChild(STATE, pid, { kind: "readiness-probe", instance_id: probeInstance(probe.claim.id) });
        if (registration) this.probeChildren.add(registration);
      });
      const now = Date.now();
      if (run.error) {
        // The probe never physically started: a hard gate, not a probe result.
        this.noteBlocked(key, "probe_start_failed");
        this.blockedUntil.set(key, now + BLOCKED_RETRY_MS);
        this.decide(key, probe, { kind: "blocked", reason: "probe_start_failed", retry_at: now + BLOCKED_RETRY_MS });
        return;
      }
      if (passed) {
        if (this.decide(key, probe, { kind: "passed", result: { passed: true, tested_at: now, generation } }))
          this.notifySettled();
        return;
      }
      const error = boundedError(
        run.stderr.trim() || run.stdout.trim()
          || `Pi exited with ${run.signal ? `signal ${run.signal}` : `code ${String(run.code)}`}`,
      );
      if (classifyProbeFailure(run) === "network") {
        this.decide(key, probe, {
          kind: "network",
          mono_started_at: probe.monoStartedAt,
          mono_now: performance.now(),
        });
        return;
      }
      if (this.decide(key, probe, { kind: "failed", result: { passed: false, error, tested_at: now, generation } }))
        this.notifySettled();
    } catch (error) {
      // An unexpected snapshot or start error is not a network failure and not a verdict.
      this.noteBlocked(key, "probe_error");
      this.blockedUntil.set(key, Date.now() + BLOCKED_RETRY_MS);
      this.decide(key, probe, { kind: "blocked", reason: "probe_error", retry_at: Date.now() + BLOCKED_RETRY_MS });
      throw error;
    } finally {
      if (registration) {
        this.probeChildren.delete(registration);
        forgetExitedChild(STATE, registration);
      }
      if (runDir) fs.rmSync(runDir, { recursive: true, force: true });
    }
  }

  private async probeSnapshot(snapshot: string, runDir: string, onSpawn?: (pid: number | null) => void) {
    const settings = settingsOf(snapshot);
    if (!hasDefaultModel(settings)) throw new Error("NO_MODEL");
    if (settings.defaultProvider === BAILIAN) {
      const model = settings.defaultModel;
      let baseUrl = "";
      try {
        const value = JSON.parse(fs.readFileSync(path.join(snapshot, "models.json"), "utf8"))?.providers?.[BAILIAN]?.baseUrl;
        if (typeof value === "string") baseUrl = value;
      } catch { /* An absent or malformed provider declaration fails as an invalid endpoint. */ }
      const result = await probeBailian(path.join(snapshot, "auth.json"), baseUrl, model, PROBE_BUDGET_MS);
      return { passed: result.ok, run: { code: result.ok ? 0 : 1, signal: null, stdout: "",
        stderr: result.ok ? "" : `Bailian: ${result.reason}`, timed_out: !result.ok && result.reason === "network" } };
    }
    const args = [...piExec(), "--print", "--mode", "json", "--no-session", "--no-tools", "--no-approve", "--no-context-files",
      "--no-skills", "--no-extensions", "--no-prompt-templates", "--no-themes", "-e", HARNESS_EXTENSION, "--", "Reply with OK."];
    let stop: unknown;
    const run = await runPi(args, snapshot, path.join(runDir, "home"), path.join(runDir, "workspace"), PROBE_BUDGET_MS, {
      JAXON_READINESS_PROVIDER: settings.defaultProvider,
      JAXON_READINESS_MODEL: settings.defaultModel,
    }, line => {
      try {
        const event = JSON.parse(line);
        if (event.type === "message_end" && event.message?.role === "assistant") stop = event.message.stopReason;
      } catch {}
    }, undefined, undefined, onSpawn ? (child) => onSpawn(child.pid ?? null) : undefined);
    return { run, passed: !run.error && !run.timed_out && run.code === 0 && (stop === "stop" || stop === "length") };
  }

  /**
   * `init_jaxon` keeps its synchronous commit gate: no plan, no retry task, no window
   * entry; an unregistered candidate that fails is simply retried by its caller (§16.15.4).
   */
  async probeCandidate(base: RevisionInfo, patch: Patch, connection?: PublicConnection) {
    const runDir = scratchDirectory("readiness");
    try {
      const snapshot = path.join(runDir, "preset-snapshot");
      const frozen = await snapshotRevision(JAXON, snapshot, base.rev, patch);
      if (connection) this.connections.stageProbeCredential(connection, path.join(snapshot, "auth.json"));
      const key = this.detectionKey(snapshot, frozen.connection);
      const outcome = await this.probeSnapshot(snapshot, runDir).catch(() => undefined);
      if (!outcome) return { passed: false as const, reason: "probe_start_failed", diagnostic: null };
      const { run, passed } = outcome;
      if (!passed) {
        const reason = run.timed_out ? "probe_timeout" : run.error ? "probe_start_failed" : "model_probe_failed";
        return { passed: false as const, reason, diagnostic: { exit_code: run.code, signal: run.signal } };
      }
      return { passed: true as const, probe: { key,
        tested_at: Date.now(), generation: connection?.generation ?? 0 } };
    } finally { fs.rmSync(runDir, { recursive: true, force: true }); }
  }

  /** Every valid target of every detection key: current revisions plus pending switches. */
  private targets(now: number, refresh = false): Map<string, ReadyTarget[]> {
    const cached = this.targetsCache;
    if (!refresh && cached && now - cached.at < TARGET_TTL_MS) return cached.byKey;
    const byKey = new Map<string, ReadyTarget[]>();
    const add = (agent: string, revision: string) => {
      try {
        const cur = current(agent, revision);
        if (!hasDefaultModel(settingsOf(cur.dir))) return;
        const key = this.detectionKey(cur.dir, harnessOf(cur.dir).connection);
        const list = byKey.get(key) ?? [];
        if (!list.some((target) => target.agent === agent && target.revision === revision))
          list.push({ agent, revision });
        byKey.set(key, list);
      } catch { /* a deleted preset or revision is not a target */ }
    };
    for (const preset of listPresets()) add(preset.name, preset.revision);
    for (const target of this.pendingTargets?.() ?? []) add(target.agent, target.revision);
    this.targetsCache = { at: now, byKey };
    return byKey;
  }

  /**
   * Starts due plans, ends keys nothing uses and keeps retrying while the daemon runs —
   * even when no client reads the readiness state (§26.3 "永不停止").
   */
  private pump() {
    // §7.2 / 停机 / Node 不可用: a closed admission gate keeps plans due without counting them.
    if (this.admission.closed) return;
    const now = Date.now();
    let targets = this.targets(now);
    const known = new Set([...this.plans.planKeys(), ...this.plans.resultKeys()]);
    const missing = [...known].filter((key) => !targets.has(key));
    if (missing.length) {
      // Endings are destructive: confirm against freshly read presets, not a cached roster.
      targets = this.targets(now, true);
      for (const key of missing) if (!targets.has(key)) this.plans.purge(key);
    }
    for (const [key, list] of targets) {
      const plan = this.plans.plan(key);
      if (!plan || plan.phase !== "scheduled") continue;
      if (plan.next_attempt_at !== null && plan.next_attempt_at > now) continue;
      if (this.probes.has(key)) continue;
      if ((this.blockedUntil.get(key) ?? 0) > now) continue;
      const target = list.find((candidate) => this.targetUsable(candidate));
      // A degraded target (expired connection, no endpoint) waits for its own event.
      if (!target) continue;
      void this.startProbe(target, key, plan.preserve_ready);
    }
    this.armDue();
  }

  /**
   * Arm the exact deadline of the earliest planned start (§26.3). A timer already armed for
   * the same deadline is kept, and a deadline that is already due never cancels an armed
   * timer: a probe settling at the deadline must not postpone the start it asked for.
   */
  private armDue() {
    if (this.stopped) return;
    const now = Date.now();
    let due: number | null = null;
    for (const key of this.plans.planKeys()) {
      const plan = this.plans.plan(key);
      if (!plan || plan.phase !== "scheduled" || plan.next_attempt_at === null) continue;
      const at = Math.max(plan.next_attempt_at, this.blockedUntil.get(key) ?? 0);
      if (due === null || at < due) due = at;
    }
    if (due === null) {
      if (this.dueTimer) { clearTimeout(this.dueTimer); this.dueTimer = null; this.dueAt = null; }
      return;
    }
    // A plan that is already due was just refused by a pump (hard gate, no usable target):
    // the safety-net interval retries it, a zero-delay timer would only spin.
    if (due <= now) return;
    if (this.dueTimer && this.dueAt === due) return;
    if (this.dueTimer) clearTimeout(this.dueTimer);
    this.dueAt = due;
    this.dueTimer = setTimeout(() => { this.dueTimer = null; this.dueAt = null; this.pump(); }, due - now);
    this.dueTimer.unref?.();
  }

  private targetUsable(target: ReadyTarget): boolean {
    try {
      const cur = current(target.agent, target.revision);
      const settings = settingsOf(cur.dir);
      if (!hasDefaultModel(settings)) return false;
      return !this.degradedReason(cur.dir, settings, harnessOf(cur.dir).connection);
    } catch { return false; }
  }

  async onConnectionChanged(connectionId: string): Promise<void> {
    for (const preset of listPresets()) {
      if (preset.connection !== connectionId) continue;
      const config = this.configuration(preset.name);
      if (!hasDefaultModel(config.settings)) continue;
      this.ensure(preset.name, Boolean(config.result));
    }
  }

  async recheckAgent(name: string): Promise<void> {
    if (!listPresets().some((preset) => preset.name === name)) return;
    this.ensure(name, true);
  }
}
