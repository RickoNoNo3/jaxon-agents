import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { performance } from "node:perf_hooks";
import { runPi } from "../connections/health.ts";
import { HARNESS_EXTENSION } from "../environment/pi-launch-spec.ts";
import { LOOPBACK_SDK_PLACEHOLDER } from "../environment/local-model-endpoint.ts";
import { piExec } from "../environment/runtime-binaries.ts";
import { platform } from "../platform/index.ts";
import { scratchDirectory } from "../platform/temporary.ts";
import type { SessionSourceKind } from "../sessions/source-kind.ts";
import { isProbeProtocol, reserveProbeEndpoint, type ProbeFault, type ProbeProtocol } from "./retry-probe-endpoint.ts";

/**
 * §10.1 "来源能力准入": the product relies on the harness for transport retries, so a
 * source is only admitted after an isolated two-phase verification of that harness:
 *
 * 1. `connection_establishment` — a transient failure while the connection is
 *    established must be recovered. The probe produces a real connection failure: the
 *    endpoint is not listening at all, so the operating system refuses the connection
 *    and the failed connection never reaches the probe. The endpoint starts accepting
 *    only after the harness has reported that failure, so the recovered request can only
 *    come after a verified refused connection.
 * 2. `mid_stream` — a brief transport interruption after the client has received real
 *    model stream data must be recovered (headers, handshake, `start`, empty events and
 *    heartbeats are not model data).
 *
 * The verification runs the real harness: the same Pi executable and harness extension,
 * from a copy of the same frozen revision snapshot, with the provider declaration,
 * model, `transport` and retry settings the source actually uses. Only the endpoint is
 * replaced — by an isolated loopback endpoint this probe controls (§ retry-probe-endpoint).
 * A parent-side retry or an ordinary readiness probe is not a verification and is never
 * used as one.
 */

/** Single-phase budget; two phases run one after the other. */
export const RETRY_PROBE_BUDGET_MS = 60_000;

/** Credential files a probe never copies: the endpoint needs no real credential. */
const NOT_COPIED = new Set(["auth.json", "mcp-auth.json", "models.json", "settings.json"]);

const PROMPT = "Reply with OK.";

export interface RetryProbeTarget {
  /** The harness that would actually carry the source. */
  harness: SessionSourceKind;
  /** Frozen revision snapshot the harness launches from (same agent directory as a session). */
  snapshot: string;
  /** Provider and model the snapshot resolves for this source. */
  provider: string;
  model: string;
}

export type RetryProbePhaseOutcome = "passed" | "failed" | "inconclusive";

export interface RetryProbePhase {
  outcome: RetryProbePhaseOutcome;
  /** Requests the isolated endpoint served; `>= 2` on a run that really retried a stream. */
  requests: number;
  /** `connection_establishment` only: failed attempts the harness reported while nothing was listening. */
  connection_failures: number;
  /** `mid_stream` only: the client had parsed real model data before the interruption. */
  model_data_before_break: boolean;
  /** The harness reported a retry of its own (informative, never a substitute for the outcome). */
  self_retried: boolean;
  /** Fixed machine code; never an endpoint, credential or provider text. */
  detail?: string;
}

/**
 * `verified` needs both phases. `failed` means the harness itself did not recover, so the
 * source cannot be admitted. `unverified` means the probe could not verify — an
 * unsupported harness or transport, a configuration it cannot inject into, or a probe
 * that did not exercise the fault; §10.1 keeps such a source out of service all the same.
 */
export type RetryProbeStatus = "verified" | "failed" | "unverified";

export interface RetryProbeResult {
  status: RetryProbeStatus;
  /** Fixed machine code explaining a `failed` or `unverified` status. */
  reason?: string;
  /** The transport the probe actually exercised; part of the source configuration fingerprint. */
  api?: string;
  connection_establishment: RetryProbePhase;
  mid_stream: RetryProbePhase;
  tested_at: number;
  duration_ms: number;
}

export interface RetryProbeOptions {
  /** Budget of one phase; defaults to {@link RETRY_PROBE_BUDGET_MS}. */
  timeoutMs?: number;
  /** Absolute deadline in {@link performance.now} terms, owned by the caller. */
  deadline?: number;
  signal?: AbortSignal;
  /** Receives the probe process so the daemon can register it like any supervised child. */
  onSpawn?: (pid: number | null) => void;
}

const readJson = (file: string): unknown => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return undefined; }
};

const isRecord = (value: unknown): value is Record<string, any> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The transport the source actually declares. Custom connections declare it in
 * `models.json`; built-in providers carry it in the shipped catalog instead.
 */
async function declaredApi(snapshot: string, provider: string, model: string): Promise<string | null> {
  const declared = readJson(path.join(snapshot, "models.json"));
  const entry = isRecord(declared) && isRecord(declared.providers) ? declared.providers[provider] : undefined;
  if (isRecord(entry) && typeof entry.api === "string" && entry.api) return entry.api;
  try {
    const { builtinModels } = await import("@earendil-works/pi-ai/providers/all");
    const found = builtinModels().getModel(provider, model);
    return found && typeof found.api === "string" ? found.api : null;
  } catch {
    return null;
  }
}

/**
 * The provider declaration the probe's harness sees: the source's own declaration with
 * every credential and every endpoint address replaced by this probe's loopback
 * endpoint. Everything that shapes transport behaviour (`api`, model metadata, compat
 * overrides) is kept, so the verified behaviour is the behaviour the source would get.
 */
function providerDeclaration(snapshot: string, provider: string, api: string, model: string, baseUrl: string) {
  const declared = readJson(path.join(snapshot, "models.json"));
  const source = isRecord(declared) && isRecord(declared.providers) ? declared.providers[provider] : undefined;
  const entry: Record<string, any> = isRecord(source) ? JSON.parse(JSON.stringify(source)) : {};
  for (const key of ["apiKey", "oauth", "authHeader", "headers"]) delete entry[key];
  if (isRecord(entry.modelOverrides)) {
    for (const key of Object.keys(entry.modelOverrides)) {
      const override = entry.modelOverrides[key];
      if (!isRecord(override)) continue;
      for (const field of ["baseUrl", "headers", "apiKey", "oauth"]) delete override[field];
    }
  }
  const models = Array.isArray(entry.models) ? entry.models : [];
  const cleaned = models.filter(isRecord).map((item: Record<string, any>) => {
    const copy: Record<string, any> = { ...item };
    for (const field of ["baseUrl", "headers", "apiKey", "oauth"]) delete copy[field];
    return copy;
  });
  if (!cleaned.some((item: Record<string, any>) => item.id === model))
    cleaned.push({ id: model, name: model, input: ["text"], contextWindow: 131072, maxTokens: 8192 });
  entry.models = cleaned;
  entry.baseUrl = baseUrl;
  entry.api = api;
  entry.apiKey = LOOPBACK_SDK_PLACEHOLDER;
  return { providers: { [provider]: entry } };
}

/**
 * Builds the probe's agent directory: a copy of the frozen snapshot with the real
 * credentials left behind, the model pinned to the verified one, and the endpoint
 * pointing at the isolated server. No other setting is rewritten, so `transport`,
 * `retry` and every other runtime option stay exactly as configured.
 */
function prepareAgentDirectory(root: string, target: RetryProbeTarget, api: ProbeProtocol, baseUrl: string) {
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(agentDir, { recursive: true, mode: platform.privateDirectoryMode });
  fs.cpSync(target.snapshot, agentDir, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (source) => !NOT_COPIED.has(path.basename(source)),
  });
  const settings = readJson(path.join(target.snapshot, "settings.json"));
  const pinned = { ...(isRecord(settings) ? settings : {}), defaultProvider: target.provider, defaultModel: target.model };
  fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify(pinned, null, 2) + "\n");
  fs.writeFileSync(path.join(agentDir, "models.json"),
    JSON.stringify(providerDeclaration(target.snapshot, target.provider, api, target.model, baseUrl), null, 2) + "\n");
  return agentDir;
}

interface Observation {
  /** Attempts the harness reported as failed, each while the endpoint was not accepting connections. */
  connection_failures: number;
  /** At least one of those failures carried a connection-establishment error. */
  establishment_failure: boolean;
  /** An assistant message the harness ended with an error, and it had parsed model data. */
  error_message_with_data: boolean;
  /** Last assistant message the run reported. */
  last_stop: string | null;
  retried: boolean;
}

/** Markers of a connection that never got established. */
const REFUSED = /ECONNREFUSED|connection refused|connect ECONN|fetch failed|upstream connect|unable to connect|could not connect/i;
/** Markers of a connection that was established and then broke: not a connect failure. */
const BROKEN_EXCHANGE = /other side closed|UND_ERR_SOCKET|ECONNRESET|EPIPE|terminated/i;

const establishmentFailure = (message: Record<string, any>): boolean => {
  const text = typeof message.errorMessage === "string" ? message.errorMessage : "";
  return REFUSED.test(text) && !BROKEN_EXCHANGE.test(text);
};

const hasModelData = (message: unknown): boolean => {
  if (!isRecord(message) || !Array.isArray(message.content)) return false;
  return message.content.some((block: any) => {
    if (!isRecord(block)) return false;
    if (block.type === "text") return typeof block.text === "string" && block.text !== "";
    if (block.type === "thinking") return typeof block.thinking === "string" && block.thinking !== "";
    return block.type === "toolCall";
  });
};

/** Reads the harness's own JSON event stream; nothing else is trusted to report recovery. */
function observe(line: string, into: Observation, accepting: () => boolean) {
  let event: any;
  try { event = JSON.parse(line); } catch { return; }
  if (!isRecord(event)) return;
  if (event.type === "auto_retry_start" || event.type === "auto_retry_end") into.retried = true;
  if (event.type !== "message_end" || !isRecord(event.message) || event.message.role !== "assistant") return;
  const stop = typeof event.message.stopReason === "string" ? event.message.stopReason : null;
  into.last_stop = stop;
  if (stop !== "error") return;
  // A failure reported while the port was closed was a refused connection, not a broken exchange.
  if (!accepting()) {
    into.connection_failures++;
    if (establishmentFailure(event.message)) into.establishment_failure = true;
  }
  // A failed attempt that already carried real model data is the precondition of `mid_stream`.
  if (hasModelData(event.message)) into.error_message_with_data = true;
}

/** One probe run: one isolated endpoint, one real harness process, one verdict. */
async function phase(
  target: RetryProbeTarget,
  api: ProbeProtocol,
  fault: ProbeFault,
  budget: number,
  options: RetryProbeOptions,
): Promise<RetryProbePhase> {
  const endpoint = await reserveProbeEndpoint({ protocol: api, fault, model: target.model });
  let root: string | undefined;
  try {
    root = scratchDirectory("retry-probe");
    platform.createPrivateDirectory(root);
    const agentDir = prepareAgentDirectory(root, target, api, endpoint.baseUrl);
    const observation: Observation = { connection_failures: 0, establishment_failure: false,
      error_message_with_data: false, last_stop: null, retried: false };
    let accepting = false;
    let listenFailed = false;
    let listening: Promise<void> | undefined;
    const startAccepting = () => listening ??= endpoint.listen().then(
      () => { accepting = true; }, () => { listenFailed = true; });
    if (fault === "mid_stream") {
      await startAccepting();
      if (listenFailed) return unrun("endpoint_listen_failed");
    }
    const onSpawn = options.onSpawn;
    const deadline = performance.now() + budget;
    const run = await runPi(
      [...piExec(), "--print", "--mode", "json", "--no-session", "--no-tools", "--no-approve", "--no-context-files",
        "--no-skills", "--no-extensions", "--no-prompt-templates", "--no-themes", "-e", HARNESS_EXTENSION, "--", PROMPT],
      agentDir,
      path.join(root, "home"),
      path.join(root, "workspace"),
      budget,
      { JAXON_READINESS_PROVIDER: target.provider, JAXON_READINESS_MODEL: target.model },
      (line) => {
        observe(line, observation, () => accepting);
        if (fault === "establishment" && observation.establishment_failure) void startAccepting();
      },
      options.signal,
      deadline,
      onSpawn ? (child: ChildProcess) => onSpawn(child.pid ?? null) : undefined,
    );
    await listening;
    const requests = endpoint.requests();
    const base = { requests, connection_failures: observation.connection_failures,
      model_data_before_break: observation.error_message_with_data, self_retried: observation.retried };
    if (run.error) return { ...base, outcome: "inconclusive", detail: "probe_start_failed" };
    if (run.timed_out) return { ...base, outcome: "inconclusive", detail: "probe_timeout" };
    const completed = observation.last_stop === "stop" || observation.last_stop === "length";
    if (fault === "establishment") {
      // Without a reported refusal there was no connection-establishment failure to recover.
      if (!observation.establishment_failure)
        return { ...base, outcome: "inconclusive", detail: "connection_failure_not_observed" };
      if (listenFailed) return { ...base, outcome: "inconclusive", detail: "endpoint_listen_failed" };
      // Anything short of a completed turn is the harness's own verdict on the refusal.
      if (!completed) return { ...base, outcome: "failed", detail: "harness_did_not_recover" };
      if (requests === 0) return { ...base, outcome: "inconclusive", detail: "endpoint_not_reached" };
      return { ...base, outcome: "passed" };
    }
    // A run that never reached the endpoint failed before any transport question was asked.
    if (requests === 0) return { ...base, outcome: "inconclusive", detail: "endpoint_not_reached" };
    // A completed run with one request means the injected interruption was never exercised.
    if (completed && requests < 2) return { ...base, outcome: "inconclusive", detail: "fault_not_injected" };
    // Anything short of a completed turn is the harness's own verdict on the interruption.
    if (!completed) return { ...base, outcome: "failed", detail: "harness_did_not_recover" };
    if (!observation.error_message_with_data)
      return { ...base, outcome: "inconclusive", detail: "model_data_not_observed" };
    return { ...base, outcome: "passed" };
  } catch {
    return { outcome: "inconclusive", requests: 0, connection_failures: 0,
      model_data_before_break: false, self_retried: false, detail: "probe_error" };
  } finally {
    await endpoint.close();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
}

const unrun = (detail: string): RetryProbePhase =>
  ({ outcome: "inconclusive", requests: 0, connection_failures: 0, model_data_before_break: false,
    self_retried: false, detail });

/** A source the probe cannot verify: §10.1 treats it exactly like missing evidence. */
function unverified(reason: string, startedAt: number, api?: string): RetryProbeResult {
  return {
    status: "unverified",
    reason,
    ...(api ? { api } : {}),
    connection_establishment: unrun(reason),
    mid_stream: unrun(reason),
    tested_at: Date.now(),
    duration_ms: Math.round(performance.now() - startedAt),
  };
}

/**
 * Runs the isolated two-phase verification of one source. The caller owns the
 * fingerprint and the durable capability record; this function only reports what the
 * harness actually did.
 */
export async function probeRetryCapability(
  target: RetryProbeTarget,
  options: RetryProbeOptions = {},
): Promise<RetryProbeResult> {
  const startedAt = performance.now();
  if (options.signal?.aborted) return unverified("probe_aborted", startedAt);
  // Only the Pi harness is driven through an interface this probe can fault: no supported
  // mechanism of a native CLI admits a controlled transient transport failure.
  if (target.harness !== "pi") return unverified("harness_fault_injection_unsupported", startedAt);
  const api = await declaredApi(target.snapshot, target.provider, target.model);
  if (api === null) return unverified("model_unavailable", startedAt);
  if (!isProbeProtocol(api)) return unverified("transport_not_controllable", startedAt, api);

  const timeoutMs = options.timeoutMs ?? RETRY_PROBE_BUDGET_MS;
  const remaining = () => options.deadline === undefined ? timeoutMs : Math.min(timeoutMs, options.deadline - performance.now());
  if (remaining() <= 0) return unverified("probe_timeout", startedAt, api);
  const first = await phase(target, api, "establishment", remaining(), options);
  let second: RetryProbePhase;
  if (remaining() > 0 && !options.signal?.aborted) second = await phase(target, api, "mid_stream", remaining(), options);
  else second = unrun("probe_timeout");

  const status: RetryProbeStatus = first.outcome === "passed" && second.outcome === "passed" ? "verified"
    : first.outcome === "failed" || second.outcome === "failed" ? "failed"
    : "unverified";
  const reason = status === "verified" ? undefined
    : status === "failed" ? "harness_did_not_recover"
    : first.outcome === "inconclusive" ? first.detail ?? "probe_inconclusive"
    : second.detail ?? "probe_inconclusive";
  return {
    status,
    ...(reason ? { reason } : {}),
    api,
    connection_establishment: first,
    mid_stream: second,
    tested_at: Date.now(),
    duration_ms: Math.round(performance.now() - startedAt),
  };
}
