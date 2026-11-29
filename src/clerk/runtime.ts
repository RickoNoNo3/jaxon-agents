import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { JAXON, connectionAuthFile, connectionMeta, current, harnessOf, revisionForConnection, settingsOf } from "../agents/directory-store.ts";
import { runPi } from "../connections/health.ts";
import { hasLocalModelEndpoint } from "../environment/local-model-endpoint.ts";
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
  const file = inherited && path.join(inherited.rev.dir, "models.json");
  const modelData = file && fs.existsSync(file) ? fs.readFileSync(file, "utf8") :
    inherited ? undefined : revisionForConnection({ defaultProvider: provider, defaultModel: model }, connection).modelsJson;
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
      const definition = (models.providers ??= {})[provider] ??= {};
      const override = (definition.modelOverrides ??= {})[model] ??= {};
      override.maxTokens = Math.min(maxTokens, override.maxTokens ?? Infinity);
      for (const entry of definition.models ?? []) if (entry.id === model) entry.maxTokens = Math.min(maxTokens, entry.maxTokens ?? Infinity);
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
