import { createHash } from "node:crypto";
import { platform } from "../platform/index.ts";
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
  writeJson,
  type Patch,
  type RevisionInfo,
} from "../agents/directory-store.ts";
import type { ConnectionManager, PublicConnection } from "../connections/manager.ts";
import { runPi } from "../connections/health.ts";
import type { ActivityRegistry } from "../daemon/activity.ts";
import { HARNESS_EXTENSION } from "../environment/pi-launch-spec.ts";
import { piExec } from "../environment/runtime-binaries.ts";
import { hasLocalModelEndpoint } from "../environment/local-model-endpoint.ts";
import { fail } from "../ops/errors.ts";
import { deadline } from "../ops/wait.ts";

const READINESS = path.join(STATE, "readiness");
const RESULTS = path.join(READINESS, "results.json");

export interface ReadinessResult {
  passed: boolean;
  error?: string;
  tested_at: number;
  generation: number;
}

export type Readiness = "draft" | "degraded" | "testing" | "ready" | "test_failed";
export interface ReadinessStatus {
  readiness: Readiness;
  reason?: string;
  last_test?: ReadinessResult;
}

interface InflightTest {
  promise: Promise<void>;
  preserveReady: boolean;
}

const readResults = (): Record<string, ReadinessResult> => {
  try {
    const value = JSON.parse(fs.readFileSync(RESULTS, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
};

const boundedError = (value: unknown) => String(value || "Readiness test failed").slice(0, 8192);

export class ReadinessService {
  private readonly connections: ConnectionManager;
  private readonly inflight = new Map<string, InflightTest>();
  private readonly retryAfter = new Map<string, number>();

  private readonly admission: ActivityRegistry;
  constructor(connections: ConnectionManager, admission: ActivityRegistry) {
    this.admission = admission;
    this.connections = connections;
    platform.createPrivateDirectory(READINESS);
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
    let result = readResults()[key];
    const initialized = name === JAXON ? jaxonInitialization(cur.dir)?.probe : undefined;
    if (initialized?.key === key && (!result || initialized.tested_at >= result.tested_at)) {
      result = { passed: true, tested_at: initialized.tested_at, generation: initialized.generation };
    }
    return { cur, settings, connection, key, result };
  }

  isReady(name: string, cur: RevisionInfo): boolean {
    const config = this.configuration(name, cur);
    try {
      const running = this.inflight.get(config.key);
      return hasDefaultModel(config.settings) && !this.degradedReason(cur.dir, config.settings, config.connection) &&
        !!config.result?.passed && (!running || running.preserveReady);
    } catch { return false; }
  }

  private degradedReason(dir: string, settings: ReturnType<typeof settingsOf>, connection: string | null) {
    if (connection) {
      if (this.connections.getStatus(connection) === "expired") return `Connection ${connection} is expired`;
    } else if (!hasLocalModelEndpoint(dir, settings.defaultProvider, settings.defaultModel)) {
      return "No provider connection is configured";
    }
  }

  status(name: string): ReadinessStatus {
    const config = this.configuration(name);
    if (!hasDefaultModel(config.settings)) {
      return { readiness: "draft", reason: "defaultProvider and defaultModel are required" };
    }
    const reason = this.degradedReason(config.cur.dir, config.settings, config.connection);
    if (reason) return { readiness: "degraded", reason };

    const running = this.inflight.get(config.key);
    if (running && !(running.preserveReady && config.result?.passed)) {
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
    const retryAt = this.retryAfter.get(config.key) ?? 0;
    if (!running && Date.now() >= retryAt) this.start(name, config.key, false);
    return { readiness: "testing", reason: running || Date.now() >= retryAt ? "Readiness test scheduled" : "Readiness retry is backing off" };
  }

  async test(name: string, waitMs = 30_000): Promise<ReadinessStatus> {
    const config = this.configuration(name);
    if (!hasDefaultModel(config.settings))
      fail("NO_MODEL", `Preset ${name} has no defaultProvider/defaultModel`, { agent: name });
    const reason = this.degradedReason(config.cur.dir, config.settings, config.connection);
    if (reason) return { readiness: "degraded", reason };
    const running = this.inflight.get(config.key) ?? this.start(name, config.key, false);
    if (waitMs === 0) return this.status(name);
    let cancel: (() => void) | undefined;
    try {
      await Promise.race([running.promise, new Promise<void>((resolve) => { cancel = deadline(waitMs, resolve); })]);
    } finally { cancel?.(); }
    return this.status(name);
  }

  ensure(name: string, backgroundRecheck = false): void {
    const config = this.configuration(name);
    if (!hasDefaultModel(config.settings)) return;
    if (this.inflight.has(config.key) || this.degradedReason(config.cur.dir, config.settings, config.connection)) return;
    if (!config.result || backgroundRecheck)
      this.start(name, config.key, backgroundRecheck && Boolean(config.result?.passed));
  }

  private start(name: string, key: string, preserveReady: boolean): InflightTest {
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const done = this.admission.tryEnter(`readiness:${key}`);
    if (!done) return { promise: Promise.resolve(), preserveReady };
    const running: InflightTest = {
      promise: Promise.resolve(),
      preserveReady,
    };
    running.promise = this.execute(name, key).catch(console.error).finally(() => {
      if (this.inflight.get(key) === running) this.inflight.delete(key);
      done();
    });
    this.inflight.set(key, running);
    return running;
  }

  private saveResult(key: string, result: ReadinessResult) {
    const results = readResults();
    results[key] = result;
    writeJson(RESULTS, results);
  }

  private async probeSnapshot(snapshot: string, runDir: string) {
    const settings = settingsOf(snapshot);
    if (!hasDefaultModel(settings)) throw new Error("NO_MODEL");
    const args = [...piExec(), "--print", "--mode", "json", "--no-session", "--no-tools", "--no-approve", "--no-context-files",
      "--no-skills", "--no-extensions", "--no-prompt-templates", "--no-themes", "-e", HARNESS_EXTENSION, "--", "Reply with OK."];
    let stop: unknown;
    const run = await runPi(args, snapshot, path.join(runDir, "home"), path.join(runDir, "workspace"), 60_000, {
      JAXON_READINESS_PROVIDER: settings.defaultProvider,
      JAXON_READINESS_MODEL: settings.defaultModel,
    }, line => {
      try {
        const event = JSON.parse(line);
        if (event.type === "message_end" && event.message?.role === "assistant") stop = event.message.stopReason;
      } catch {}
    });
    return { run, passed: !run.error && !run.timed_out && run.code === 0 && (stop === "stop" || stop === "length") };
  }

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

  private async execute(name: string, key: string): Promise<void> {
    let runDir: string | undefined;
    let generation = 0;
    try {
      runDir = scratchDirectory("readiness");
      const snapshot = path.join(runDir, "preset-snapshot");
      const frozen = await snapshotRevision(name, snapshot);
      generation = frozen.connection ? this.connections.get(frozen.connection).generation : 0;
      // A concurrent revision switch gets its own key and its own test; never attribute
      // a snapshot to the stale key captured before the preset lock was acquired.
      if (this.detectionKey(snapshot, frozen.connection) !== key) return;

      const settings = settingsOf(snapshot);
      if (this.degradedReason(snapshot, settings, frozen.connection)) return;
      const { run, passed } = await this.probeSnapshot(snapshot, runDir);
      if (run.timed_out || run.error) {
        // A process-level failure is inconclusive: preserve the previous result and back off.
        this.retryAfter.set(key, Date.now() + 30_000);
        return;
      }
      this.retryAfter.delete(key);
      const error = passed ? undefined : boundedError(
        run.stderr.trim() || run.stdout.trim()
          || `Pi exited with ${run.signal ? `signal ${run.signal}` : `code ${String(run.code)}`}`,
      );
      this.saveResult(key, {
        passed,
        ...(error ? { error } : {}),
        tested_at: Date.now(),
        generation,
      });
    } catch (e) {
      this.saveResult(key, {
        passed: false,
        error: boundedError(e instanceof Error ? e.message : e),
        tested_at: Date.now(),
        generation,
      });
    } finally {
      if (runDir) fs.rmSync(runDir, { recursive: true, force: true });
    }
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
