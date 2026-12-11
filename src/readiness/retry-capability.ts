import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { connectionMeta, current, harnessOf, listPresets, settingsOf } from "../agents/directory-store.ts";
import { readNativeConnection } from "../connections/native.ts";
import { candidateExecutables, nativeConfigFingerprint, resolveExplicitExecutable } from "../native-cli/environment.ts";
import { childMismatch, forgetExitedChild, registerChild } from "../platform/children.ts";
import { scratchDirectory } from "../platform/temporary.ts";
import { runtimeBin } from "../environment/runtime-binaries.ts";
import { fail } from "../ops/errors.ts";
import { platform } from "../platform/index.ts";
import { STATE } from "../root.ts";
import { sessionSourceKind } from "../sessions/source-kind.ts";
import { atomic, json } from "../stations/station-store.ts";
import { probeRetryCapability } from "./retry-probe.ts";

export const RETRY_CAPABILITY_BLOCK = "BLOCKED_HARNESS_RETRY_CAPABILITY";
export type RetryCapabilityRecord = {
  fingerprint: string;
  harness: string;
  provider: string;
  transport: string;
  state: "pending_human" | "verified" | "rejected";
  risk_authorized: boolean;
  blocker: typeof RETRY_CAPABILITY_BLOCK | null;
  last_probe?: { tested_at: number; connect: boolean; stream: boolean };
};
export type RetryCapabilityDecision = "authorize" | "revoke" | "reject";
export type RetrySource = {
  harness: string;
  provider: string;
  model: string;
  connection: string | null;
  modelData?: string;
  settings?: Record<string, unknown>;
  extensionsFingerprint?: string;
  refresh?: () => RetrySource;
};

const file = path.join(STATE, "harness-retry-capabilities.json");
const keyPath = path.join(STATE, "harness-retry-capability.key");
function fingerprintKey() {
  try { return fs.readFileSync(keyPath); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  platform.createPrivateDirectory(STATE);
  try { fs.writeFileSync(keyPath, randomBytes(32), { flag: "wx", mode: platform.privateFileMode, flush: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  return fs.readFileSync(keyPath);
}
const registry = (): Record<string, RetryCapabilityRecord> => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
};
function save(rows: Record<string, RetryCapabilityRecord>) {
  platform.createPrivateDirectory(STATE);
  atomic(file, json(rows));
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, nested]) => [key, canonical(nested)]));
}
export function retrySourceForDirectory(dir: string): RetrySource {
  const settings = settingsOf(dir);
  let modelData: string | undefined;
  try { modelData = fs.readFileSync(path.join(dir, "models.json"), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const extensions = path.join(dir, "extensions");
  const entries = fs.existsSync(extensions) ? fs.readdirSync(extensions).sort().filter(leaf => /\.entry\.[jt]s$/.test(leaf)) : [];
  const extensionsFingerprint = entries.length ? createHash("sha256").update(JSON.stringify(entries.map(leaf => [leaf,
    createHash("sha256").update(fs.readFileSync(path.join(extensions, leaf))).digest("hex"),
  ]))).digest("hex") : undefined;
  return { refresh: () => retrySourceForDirectory(dir), extensionsFingerprint, harness: sessionSourceKind(settings) ?? "unsupported", provider: settings.defaultProvider ?? "",
    model: settings.defaultModel ?? "", connection: harnessOf(dir).connection, modelData, settings };
}
function executableIdentity(executable: string | null) {
  if (!executable) return null;
  try {
    const target = fs.realpathSync(executable);
    const { size, mtimeMs, ino, dev } = fs.statSync(target);
    return [target, size, mtimeMs, ino, dev];
  } catch { return [executable, "unavailable"]; }
}
const safeLabel = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(value) ? value : "unknown";
const observed = new Map<string, RetrySource>();
let probeInFlight = false;

function providerDefinition(source: RetrySource) {
  const providers = source.modelData ? JSON.parse(source.modelData).providers : undefined;
  return providers && Object.hasOwn(providers, source.provider) ? providers[source.provider] : undefined;
}
function identify(source: RetrySource) {
  const { harness, provider, model, connection, settings } = source;
  const definition = providerDefinition(source);
  const target = Array.isArray(definition?.models) ? definition.models.find((entry: any) => entry?.id === model) : undefined;
  const transport = harness === "pi" ? target?.api ?? definition?.api ?? "pi_default" : harness === "antigravity" ? "acp" : "stream_json";
  const credential = connection ? connectionMeta(connection) : undefined;
  const native = connection ? readNativeConnection(connection) : undefined;
  const runtime = harness === "pi" ? [executableIdentity(runtimeBin("@earendil-works/pi-coding-agent", "pi")),
    executableIdentity(process.execPath)] : native && [nativeConfigFingerprint(native.kind, native.executable_path),
    (native.executable_path ? [resolveExplicitExecutable(native.executable_path, process.env)] : candidateExecutables(native.kind, process.env)).map(executableIdentity)];
  const options = Object.fromEntries(Object.entries(settings ?? {}).filter(([key]) =>
    /retry|proxy|transport|network|timeout|fetch|sdk|thinking|http/i.test(key)));
  const fingerprint = createHmac("sha256", fingerprintKey()).update(JSON.stringify(canonical([
    harness, provider, transport, model, connection,
    credential && [credential.generation, credential.base_url, credential.protocol, credential.provider],
    native && [native.generation, native.kind, native.model_id], definition, options, source.extensionsFingerprint,
    process.version, runtime,
  ]))).digest("hex");
  return { fingerprint, harness: safeLabel(harness), provider: safeLabel(provider), transport: safeLabel(transport) };
}
export function observeRetryCapability(source: RetrySource): RetryCapabilityRecord {
  const identity = identify(source);
  if (observed.size >= 2048 && !observed.has(identity.fingerprint)) observed.delete(observed.keys().next().value!);
  observed.set(identity.fingerprint, source);
  const rows = registry();
  const current = rows[identity.fingerprint];
  if (current) return current;
  const created: RetryCapabilityRecord = { ...identity, state: "pending_human", risk_authorized: false, blocker: RETRY_CAPABILITY_BLOCK };
  rows[identity.fingerprint] = created;
  save(rows);
  return created;
}
export function listRetryCapabilities(): RetryCapabilityRecord[] {
  return Object.values(registry());
}
function registeredSource(fingerprint: string): RetrySource | undefined {
  const original = observed.get(fingerprint);
  if (original) {
    try {
      const source = original.refresh?.() ?? original;
      if (identify(source).fingerprint === fingerprint) return source;
    } catch { /* The old projection may no longer exist. */ }
  }
  for (const { name } of listPresets()) {
    try {
      const source = retrySourceForDirectory(current(name).dir);
      if (identify(source).fingerprint === fingerprint) return source;
    } catch { /* Other presets do not determine this source. */ }
  }
}

export function decideRetryCapability(fingerprint: string, decision: RetryCapabilityDecision): RetryCapabilityRecord {
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) return fail("INVALID_ARGUMENT");
  const rows = registry();
  const current = rows[fingerprint];
  if (!current || !["authorize", "reject", "revoke"].includes(decision) ||
      (decision === "authorize" && (current.state !== "pending_human" || !registeredSource(fingerprint)))) return fail("INVALID_ARGUMENT");
  const next: RetryCapabilityRecord = { ...current,
    state: decision === "reject" ? "rejected" : current.state,
    blocker: decision === "reject" ? RETRY_CAPABILITY_BLOCK : current.blocker,
    risk_authorized: decision === "authorize",
  };
  rows[fingerprint] = next;
  save(rows);
  return next;
}
function recordRetryProbe(fingerprint: string, phases: { connect: boolean; stream: boolean }): RetryCapabilityRecord {
  const rows = registry();
  const row = rows[fingerprint];
  if (!row) return fail("INVALID_ARGUMENT");
  if (row.state === "rejected") return row;
  const verified = phases.connect && phases.stream;
  rows[fingerprint] = { ...row, state: verified ? "verified" : "pending_human",
    blocker: verified ? null : RETRY_CAPABILITY_BLOCK, risk_authorized: !verified && row.risk_authorized,
    last_probe: { tested_at: Date.now(), ...phases } };
  save(rows);
  return rows[fingerprint]!;
}
export async function probeRegisteredRetryCapability(fingerprint: string): Promise<RetryCapabilityRecord> {
  const current = () => registeredSource(fingerprint) ?? fail("INVALID_ARGUMENT");
  const source = current();
  if (registry()[fingerprint]?.state === "rejected") return fail("INVALID_ARGUMENT");
  if (probeInFlight) return fail("SESSION_BUSY");
  const definition = providerDefinition(source);
  const model = Array.isArray(definition?.models) ? definition.models.find((item: any) => item?.id === source.model) : undefined;
  const override = definition?.modelOverrides?.[source.model];
  const baseUrl = override?.baseUrl ?? model?.baseUrl ?? definition?.baseUrl;
  let plainHttp = false;
  try { plainHttp = new URL(baseUrl).protocol === "http:"; } catch { /* No controllable transport. */ }
  if (source.harness !== "pi" || !plainHttp || source.extensionsFingerprint ||
      (model?.api && model.api !== definition?.api) || (override?.api && override.api !== definition?.api))
    return recordRetryProbe(fingerprint, { connect: false, stream: false });
  const root = scratchDirectory("harness-retry");
  const children = new Map<number, NonNullable<ReturnType<typeof registerChild>>>();
  const kill = () => {
    for (const child of children.values()) {
      if (childMismatch(child)) continue;
      try {
        if (platform.signalIdentifiedProcess) platform.signalIdentifiedProcess(child, "SIGKILL");
        else platform.signalProcess(child.pid, "SIGKILL");
      } catch { /* Already exited. */ }
    }
  };
  probeInFlight = true;
  process.once("exit", kill);
  try {
    fs.writeFileSync(path.join(root, "settings.json"), json(source.settings ?? {}), { mode: platform.privateFileMode });
    if (source.modelData) fs.writeFileSync(path.join(root, "models.json"), source.modelData, { mode: platform.privateFileMode });
    const probe = await probeRetryCapability({ harness: "pi", snapshot: root, provider: source.provider, model: source.model }, {
      onSpawn: pid => {
        const child = registerChild(STATE, pid, { kind: "readiness-probe", instance_id: fingerprint });
        if (child) children.set(child.pid, child);
      },
    });
    current();
    const validTransport = typeof definition?.api === "string" && probe.api === definition.api;
    return recordRetryProbe(fingerprint, { connect: validTransport && probe.connection_establishment.outcome === "passed" && probe.connection_establishment.connection_failures > 0,
      stream: validTransport && probe.mid_stream.outcome === "passed" && probe.mid_stream.model_data_before_break });
  } finally {
    process.off("exit", kill);
    for (const child of children.values()) forgetExitedChild(STATE, child);
    fs.rmSync(root, { recursive: true, force: true });
    probeInFlight = false;
  }
}
export function requireRetryCapability(source: RetrySource): { network_recovery_unverified?: true } {
  const row = observeRetryCapability(source);
  if (row.state === "verified") return {};
  if (row.state === "pending_human" && row.risk_authorized) return { network_recovery_unverified: true };
  return fail("BACKEND_UNAVAILABLE", "", { reason: "harness_retry_capability", blocker: RETRY_CAPABILITY_BLOCK });
}
