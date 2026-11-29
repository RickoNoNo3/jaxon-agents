import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { JAXON, connectionAuthFile, connectionMeta, current, harnessOf, listPresets, revisionForConnection, settingsOf } from "../agents/directory-store.ts";
import { runPi } from "../connections/health.ts";
import { hasLocalModelEndpoint, isLocalModelEndpoint } from "../environment/local-model-endpoint.ts";
import { HARNESS_EXTENSION } from "../environment/pi-launch-spec.ts";
import { piExec } from "../environment/runtime-binaries.ts";
import { assistantText } from "../pi-host/history-reader.ts";
import { platform } from "../platform/index.ts";
import { STATE } from "../root.ts";
import { fail } from "../ops/errors.ts";
import { atomic, json } from "../stations/station-store.ts";
import { configFile, readConfig } from "../dispatch/settings.ts";

export type ClerkConfig = { same_as_jaxon: boolean; connection: string | null; model: string | null };
const field = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
export function clerkConfig(): ClerkConfig {
  const value = readConfig().clerk;
  return { same_as_jaxon: value?.same_as_jaxon !== false, connection: field(value?.connection), model: field(value?.model) };
}

export function inheritedBinding() {
  const rev = current(JAXON);
  const settings = settingsOf(rev.dir);
  return { rev, connection: harnessOf(rev.dir).connection, provider: field(settings.defaultProvider), model: field(settings.defaultModel) };
}

export function setClerkConfig(value: unknown) {
  const next = value as Partial<ClerkConfig> | undefined;
  if (typeof next?.same_as_jaxon !== "boolean") return fail("INVALID_ARGUMENT", "same_as_jaxon");
  const old = clerkConfig();
  const clerk: ClerkConfig = next.same_as_jaxon ? { ...old, same_as_jaxon: true }
    : { same_as_jaxon: false, connection: field(next.connection), model: field(next.model) };
  if (!clerk.same_as_jaxon && (!clerk.connection || !connectionMeta(clerk.connection) || !clerk.model || clerk.model.length > 300))
    fail("INVALID_ARGUMENT", "Connection / Model");
  atomic(configFile, json({ ...readConfig(), clerk }));
  return clerk;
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
  if (!provider || !model) return fail("NEEDS_HUMAN_AUTH");
  if (connection) {
    let auth;
    try { auth = JSON.parse(fs.readFileSync(connectionAuthFile(connection), "utf8")); } catch {}
    if (credential?.status !== "active" || !auth?.[provider]) fail("NEEDS_HUMAN_AUTH");
  } else if (!inherited || !hasLocalModelEndpoint(inherited.rev.dir, provider, model)) fail("NEEDS_HUMAN_AUTH");
  const modelData = inherited ? readModels(inherited.rev.dir) :
    connection ? independentModelData(connection, provider, model) : undefined;
  const id = createHash("sha256").update(JSON.stringify([connection, credential?.generation, provider, model, modelData])).digest("hex");
  return { connection, provider, model, modelData, id };
}

export type ClerkBinding = ReturnType<typeof resolveClerk>;
export class ClerkRuntime {
  private failureBinding?: string;

  status(): "ready" | "degraded" {
    try { return resolveClerk().id === this.failureBinding ? "degraded" : "ready"; }
    catch { return "degraded"; }
  }

  mark(binding: ClerkBinding, success: boolean) {
    if (!success) this.failureBinding = binding.id;
    else if (this.failureBinding === binding.id) this.failureBinding = undefined;
  }

  async run(binding: ClerkBinding, system: string, input: string, maxTokens: number, timeout: number,
    onUsage: (model: string, usage: Record<string, any>) => void) {
    const root = path.join(STATE, "clerk", randomUUID());
    const agentDir = path.join(root, "agent");
    const { connection, provider, model } = binding;
    try {
      platform.createPrivateDirectory(agentDir);
      if (connection) (platform.createCredentialLink ?? fs.symlinkSync)(connectionAuthFile(connection), path.join(agentDir, "auth.json"));
      fs.writeFileSync(path.join(agentDir, "settings.json"), json({ defaultProvider: provider, defaultModel: model, defaultThinkingLevel: "off" }));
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
      let response: any;
      const run = await runPi(args, agentDir, path.join(root, "home"), path.join(root, "workspace"), timeout, {
        JAXON_READINESS_PROVIDER: provider, JAXON_READINESS_MODEL: model,
      }, line => {
        try {
          const event = JSON.parse(line);
          if (event.type !== "message_end" || event.message?.role !== "assistant") return;
          response = event.message;
          if (response.usage) onUsage(response.model ?? model, response.usage);
        } catch {}
      });
      if (run.timed_out) fail("timeout");
      if (run.error || run.code !== 0 || !response || ["error", "aborted"].includes(response.stopReason)) {
        const reason = String(response?.errorMessage ?? run.stderr);
        return fail(/(?:\b401\b|\b403\b|unauthori[sz]ed|invalid api key|no api key)/i.test(reason) ? "NEEDS_HUMAN_AUTH" : "clerk_unavailable");
      }
      return { text: assistantText(response), model: response.model ?? model };
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
}
