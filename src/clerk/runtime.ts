import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { CLERK_LATENCY_KEY, NETWORK_LATENCY_PREFIX, type LatencyLearning } from "../latency/learning.ts";
import { AttemptBudget, NETWORK_CONNECT_MAX_MS, isNetworkFailure, networkBackoff } from "../latency/network.ts";
import { JAXON, connectionAuthFile, connectionMeta, current, harnessOf, listPresets, revisionForConnection, settingsOf } from "../agents/directory-store.ts";
import { runPi } from "../connections/health.ts";
import { hasLocalModelEndpoint, isLocalModelEndpoint } from "../environment/local-model-endpoint.ts";
import { HARNESS_EXTENSION } from "../environment/pi-launch-spec.ts";
import { piExec } from "../environment/runtime-binaries.ts";
import { assistantText } from "../pi-host/history-reader.ts";
import { platform } from "../platform/index.ts";
import { scratchDirectory } from "../platform/temporary.ts";
import { fail } from "../ops/errors.ts";
import { atomic, json } from "../stations/station-store.ts";
import { configFile, dispatchDirectory, readConfig } from "../dispatch/settings.ts";

export type ClerkConfig = { same_as_jaxon: boolean; connection: string | null; model: string | null };
const field = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
const policyLog = path.join(dispatchDirectory, "clerk-policy.jsonl");

function normalizeClerk(value?: Partial<ClerkConfig>): ClerkConfig {
  return { same_as_jaxon: value?.same_as_jaxon !== false, connection: field(value?.connection), model: field(value?.model) };
}

function lastObservedClerk(): ClerkConfig {
  try {
    const rows = fs.readFileSync(policyLog, "utf8").trimEnd().split("\n");
    for (const row of rows.reverse()) {
      try {
        const { clerk } = JSON.parse(row);
        if (typeof clerk?.same_as_jaxon === "boolean") return normalizeClerk(clerk);
      } catch { /* Ignore incomplete records. */ }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return normalizeClerk();
}

let observedClerk: ClerkConfig | undefined;
const equalClerk = (a: ClerkConfig, b: ClerkConfig) => a.same_as_jaxon === b.same_as_jaxon && a.connection === b.connection && a.model === b.model;

function observeClerk(clerk: ClerkConfig, origin: "local_config" | "console") {
  const previous = observedClerk ??= lastObservedClerk();
  if (!equalClerk(previous, clerk)) {
    platform.createPrivateDirectory(dispatchDirectory);
    fs.appendFileSync(policyLog, JSON.stringify({ at: Date.now(), previous, clerk, origin }) + "\n", { mode: platform.privateFileMode });
    observedClerk = clerk;
  }
  return clerk;
}

export function clerkConfig(): ClerkConfig {
  return observeClerk(normalizeClerk(readConfig().clerk), "local_config");
}

export function inheritedBinding() {
  const rev = current(JAXON);
  const settings = settingsOf(rev.dir);
  return { rev, connection: harnessOf(rev.dir).connection, provider: field(settings.defaultProvider), model: field(settings.defaultModel) };
}

export function setClerkConfig(value: unknown) {
  const next = value as Partial<ClerkConfig> | undefined;
  if (typeof next?.same_as_jaxon !== "boolean") return fail("INVALID_ARGUMENT", "same_as_jaxon");
  const config = readConfig();
  const old = normalizeClerk(config.clerk);
  const clerk: ClerkConfig = next.same_as_jaxon ? { ...old, same_as_jaxon: true }
    : { same_as_jaxon: false, connection: field(next.connection), model: field(next.model) };
  if (!clerk.same_as_jaxon && (!clerk.connection || !connectionMeta(clerk.connection) || !clerk.model || clerk.model.length > 300))
    fail("INVALID_ARGUMENT", "Connection / Model");
  observeClerk(old, "local_config");
  if (!equalClerk(old, clerk)) atomic(configFile, json({ ...config, clerk }));
  return observeClerk(clerk, "console");
}

function readModels(dir: string) {
  const file = path.join(dir, "models.json");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
}

function presetModels() {
  return listPresets().flatMap(preset => {
    try {
      const revision = current(preset.name, preset.revision);
      const settings = settingsOf(revision.dir);
      const data = readModels(revision.dir);
      return [{ ...preset, provider: field(settings.defaultProvider),
        model: field(settings.defaultModel), providers: data ? JSON.parse(data).providers : undefined }];
    } catch { return []; }
  });
}

function providerSpec(preset: ReturnType<typeof presetModels>[number], provider: string) {
  const providers = preset.providers;
  const spec = providers && Object.hasOwn(providers, provider) ? providers[provider] : undefined;
  return spec && typeof spec === "object" && !Array.isArray(spec) ? spec : undefined;
}
const declaredModels = (spec: any): Record<string, any>[] => Array.isArray(spec?.models)
  ? spec.models.filter((entry: any) => typeof entry?.id === "string") : [];

export function clerkModelChoices(connections: readonly { connection_id: string; provider: string; model_id?: string }[]) {
  const presets = presetModels();
  return new Map(connections.map(({ connection_id, provider, model_id }) => {
    const models = new Set<string>(model_id ? [model_id] : []);
    for (const preset of presets) {
      const selectable = (model: string) => preset.connection === connection_id ||
        (!model_id && presets.some(source => isLocalModelEndpoint(providerSpec(source, provider), model)));
      if (preset.provider === provider && preset.model && selectable(preset.model)) models.add(preset.model);
      for (const { id } of declaredModels(providerSpec(preset, provider))) if (selectable(id)) models.add(id);
    }
    return [connection_id, [...models]];
  }));
}

function independentModelData(connection: string, provider: string, model: string) {
  const explicit = revisionForConnection({ defaultProvider: provider, defaultModel: model }, connection).modelsJson;
  if (explicit) return explicit;

  const candidates = presetModels().flatMap(preset => {
    const definition = providerSpec(preset, provider);
    if (!definition) return [];
    const bound = preset.connection === connection;
    // Never attach the selected connection's credentials to an unrelated remote endpoint.
    if (!bound && !isLocalModelEndpoint(definition, model)) return [];
    const declared = declaredModels(definition).some(entry => entry.id === model);
    return [{ preset, definition, bound, declared }];
  }).sort((a, b) => Number(b.bound) - Number(a.bound) || Number(b.declared) - Number(a.declared) ||
    Number(b.preset.name === JAXON) - Number(a.preset.name === JAXON) || a.preset.name.localeCompare(b.preset.name));
  const definition = candidates[0]?.definition;
  if (!definition) return;
  const declared = declaredModels(definition);
  if (declared.length && !declared.some(entry => entry.id === model)) {
    const { baseUrl: _, headers: __, ...template } = declared[0]!;
    definition.models = [...declared, { ...template, id: model, name: model }];
  }
  return JSON.stringify({ providers: { [provider]: definition } });
}

export function resolveClerk() {
  const config = clerkConfig();
  const inherited = config.same_as_jaxon ? inheritedBinding() : undefined;
  const connection = inherited ? inherited.connection : config.connection;
  const credential = connection ? connectionMeta(connection) : null;
  const provider = inherited ? inherited.provider : credential?.provider;
  const model = inherited ? inherited.model : config.model;
  if (connection) {
    let auth;
    try { auth = JSON.parse(fs.readFileSync(connectionAuthFile(connection), "utf8")); } catch {}
    if (!provider || credential?.status !== "active" || !auth?.[provider]) fail("NEEDS_HUMAN_AUTH");
  }
  if (!provider || !model) return fail("CLERK_NOT_READY");
  if (!connection && (!inherited || !hasLocalModelEndpoint(inherited.rev.dir, provider, model))) fail("NEEDS_HUMAN_AUTH");
  const modelData = inherited ? readModels(inherited.rev.dir) :
    connection ? independentModelData(connection, provider, model) : undefined;
  const id = createHash("sha256").update(JSON.stringify([connection, credential?.generation, provider, model, modelData])).digest("hex");
  return { connection, provider, model, modelData, id };
}

export type ClerkBinding = ReturnType<typeof resolveClerk>;
const TRANSIENT_TRANSPORT = /\b(?:ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_SOCKET)\b/;
const TEMPORARY_FAILURE = /\b(?:fetch failed|network error|connection (?:reset|refused|closed|lost)|socket hang up|timed? out|timeout|temporary failure|temporarily unavailable|overloaded|rate limit(?:ed| exceeded)?|websocket.*(?:closed|failed|disconnect))\b/i;
const HARD_QUOTA = /\b(?:insufficient[_ ]quota|billing|hard[_ ]quota|quota exhausted)\b/i;
export const retryableClerkError = (error: unknown) => ["timeout", "clerk_transport"].includes((error as { code?: string })?.code ?? "");
const TRANSIENT_HTTP = /(?:^\s*|\b(?:HTTP|status(?: code)?)\s*[:=]?\s*)(?:429|5\d\d)\b/i;
export class ClerkRuntime {
  private degraded = false;

  private readonly latency: LatencyLearning;

  constructor(latency: LatencyLearning) { this.latency = latency; }

  status(): "ready" | "degraded" {
    if (this.degraded) return "degraded";
    try { resolveClerk(); return "ready"; }
    catch { return "degraded"; }
  }

  mark(success: boolean) { this.degraded = !success; }

  async run(binding: ClerkBinding, system: string, input: string, maxTokens: number,
    onUsage: (model: string, usage: Record<string, any>) => void,
    options: { path: "dispatch" | "topic"; signal?: AbortSignal; check?: () => void; onStart?: () => void; attempts: AttemptBudget }) {
    const check = () => { options.signal?.throwIfAborted(); options.check?.(); };
    check();
    const call = await this.latency.admit(CLERK_LATENCY_KEY, options);
    let completed = false;
    let timedOut = false;
    try {
      check();
      const result = await this.execute(binding, system, input, maxTokens, onUsage, call.deadline, check, options.attempts, options.signal, options.onStart);
      check();
      if (performance.now() >= call.deadline) fail("timeout");
      completed = true;
      return result;
    } catch (error) {
      timedOut = ["timeout", "network_connect_timeout", "network_resume_timeout"].includes((error as { code?: string })?.code ?? "");
      throw error;
    } finally {
      await this.latency.finish(call, completed, performance.now(), timedOut).catch(() => console.error("LATENCY_FINALIZE_FAILED"));
    }
  }

  private async execute(binding: ClerkBinding, system: string, input: string, maxTokens: number,
    onUsage: (model: string, usage: Record<string, any>) => void, deadline: number, check: () => void, attempts: AttemptBudget,
    signal?: AbortSignal, onStart?: () => void) {
    check();
    const root = scratchDirectory("clerk");
    const { connection, provider, model } = binding;
    try {
      const agentDir = path.join(root, "agent");
      platform.createPrivateDirectory(agentDir);
      if (connection) (platform.createCredentialLink ?? fs.symlinkSync)(connectionAuthFile(connection), path.join(agentDir, "auth.json"));
      fs.writeFileSync(path.join(agentDir, "settings.json"), json({ defaultProvider: provider, defaultModel: model,
        defaultThinkingLevel: "off", retry: { enabled: false } }));
      const models = binding.modelData ? JSON.parse(binding.modelData) : {};
      const providers = (models.providers = Object.assign(Object.create(null), models.providers));
      const definition = providers[provider] ??= {};
      const overrides = (definition.modelOverrides = Object.assign(Object.create(null), definition.modelOverrides));
      const override = overrides[model] ??= {};
      override.maxTokens = Math.min(maxTokens, override.maxTokens ?? Infinity);
      for (const entry of declaredModels(definition)) if (entry.id === model) entry.maxTokens = Math.min(maxTokens, entry.maxTokens ?? Infinity);
      fs.writeFileSync(path.join(agentDir, "models.json"), json(models));
      const args = [...piExec(), "--print", "--mode", "json", "--no-session", "--no-tools", "--no-approve", "--no-context-files",
        "--no-skills", "--no-extensions", "--no-prompt-templates", "--no-themes", "--thinking", "off", "-e", HARNESS_EXTENSION,
        "--system-prompt", system, "--", input];
      let networkRecovery = false;
      let started = false;
      for (;;) {
        check();
        const claim = attempts.claim(networkRecovery ? "network_recovery" : "model");
        if (!claim) fail(networkRecovery ? "network" : "clerk_unavailable");
        if (!started) { started = true; onStart?.(); }
        let response: any;
        let sawStream = false;
        let connected = false;
        let connectExpired = false;
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (signal?.aborted) controller.abort();
        else signal?.addEventListener("abort", abort, { once: true });
        const tolerance = networkRecovery ? NETWORK_CONNECT_MAX_MS
          : await this.latency.networkTolerance(`${NETWORK_LATENCY_PREFIX}${CLERK_LATENCY_KEY}`);
        const remaining = Math.ceil(deadline - performance.now());
        if (remaining <= 0) { signal?.removeEventListener("abort", abort); fail("timeout"); }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const clearConnectTimer = () => { if (timer) clearTimeout(timer); timer = undefined; };
        const attemptStarted = performance.now();
        timer = setTimeout(() => {
          if (connected) return;
          connectExpired = true;
          controller.abort();
        }, Math.max(1, Math.min(NETWORK_CONNECT_MAX_MS, tolerance, remaining)));
        timer.unref?.();
        const run = await runPi(args, agentDir, path.join(root, "home"), path.join(root, "workspace"), remaining, {
          JAXON_READINESS_PROVIDER: provider, JAXON_READINESS_MODEL: model,
        }, line => {
          try {
            const event = JSON.parse(line);
            if (event.message?.role !== "assistant" || signal?.aborted || performance.now() >= deadline) return;
            if (["message_start", "message_update", "message_end"].includes(event.type)) {
              if (!connected && event.type !== "message_end") {
                const elapsed = Math.max(0, performance.now() - attemptStarted);
                void this.latency.networkSample(`${NETWORK_LATENCY_PREFIX}${CLERK_LATENCY_KEY}`, elapsed).catch(() => {});
              }
              connected = true;
              clearConnectTimer();
              if (event.type !== "message_end") sawStream = true;
            }
            if (event.type !== "message_end") return;
            response = event.message;
            if (response.usage) onUsage(response.model ?? model, response.usage);
          } catch {}
        }, controller.signal, deadline);
        clearConnectTimer();
        signal?.removeEventListener("abort", abort);
        check();
        // The owning model deadline wins ties with either connection-window result.
        if (performance.now() >= deadline) fail("timeout");
        const retryNetwork = async (code: "network" | "network_connect_timeout") => {
          if (!sawStream) {
            const next = attempts.nextNetworkDelay();
            if (next) {
              await networkBackoff(next.network_attempt, signal, deadline);
              networkRecovery = true;
              return true;
            }
          }
          return fail(code);
        };
        if (connectExpired) {
          if (await retryNetwork("network_connect_timeout")) continue;
        }
        if (run.timed_out) fail("timeout");
        if (run.error || run.code !== 0 || !response || ["error", "aborted"].includes(response.stopReason)) {
          const reason = String(response?.errorMessage ?? (run.stderr || run.error) ?? "");
          if (/(?:\b401\b|\b403\b|unauthori[sz]ed|invalid api key|no api key)/i.test(reason)) return fail("NEEDS_HUMAN_AUTH");
          if (/^(?:Configured model was not found|Pi did not select the configured model):/m.test(run.stderr)) return fail("CLERK_NOT_READY");
          if (HARD_QUOTA.test(reason)) return fail("clerk_unavailable");
          const diagnosticNetwork = Array.isArray(response?.diagnostics) && response.diagnostics.some((diagnostic: any) =>
            TRANSIENT_TRANSPORT.test(String(diagnostic?.error?.code ?? "")));
          if (isNetworkFailure(reason) || diagnosticNetwork) {
            if (await retryNetwork("network")) continue;
          }
          if (TEMPORARY_FAILURE.test(reason) || TRANSIENT_TRANSPORT.test(reason) || TRANSIENT_HTTP.test(reason)) return fail("clerk_transport");
          return fail("clerk_unavailable");
        }
        return { text: assistantText(response), model: response.model ?? model };
      }
    } finally { void fs.promises.rm(root, { recursive: true, force: true }).catch(() => {}); }
  }
}
