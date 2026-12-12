import { businessDirectory } from "../release/opening-state.ts";
import { DATA_ROOT } from "../root.ts";
import { NativeConnections, readNativeConnection, isNativeKind, type NativeCreate, type NativeDraft, type NativePatch, type PublicNativeConnection } from "./native.ts";
import { inspectNativeConnection } from "../native-cli/registry.ts";
import { OpenAIBrowserCallback } from "./callback-landing.ts";
import { platform } from "../platform/index.ts";
import { scratchDirectory } from "../platform/temporary.ts";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import lockfile from "proper-lockfile";
import {
  connectionAuthFile,
  connectionMeta,
  listPresets,
  JAXON,
  snapshotConnection,
  STATE,
  writeJson,
} from "../agents/directory-store.ts";
import { fail, OpError } from "../ops/errors.ts";
import type { ActivityRegistry } from "../daemon/activity.ts";
import { clerkConfig, inheritedBinding } from "../clerk/runtime.ts";
import { healthCheckProvider, type HealthCheckResult } from "./health.ts";
import { BAILIAN, bailianEndpoint, bailianModels, probeBailian } from "./bailian.ts";
import type {
  ConnectionMeta,
  ConnectionStatus,
  LoginFlowView,
  LoginMethod,
  LoginPrompt,
} from "./types.ts";

const CONNECTIONS = path.join(STATE, "connections");
const LOGIN_TIMEOUT = 10 * 60 * 1000;
const HEALTH_INTERVAL = 30 * 60 * 1000;
const MAX_RETRY_DELAY = 30 * 60 * 1000;

const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 4096);
const isError = (e: unknown, ...codes: string[]) => e instanceof OpError && codes.includes(e.code);

function validateCustomEnv(env: Record<string, string> | undefined) {
  if (env !== undefined && (!env || typeof env !== "object" || Array.isArray(env)
    || Object.entries(env).some(([key, value]) => !key || typeof value !== "string")))
    fail("INVALID_CUSTOM_CREDENTIAL", "customEnv must contain string values");
}

function endpointMetadata(input: EndpointInput, previous?: ConnectionMeta): EndpointMetadata {
  const protocol = input.protocol ?? previous?.protocol;
  const baseUrl = input.baseUrl !== undefined ? input.baseUrl.trim() : previous?.base_url;
  const modelId = input.modelId !== undefined ? input.modelId.trim() : previous?.model_id;
  if (!protocol || !["openai", "anthropic", "google"].includes(protocol))
    return fail("INVALID_CUSTOM_ENDPOINT", "protocol must be openai, anthropic, or google");
  if (!baseUrl || !modelId) return fail("INVALID_CUSTOM_ENDPOINT", "baseUrl and modelId are required");
  let url: URL;
  try { url = new URL(baseUrl); } catch { return fail("INVALID_CUSTOM_ENDPOINT", "baseUrl must be a valid HTTP(S) URL"); }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return fail("INVALID_CUSTOM_ENDPOINT", "baseUrl must be an HTTP(S) URL");
  return { protocol, base_url: baseUrl, model_id: modelId };
}

interface PendingPrompt {
  prompt: LoginPrompt;
  resolve: (answer: string) => void;
  reject: (error: Error) => void;
  onAbort?: () => void;
  signal?: AbortSignal;
}

interface LoginFlow extends LoginFlowView {
  controller: AbortController;
  timeout?: NodeJS.Timeout;
  pending: Map<string, PendingPrompt>;
  tempDir: string;
  home: string;
}

interface RetryState {
  failures: number;
  timer?: NodeJS.Timeout;
}

export interface PublicConnection extends ConnectionMeta {
  used_by?: string[];
}

type Protocol = NonNullable<ConnectionMeta["protocol"]>;

interface EndpointInput {
  protocol?: Protocol;
  baseUrl?: string;
  modelId?: string;
}

interface EndpointMetadata {
  protocol: Protocol;
  base_url: string;
  model_id: string;
}

export interface CreateLoginInput extends EndpointInput {
  provider: string;
  method: LoginMethod;
  label: string;
  custom?: boolean;
  customKey?: string;
  customEnv?: Record<string, string>;
}

export interface ReloginOptions extends EndpointInput {
  custom?: boolean;
  customKey?: string;
  customEnv?: Record<string, string>;
}

export interface ConnectionCheck {
  status: ConnectionStatus;
  result: HealthCheckResult;
  detail?: string;
}

type Credential = { type: "api_key"; key?: string; env?: Record<string, string> }
  | ({ type: "oauth" } & Record<string, unknown>);

async function checkProvider(meta: Pick<ConnectionMeta, "provider" | "base_url" | "model_id">, authFile: string,
  home?: string, timeout?: number) {
  if (meta.provider !== BAILIAN) return healthCheckProvider(meta.provider, authFile, home, timeout);
  const endpoint = bailianEndpoint({}, meta);
  const chat = await probeBailian(authFile, endpoint.base_url, endpoint.model_id, timeout ?? 15_000);
  if (chat.ok) return { result: "ready" as const };
  return { result: chat.reason === "authentication_scope" ? "not_ready" as const : "inconclusive" as const, detail: chat.reason };
}

export class ConnectionManager {
  consoleUrl = "http://127.0.0.1:7391";
  onConnectionChanged: (id: string) => void = () => {};

  readonly native = new NativeConnections(inspectNativeConnection,
    id => `${this.consoleUrl}/connections?connection=${encodeURIComponent(id)}#${encodeURIComponent(id)}`);

  createNative(input: NativeCreate) { return this.native.create(input); }
  detectNative(input: NativeDraft) { return this.native.detect(input); }
  checkNative(id: string) { return this.native.check(id); }
  updateNative(id: string, patch: NativePatch) { return this.native.update(id, patch); }
  confirmNativeTerms(id: string, revision: string) { return this.native.confirm(id, revision); }
  getNative(id: string) {
    const record = readNativeConnection(id);
    return record ? this.native.project(record) : null;
  }

  private readonly flows = new Map<string, LoginFlow>();
  private readonly admission: ActivityRegistry;
  private readonly checks = new Map<string, Promise<ConnectionCheck>>();
  private readonly retries = new Map<string, RetryState>();
  private readonly healthTimer: NodeJS.Timeout;

  constructor(admission: ActivityRegistry) {
    this.admission = admission;
    platform.createPrivateDirectory(CONNECTIONS);
    this.healthTimer = setInterval(() => {
      try {
        for (const meta of this.listPi()) {
          if (meta.status === "active") void this.checkConnection(meta.connection_id).catch(() => {});
        }
      } catch {}
    }, HEALTH_INTERVAL);
    this.healthTimer.unref();
  }

  private raw(idValue: string): ConnectionMeta | null {
    return connectionMeta(idValue);
  }

  private requireConnection(idValue: string): ConnectionMeta {
    const meta = this.raw(idValue);
    if (!meta) return fail("CONNECTION_NOT_FOUND", idValue, { connection_id: idValue });
    return meta;
  }

  private publicMeta(meta: ConnectionMeta): PublicConnection {
    return {
      connection_id: meta.connection_id,
      label: meta.label,
      provider: meta.provider,
      method: meta.method,
      ...(meta.protocol ? { protocol: meta.protocol } : {}),
      ...(meta.base_url ? { base_url: meta.base_url } : {}),
      ...(meta.model_id ? { model_id: meta.model_id } : {}),
      ...(meta.model_candidates ? { model_candidates: [...meta.model_candidates] } : {}),
      status: meta.status,
      generation: meta.generation,
      created_at: meta.created_at,
      updated_at: meta.updated_at,
      ...(meta.last_check ? { last_check: { ...meta.last_check } } : {}),
    };
  }

  private listConnections(includeNative: boolean): Array<PublicConnection | PublicNativeConnection> {
    const usedBy = new Map<string, string[]>();
    const add = (connection: string | null | undefined, consumer: string) => {
      if (!connection) return;
      const names = usedBy.get(connection) ?? [];
      if (!names.includes(consumer)) names.push(consumer);
      usedBy.set(connection, names);
    };
    for (const preset of listPresets()) add(preset.connection, preset.name === JAXON ? "[SYS]JaXon" : preset.name);
    const clerk = clerkConfig();
    let clerkConnection = clerk.connection;
    if (clerk.same_as_jaxon) {
      try { clerkConnection = inheritedBinding().connection; } catch { clerkConnection = null; }
    }
    add(clerkConnection, "[SYS]Clerk");
    if (!fs.existsSync(CONNECTIONS)) return [];
    return fs.readdirSync(CONNECTIONS).sort().flatMap<PublicConnection | PublicNativeConnection>((entry) => {
      const native = includeNative ? this.getNative(entry) : null;
      if (native) return [{ ...native, used_by: usedBy.get(entry) ?? [] }];
      const meta = this.raw(entry);
      if (!meta) return [];
      return [{ ...this.publicMeta(meta), used_by: usedBy.get(meta.connection_id) ?? [] }];
    });
  }

  list() { return this.listConnections(true); }
  listPi(): PublicConnection[] { return this.listConnections(false) as PublicConnection[]; }

  get(idValue: string): PublicConnection {
    return this.publicMeta(this.requireConnection(idValue));
  }

  getStatus(idValue: string): ConnectionStatus {
    return this.requireConnection(idValue).status;
  }

  private usableCredential(meta: PublicConnection): Credential | undefined {
    if (meta.status !== "active") return;
    try {
      const auth = JSON.parse(fs.readFileSync(connectionAuthFile(meta.connection_id), "utf8"));
      if (!auth || !Object.hasOwn(auth, meta.provider)) return;
      const credential = auth[meta.provider] as Credential | undefined;
      if (credential?.type === "api_key" && (credential.key?.trim() ||
          Object.values(credential.env ?? {}).some(value => typeof value === "string" && value.trim()))) return credential;
      if (credential?.type === "oauth" && typeof credential.access === "string" && credential.access.trim() &&
          typeof credential.expires === "number" && credential.expires > Date.now()) return credential;
    } catch { /* No usable credential. */ }
  }

  isUsable(meta: PublicConnection): boolean {
    return this.usableCredential(meta) !== undefined;
  }

  stageProbeCredential(meta: PublicConnection, destination: string): void {
    const credential = this.usableCredential(meta);
    if (!credential) fail("NEEDS_HUMAN_AUTH", "", { console_url: `${this.consoleUrl}/connections` });
    fs.writeFileSync(destination, JSON.stringify({ [meta.provider]: credential }), {
      flag: "wx", mode: platform.privateFileMode,
    });
    platform.makePrivateFile(destination);
  }

  renameConnection(connectionId: string, label: string): PublicConnection {
    const meta = this.requireConnection(connectionId);
    if (typeof label !== "string" || !label.trim()) fail("INVALID_LABEL", "label is required");
    const next = { ...meta, label: label.trim(), updated_at: Date.now() };
    writeJson(path.join(CONNECTIONS, connectionId, "meta.json"), next);
    return this.publicMeta(next);
  }

  deleteConnection(connectionId: string) {
    if (!this.getNative(connectionId)) this.requireConnection(connectionId);
    if (listPresets().some((preset) => preset.connection === connectionId))
      fail("CONNECTION_IN_USE", "A current preset revision references this connection", { connection_id: connectionId });
    const sessions = businessDirectory(DATA_ROOT, "sessions");
    if (fs.existsSync(sessions)) {
      for (const session of fs.readdirSync(sessions)) {
        let meta: any = null;
        try { meta = JSON.parse(fs.readFileSync(path.join(sessions, session, "meta.json"), "utf8")); } catch {}
        if (meta?.status === "closed") continue;
        try {
          if (snapshotConnection(path.join(sessions, session, "preset-snapshot")) === connectionId)
            fail("CONNECTION_IN_USE", "An open session snapshot references this connection", {
              connection_id: connectionId,
              session_id: session,
            });
        } catch (e) {
          if (isError(e, "CONNECTION_IN_USE")) throw e;
        }
      }
    }
    if ([...this.flows.values()].some((flow) => flow.status === "running" && flow.connection_id === connectionId))
      fail("CONNECTION_IN_USE", "A login flow is running for this connection", { connection_id: connectionId });
    this.clearRetry(connectionId);
    this.native.forget(connectionId);
    fs.rmSync(path.join(CONNECTIONS, connectionId), { recursive: true, force: true });
    return { deleted: connectionId };
  }

  private connectionChanged(idValue: string) {
    try { this.onConnectionChanged(idValue); } catch {}
  }

  private newFlow(
    kind: "create" | "relogin",
    provider: string,
    method: LoginMethod,
    label: string,
    connectionId?: string,
    endpoint?: EndpointMetadata,
  ): LoginFlow {
    const flowId = id("flow");
    const tempDir = scratchDirectory("login");
    const flow: LoginFlow = {
      flow_id: flowId,
      kind,
      ...(connectionId ? { connection_id: connectionId } : {}),
      provider,
      method,
      ...(endpoint?.protocol ? { protocol: endpoint.protocol } : {}),
      ...(endpoint?.base_url ? { base_url: endpoint.base_url } : {}),
      ...(endpoint?.model_id ? { model_id: endpoint.model_id } : {}),
      label,
      status: "running",
      events: [],
      prompts: [],
      created_at: Date.now(),
      controller: new AbortController(),
      pending: new Map(),
      tempDir,
      home: path.join(tempDir, "home"),
    };
    try {
      platform.createPrivateDirectory(path.join(tempDir, "agent"));
      platform.createPrivateDirectory(flow.home);
    } catch (error) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      throw error;
    }
    this.flows.set(flowId, flow);
    this.resetFlowTimer(flow);
    return flow;
  }

  startCreate(input: CreateLoginInput): LoginFlowView {
    const provider = input.provider?.trim();
    if (!provider) fail("INVALID_PROVIDER", "provider is required");
    if (isNativeKind(provider) || (input.method === "oauth" && ["openai", "openai-chatgpt"].includes(provider))) fail("INVALID_PROVIDER");
    if (input.method !== "oauth" && input.method !== "api_key") fail("INVALID_LOGIN_METHOD", String(input.method));
    const hasEndpointInput = input.protocol !== undefined || input.baseUrl !== undefined || input.modelId !== undefined;
    if (provider !== BAILIAN && !input.custom && hasEndpointInput)
      fail("INVALID_CUSTOM_ENDPOINT", "Endpoint fields require custom=true");
    const direct = provider === BAILIAN || input.custom === true || input.customKey !== undefined || input.customEnv !== undefined;
    if (direct && input.method !== "api_key") fail("INVALID_LOGIN_METHOD", "API key input requires api_key");
    if (direct && (typeof input.customKey !== "string" || !input.customKey.trim()))
      fail("INVALID_CUSTOM_CREDENTIAL", "customKey is required");
    validateCustomEnv(input.customEnv);
    const endpoint = provider === BAILIAN ? bailianEndpoint(input) : input.custom === true ? endpointMetadata(input) : undefined;

    const flow = this.newFlow("create", provider, input.method, input.label?.trim() || provider,
      undefined, endpoint);
    const credential: Credential | undefined = direct ? {
      type: "api_key",
      key: input.customKey,
      ...(input.customEnv && Object.keys(input.customEnv).length ? { env: { ...input.customEnv } } : {}),
    } : undefined;
    const done = this.admission.enter(`login_flow:${flow.flow_id}`);
    void this.runFlow(flow, credential).finally(done).catch(console.error);
    return this.getFlow(flow.flow_id);
  }

  startRelogin(connectionId: string, options: ReloginOptions = {}): LoginFlowView {
    const connection = this.requireConnection(connectionId);
    if (connection.method === "oauth" && ["openai", "openai-chatgpt"].includes(connection.provider)) fail("INVALID_PROVIDER");
    if ([...this.flows.values()].some((f) => f.status === "running" && f.kind === "relogin"
      && f.connection_id === connectionId))
      fail("LOGIN_FLOW_RUNNING", connectionId, { connection_id: connectionId });
    const hadCustomEndpoint = Boolean(connection.protocol || connection.base_url || connection.model_id);
    const custom = connection.provider === BAILIAN || (options.custom ?? hadCustomEndpoint);
    const hasEndpointInput = options.protocol !== undefined || options.baseUrl !== undefined || options.modelId !== undefined;
    if (!custom && hasEndpointInput)
      fail("INVALID_CUSTOM_ENDPOINT", "Endpoint fields require custom=true");
    const direct = custom || options.customKey !== undefined || options.customEnv !== undefined;
    if (direct && connection.method !== "api_key")
      fail("INVALID_LOGIN_METHOD", "API key input requires an api_key connection");
    if (direct && (typeof options.customKey !== "string" || !options.customKey.trim()))
      fail("INVALID_CUSTOM_CREDENTIAL", "A non-empty replacement API key is required");
    validateCustomEnv(options.customEnv);
    const endpoint = connection.provider === BAILIAN ? bailianEndpoint(options, connection) :
      custom ? endpointMetadata(options, connection) : undefined;
    const flow = this.newFlow("relogin", connection.provider, connection.method, connection.label,
      connectionId, endpoint);
    const replacement: Credential | undefined = direct ? {
      type: "api_key", key: options.customKey,
      ...(options.customEnv && Object.keys(options.customEnv).length ? { env: { ...options.customEnv } } : {}),
    } : undefined;
    const done = this.admission.enter(`login_flow:${flow.flow_id}`);
    void this.runFlow(flow, replacement).finally(done).catch(console.error);
    return this.getFlow(flow.flow_id);
  }

  getFlow(flowId: string): LoginFlowView {
    const flow = this.flows.get(flowId);
    if (!flow) return fail("LOGIN_FLOW_NOT_FOUND", flowId, { flow_id: flowId });
    return {
      flow_id: flow.flow_id,
      kind: flow.kind,
      ...(flow.connection_id ? { connection_id: flow.connection_id } : {}),
      provider: flow.provider,
      method: flow.method,
      ...(flow.protocol ? { protocol: flow.protocol } : {}),
      ...(flow.base_url ? { base_url: flow.base_url } : {}),
      ...(flow.model_id ? { model_id: flow.model_id } : {}),
      label: flow.label,
      status: flow.status,
      events: flow.events.map((event) => ({ ...event })),
      prompts: flow.prompts.map((prompt) => ({
        ...prompt,
        ...(prompt.options ? { options: prompt.options.map((option) => ({ ...option })) } : {}),
      })),
      ...(flow.error ? { error: flow.error } : {}),
      ...(flow.error_code ? { error_code: flow.error_code, error_port: flow.error_port, retryable: flow.retryable } : {}),
      created_at: flow.created_at,
    };
  }

  respond(flowId: string, promptId: string, answer: string): LoginFlowView {
    const flow = this.flows.get(flowId);
    if (!flow) return fail("LOGIN_FLOW_NOT_FOUND", flowId, { flow_id: flowId });
    if (flow.status !== "running") fail("LOGIN_FLOW_NOT_RUNNING", flow.status, { flow_id: flowId });
    const pending = flow.pending.get(promptId);
    if (!pending) return fail("LOGIN_PROMPT_NOT_FOUND", promptId, { flow_id: flowId, prompt_id: promptId });
    if (typeof answer !== "string") fail("INVALID_LOGIN_ANSWER", "answer must be a string");
    if (pending.prompt.type === "select" && !pending.prompt.options?.some((option) => option.id === answer))
      fail("INVALID_LOGIN_ANSWER", "Unknown selection", { prompt_id: promptId });
    this.settlePrompt(flow, pending);
    this.resetFlowTimer(flow);
    pending.resolve(answer);
    return this.getFlow(flowId);
  }

  cancel(flowId: string): LoginFlowView {
    const flow = this.flows.get(flowId);
    if (!flow) return fail("LOGIN_FLOW_NOT_FOUND", flowId, { flow_id: flowId });
    if (flow.status === "running") this.endFlow(flow, "cancelled", "Login flow cancelled");
    return this.getFlow(flowId);
  }

  cancelFlow(flowId: string): LoginFlowView {
    return this.cancel(flowId);
  }

  hasRunningFlows(): boolean {
    return [...this.flows.values()].some((flow) => flow.status === "running");
  }

  private resetFlowTimer(flow: LoginFlow) {
    if (flow.timeout) clearTimeout(flow.timeout);
    if (flow.status !== "running") return;
    flow.timeout = setTimeout(() => this.endFlow(flow, "timed_out", "Login flow timed out"), LOGIN_TIMEOUT);
    flow.timeout.unref();
  }

  private rejectPrompts(flow: LoginFlow, text: string) {
    for (const pending of [...flow.pending.values()]) {
      this.settlePrompt(flow, pending);
      pending.reject(new Error(text));
    }
  }

  private endFlow(flow: LoginFlow, status: "cancelled" | "timed_out", error: string) {
    if (flow.status !== "running") return;
    flow.status = status;
    flow.error = error;
    if (flow.timeout) clearTimeout(flow.timeout);
    flow.controller.abort();
    this.rejectPrompts(flow, error);
    flow.events.push({ at: Date.now(), type: "status", status });
  }

  private settlePrompt(flow: LoginFlow, pending: PendingPrompt) {
    flow.pending.delete(pending.prompt.id);
    flow.prompts = flow.prompts.filter((prompt) => prompt.id !== pending.prompt.id);
    if (pending.signal && pending.onAbort) pending.signal.removeEventListener("abort", pending.onAbort);
  }

  private interaction(flow: LoginFlow) {
    return {
      signal: flow.controller.signal,
      notify: (event: any) => {
        if (flow.status !== "running" || !event || typeof event.type !== "string") return;
        const safe: Record<string, unknown> = { at: Date.now(), type: event.type };
        for (const key of [
          "message", "links", "url", "instructions", "userCode", "verificationUri",
          "openBrowserOnConfirm", "copyCodeOnConfirm", "intervalSeconds", "expiresInSeconds",
        ]) if (event[key] !== undefined) safe[key] = event[key];
        flow.events.push(safe as { at: number; type: string });
        this.resetFlowTimer(flow);
      },
      prompt: (input: any): Promise<string> => {
        if (flow.status !== "running") return Promise.reject(new Error("Login flow is not running"));
        const prompt: LoginPrompt = {
          id: id("prompt"),
          type: input.type,
          message: String(input.message ?? ""),
          ...(input.placeholder !== undefined ? { placeholder: String(input.placeholder) } : {}),
          ...(input.options ? {
            options: input.options.map((option: any) => ({
              id: String(option.id), label: String(option.label),
              ...(option.description !== undefined ? { description: String(option.description) } : {}),
            })),
          } : {}),
        };
        return new Promise<string>((resolve, reject) => {
          if (input.signal?.aborted) {
            const error = new Error("Prompt cancelled");
            error.name = "AbortError";
            reject(error);
            return;
          }
          const pending: PendingPrompt = { prompt, resolve, reject, signal: input.signal };
          if (input.signal) {
            pending.onAbort = () => {
              if (!flow.pending.has(prompt.id)) return;
              this.settlePrompt(flow, pending);
              const error = new Error("Prompt cancelled");
              error.name = "AbortError";
              reject(error);
            };
            input.signal.addEventListener("abort", pending.onAbort, { once: true });
          }
          flow.pending.set(prompt.id, pending);
          flow.prompts.push(prompt);
          this.resetFlowTimer(flow);
        });
      },
    };
  }

  private deviceId(): string {
    const file = path.join(STATE, "device-id");
    try {
      const existing = fs.readFileSync(file, "utf8").trim();
      if (existing) return existing;
    } catch {}
    const value = randomUUID();
    try { fs.writeFileSync(file, value + "\n", { mode: platform.privateFileMode, flag: "wx" }); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    return fs.readFileSync(file, "utf8").trim();
  }

  private async login(flow: LoginFlow): Promise<Credential> {
    const { builtinProviders } = await import("@earendil-works/pi-ai/providers/all");
    const provider = builtinProviders().find((candidate) => candidate.id === flow.provider);
    if (!provider) throw new Error(`Unknown built-in provider: ${flow.provider}`);
    const interaction = this.interaction(flow);
    if (flow.method === "api_key") {
      const login = provider.auth.apiKey?.login;
      if (!login) throw new Error(`Provider ${flow.provider} does not support API key login`);
      return await login(interaction);
    }
    const login = provider.auth.oauth?.login;
    if (!login) throw new Error(`Provider ${flow.provider} does not support OAuth login`);
    const options = { getDeviceId: () => this.deviceId() };
    if (flow.provider !== "openai-codex") return await login(interaction, options);

    let callback: OpenAIBrowserCallback | undefined;
    try {
      return await login({
        ...interaction,
        prompt: async (input) => {
          const answer = await interaction.prompt(input);
          if (input.type === "select" && answer === "browser") {
            const resultUrl = `${this.consoleUrl}/flows/${encodeURIComponent(flow.flow_id)}`;
            callback = new OpenAIBrowserCallback(resultUrl, (redirectUrl) => {
              if (flow.status !== "running") return false;
              const pending = [...flow.pending.values()].find(({ prompt }) => prompt.type === "manual_code");
              if (!pending) return false;
              this.settlePrompt(flow, pending);
              this.resetFlowTimer(flow);
              if (redirectUrl === null) pending.reject(new Error("OpenAI did not authorize this sign-in."));
              else pending.resolve(redirectUrl);
              return true;
            });
            // JaXon owns the real socket. Pi uses its existing manual-code
            // path when that socket is occupied and still exchanges the code.
            await callback.listen(interaction.signal);
          }
          return answer;
        },
        notify: (event) => {
          if (event.type === "auth_url") callback?.setAuthorizationUrl(event.url);
          interaction.notify(event);
        },
      }, options);
    } finally {
      callback?.close();
    }
  }

  private assertRunning(flow: LoginFlow) {
    if (flow.status !== "running" || flow.controller.signal.aborted) throw new Error("Login flow is no longer running");
  }

  private async commitCredential(flow: LoginFlow, credential: Credential): Promise<string> {
    const connectionId = flow.kind === "relogin" ? flow.connection_id! : id("conn");
    const dir = path.join(CONNECTIONS, connectionId);
    const authFile = path.join(dir, "auth.json");
    const isNew = flow.kind === "create";
    platform.createPrivateDirectory(dir);
    if (!fs.existsSync(authFile)) fs.writeFileSync(authFile, "{}\n", { mode: platform.privateFileMode, flag: "wx" });
    const realPath = fs.realpathSync(authFile);
    let release: (() => Promise<void>) | undefined;
    let previousAuth: Buffer | null = null;
    let authWritten = false;
    let failed = false;
    try {
      release = await lockfile.lock(realPath, {
        realpath: true,
        retries: { retries: 8, factor: 2, minTimeout: 50, maxTimeout: 500 },
      });
      this.assertRunning(flow);
      if (!isNew) previousAuth = fs.readFileSync(realPath);
      fs.writeFileSync(realPath, JSON.stringify({ [flow.provider]: credential }, null, 2) + "\n", { mode: platform.privateFileMode });
      authWritten = true;
      platform.makePrivateFile(realPath);
      const previous = isNew ? null : this.requireConnection(connectionId);
      const now = Date.now();
      const meta: ConnectionMeta = {
        connection_id: connectionId,
        label: flow.label,
        provider: flow.provider,
        method: flow.method,
        ...(flow.protocol ? { protocol: flow.protocol } : {}),
        ...(flow.base_url ? { base_url: flow.base_url } : {}),
        ...(flow.model_id ? { model_id: flow.model_id } : {}),
        ...(flow.model_candidates ? { model_candidates: flow.model_candidates } : {}),
        status: "active",
        generation: isNew ? 1 : previous!.generation + 1,
        created_at: previous?.created_at ?? now,
        updated_at: now,
        ...(previous?.last_check ? { last_check: previous.last_check } : {}),
      };
      writeJson(path.join(dir, "meta.json"), meta);
    } catch (e) {
      failed = true;
      if (!isNew && authWritten && previousAuth) {
        try { fs.writeFileSync(realPath, previousAuth, { mode: platform.privateFileMode }); } catch {}
      }
      throw e;
    } finally {
      try { if (release) await release(); }
      finally { if (failed && isNew) fs.rmSync(dir, { recursive: true, force: true }); }
    }
    this.clearRetry(connectionId);
    this.connectionChanged(connectionId);
    return connectionId;
  }

  private async runFlow(flow: LoginFlow, directCredential?: Credential) {
    try {
      const credential = directCredential ?? await this.login(flow);
      this.assertRunning(flow);
      this.resetFlowTimer(flow);
      flow.events.push({ at: Date.now(), type: "checking_credentials" });
      const agentDir = path.join(flow.tempDir, "agent");
      const authFile = path.join(agentDir, "auth.json");
      fs.writeFileSync(authFile, JSON.stringify({ [flow.provider]: credential }, null, 2) + "\n", { mode: platform.privateFileMode });
      platform.makePrivateFile(authFile);
      const health = await checkProvider(flow, authFile, flow.home);
      this.assertRunning(flow);
      if (health.result !== "ready")
        throw new Error(`Credential verification failed: ${health.result}${health.detail ? ` (${health.detail})` : ""}`);
      if (flow.provider === BAILIAN && flow.base_url && flow.model_id) {
        flow.model_candidates = await bailianModels(authFile, flow.base_url, flow.model_id);
        this.assertRunning(flow);
      }
      const verifiedAuth = JSON.parse(fs.readFileSync(authFile, "utf8"));
      const verifiedCredential = (verifiedAuth[flow.provider] ?? credential) as Credential;
      const connectionId = await this.commitCredential(flow, verifiedCredential);
      flow.connection_id = connectionId;
      flow.status = "succeeded";
      if (flow.timeout) clearTimeout(flow.timeout);
      flow.events.push({ at: Date.now(), type: "status", status: "succeeded" });
    } catch (e) {
      if (flow.status === "running") {
        flow.status = "failed";
        flow.error = message(e);
        if (e instanceof OpError && e.code === "LOGIN_CALLBACK_PORT_BUSY") {
          flow.error_code = e.code;
          flow.error_port = Number(e.details.port);
          flow.retryable = true;
        }
        if (flow.timeout) clearTimeout(flow.timeout);
        flow.events.push({ at: Date.now(), type: "status", status: "failed" });
      }
    } finally {
      const cleanup = this.admission.enter("conn_cleanup");
      try {
        if (flow.timeout) clearTimeout(flow.timeout);
        this.rejectPrompts(flow, "Login flow has ended");
        fs.rmSync(flow.tempDir, { recursive: true, force: true });
      } finally { cleanup(); }
    }
  }

  checkConnection(connectionId: string, timeout = 15_000): Promise<ConnectionCheck> {
    const existing = this.checks.get(connectionId);
    if (existing) return existing;
    const done = this.admission.tryEnter(`conn_health:${connectionId}`);
    if (!done) return Promise.reject(new OpError("DAEMON_RESTARTED"));
    const check = this.performCheck(connectionId, timeout).finally(() => {
      if (this.checks.get(connectionId) === check) this.checks.delete(connectionId);
      done();
    });
    this.checks.set(connectionId, check);
    return check;
  }

  private clearRetry(connectionId: string) {
    const retry = this.retries.get(connectionId);
    if (retry?.timer) clearTimeout(retry.timer);
    this.retries.delete(connectionId);
  }

  private scheduleRetry(connectionId: string) {
    const previous = this.retries.get(connectionId);
    if (previous?.timer) clearTimeout(previous.timer);
    const failures = (previous?.failures ?? 0) + 1;
    const delay = Math.min(MAX_RETRY_DELAY, 30_000 * 2 ** Math.min(failures - 1, 10));
    const retry: RetryState = { failures };
    retry.timer = setTimeout(() => {
      retry.timer = undefined;
      void this.checkConnection(connectionId).catch(() => {});
    }, delay);
    retry.timer.unref();
    this.retries.set(connectionId, retry);
  }

  private async performCheck(connectionId: string, timeout: number): Promise<ConnectionCheck> {
    this.requireConnection(connectionId);
    const initial = this.requireConnection(connectionId);
    const health = await checkProvider(initial, connectionAuthFile(connectionId), undefined, timeout);
    const meta = this.requireConnection(connectionId);
    // A relogin may have replaced the credential while this process was running.
    // Its result belongs to the old generation and must not undo the successful login.
    if (meta.generation !== initial.generation)
      return { status: meta.status, result: health.result, ...(health.detail ? { detail: health.detail } : {}) };
    if (health.result === "inconclusive") {
      this.scheduleRetry(connectionId);
      return { status: meta.status, result: health.result, ...(health.detail ? { detail: health.detail } : {}) };
    }

    this.clearRetry(connectionId);
    const nextStatus: ConnectionStatus = health.result === "ready" ? "active" : "expired";
    const changed = meta.status !== nextStatus;
    const now = Date.now();
    const next: ConnectionMeta = {
      ...meta,
      status: nextStatus,
      updated_at: now,
      last_check: { result: health.result, at: now, ...(health.detail ? { detail: health.detail } : {}) },
    };
    writeJson(path.join(CONNECTIONS, connectionId, "meta.json"), next);
    if (changed) this.connectionChanged(connectionId);
    return { status: nextStatus, result: health.result, ...(health.detail ? { detail: health.detail } : {}) };
  }
}
