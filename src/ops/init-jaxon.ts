import * as store from "../agents/directory-store.ts";
import { clerkConfig } from "../clerk/runtime.ts";
import type { ConnectionManager, PublicConnection } from "../connections/manager.ts";
import type { ReadinessService } from "../readiness/service.ts";
import { initJaxonInput, initJaxonSchema } from "./catalog.ts";
import { fail, OpError } from "./errors.ts";
import { IdempotencyStore, requestIdentity } from "./idempotency.ts";

const OP = "init_jaxon";
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const invalid = () => fail("INVALID_ARGUMENT");

function normalize(raw: unknown) {
  if (!raw || typeof raw !== "object" || Object.keys(raw).some(key => !Object.hasOwn(initJaxonSchema, key))) return;
  const parsed = initJaxonInput.safeParse(raw);
  if (!parsed.success) return;
  const { connection, connection_id, model, model_id, thinking, base_url, protocol, provider, client_request_id } = parsed.data;
  if ((connection !== undefined && connection_id !== undefined && connection !== connection_id) ||
      (model !== undefined && model_id !== undefined && model !== model_id)) return;
  return {
    connection: connection ?? connection_id,
    model: (model ?? model_id)!, thinking, base_url,
    protocol: protocol ?? (base_url === undefined ? undefined : "openai-completions" as const),
    provider: provider ?? (base_url === undefined ? undefined : "local"),
    client_request_id,
  };
}

function loopback(base: string) {
  let url: URL;
  try { url = new URL(base); } catch { return invalid(); }
  if (!["http:", "https:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname) ||
      url.username || url.password || [...url.searchParams.keys()].some(key => /key|token|secret|password|auth|credential|signature|cookie/i.test(key))) invalid();
  return url.toString();
}

function needsAuth(connections: ConnectionManager): never {
  return fail("NEEDS_HUMAN_AUTH", "", { console_url: `${connections.consoleUrl}/connections` });
}

function selectConnection(connections: ConnectionManager, selector?: string): PublicConnection {
  const entries = connections.listPi();
  const notFound = () => fail("CONNECTION_NOT_FOUND", "", { console_url: `${connections.consoleUrl}/connections` });
  const ambiguous = (candidates: PublicConnection[]) => fail("INVALID_ARGUMENT", "", {
    candidates: candidates.map(({ connection_id, label }) => ({ connection_id, label })),
  });
  if (selector !== undefined) {
    const byId = entries.find(entry => entry.connection_id === selector);
    const matches = byId ? [byId] : entries.filter(entry => entry.label === selector);
    if (!matches.length) {
      if (connections.list().some(entry => "native_cli" in entry && (entry.connection_id === selector || entry.label === selector)))
        return fail("INVALID_ARGUMENT", "", { console_url: `${connections.consoleUrl}/agents` });
      return notFound();
    }
    if (matches.length > 1) return ambiguous(matches);
    const selected = matches[0]!;
    return connections.isUsable(selected) ? selected : needsAuth(connections);
  }
  if (!entries.length) return notFound();
  const usable = entries.filter(entry => connections.isUsable(entry));
  if (!usable.length) return needsAuth(connections);
  if (usable.length > 1) return ambiguous(usable);
  return usable[0]!;
}

export function initJaXon(raw: unknown, connections: ConnectionManager, readiness: ReadinessService, idempotency: IdempotencyStore) {
  const params = normalize(raw);
  const identityParams = params ?? (raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {});
  const request = requestIdentity(OP, identityParams);
  const execute = async () => {
    const release = await store.acquireLock(OP, 75_000);
    try {
      const base = store.current(store.JAXON);
      const saved = store.jaxonInitialization(base.dir);
      if (request && saved?.request?.id === request.id) {
        if (saved.request.sha !== request.sha) fail("REQUEST_ID_CONFLICT", request.id);
        return saved.result;
      }
      const assertUninitialized = (cur: store.RevisionInfo) => {
        if (store.jaxonInitialization(cur.dir)?.result.initialized || readiness.isReady(store.JAXON, cur))
          throw new OpError("JAXON_ALREADY_INITIALIZED", "JaXon is already initialized and ready. Use ask_jaxon for subsequent agent or station management.");
      };
      assertUninitialized(base);
      if (!params) return invalid();
      const { base_url, model, thinking } = params;
      let connection: PublicConnection | undefined;
      let provider: string;
      let models: string | undefined;
      if (base_url !== undefined) {
        if (params.connection !== undefined) return invalid();
        provider = params.provider!;
        models = store.endpointModels(provider, params.protocol!, loopback(base_url), model, true);
      } else {
        if (params.protocol !== undefined || params.provider !== undefined) return invalid();
        connection = selectConnection(connections, params.connection);
        provider = connection.provider;
        models = store.connectionModels(connection, model);
      }
      const connectionId = connection?.connection_id ?? null;
      const settings = store.settingsOf(base.dir);
      const level = thinking ?? settings?.defaultThinkingLevel ?? "low";
      const patch = {
        "settings.json": json({ ...settings, defaultProvider: provider, defaultModel: model, defaultThinkingLevel: level }),
        "harness.json": json({ connection: connectionId }),
        "models.json": models ?? null,
      };
      const probe = await readiness.probeCandidate(base, patch, connection);
      if (!probe.passed) return fail("AGENT_NOT_READY", "", { agent: store.JAXON, readiness: "test_failed",
        reason: probe.reason, diagnostic: probe.diagnostic });
      return await store.commitJaXonInitialization(base, patch, assertUninitialized, { probe: probe.probe, request }, () => {
        if (connection) {
          const latest = connections.get(connection.connection_id);
          if (!connections.isUsable(latest)) needsAuth(connections);
          if (latest.generation !== connection.generation || latest.provider !== connection.provider ||
              latest.protocol !== connection.protocol || latest.base_url !== connection.base_url) fail("REVISION_CONFLICT");
        }
        const clerk = clerkConfig();
        return {
          initialized: true, agent: store.JAXON, connection: connectionId, provider, model, thinking: level,
          readiness: { state: "ready", tested_at: new Date(probe.probe.tested_at).toISOString() },
          clerk: { same_as_jaxon: clerk.same_as_jaxon,
            connection: clerk.same_as_jaxon ? connectionId : clerk.connection,
            model: clerk.same_as_jaxon ? model : clerk.model },
        };
      });
    } finally { release(); }
  };
  return request ? idempotency.execute(OP, identityParams, execute) : execute();
}
