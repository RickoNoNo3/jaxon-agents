import { businessDirectory } from "../release/opening-state.ts";
import { assertNoPresetConfigRefs, readSnapshotConfig } from "../sessions/snapshot-config.ts";
import { readNativeConnection } from "../connections/native.ts";
import { copySkill, overlaySkills, skillEntries, skillsLocation, workingSkills } from "./skills-directory.ts";
import { changeServer, serverChange } from "./mcp-server-config.ts";
import { defaultSessionSwitch, isSessionSwitch, sessionSwitchKey, sessionSwitchValues, type SessionSwitch } from "./session-switch.ts";
import * as fs from "node:fs";
import { platform } from "../platform/index.ts";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { CODE_ROOT, DATA_ROOT, STATE } from "../root.ts";
import { isPiSessionSource, sessionSourceKind } from "../sessions/source-kind.ts";
import type { PromiseCommit } from "../ops/promise.ts";
import { fail } from "../ops/errors.ts";
import type { ConnectionMeta } from "../connections/types.ts";
import { LOOPBACK_SDK_PLACEHOLDER } from "../environment/local-model-endpoint.ts";
import { syncDirectory } from "../sessions/objects.ts";
import { BAILIAN } from "../connections/bailian.ts";

export { STATE };
export const AGENTS = path.join(DATA_ROOT, "agents");
export const JAXON = "JaXon";
const PROTECTED = "extensions/mcp-bridge.entry.ts";
const SOURCE_APPLICATION = ".source-application.json";
const SOURCE_APPLICATION_CURSOR = ".source-application.cursor";
const internalRevisionFiles = new Set([SOURCE_APPLICATION, SOURCE_APPLICATION_CURSOR, `${SOURCE_APPLICATION_CURSOR}.tmp`]);
const INITIALIZATION = ".jaxon-initialization.json";
const sessionsDirectory = () => businessDirectory(DATA_ROOT, "sessions");

export type Patch = Record<string, string | null>;
export interface RevisionInfo { presetId: string; rev: string; dir: string }
export interface JaXonInitialization {
  result: {
    initialized: true;
    agent: typeof JAXON;
    revision: string;
    connection: string | null;
    provider: string;
    model: string;
    thinking: string;
    readiness: { state: "ready"; tested_at: string };
    clerk: { same_as_jaxon: boolean; connection: string | null; model: string | null };
  };
  probe: { key: string; generation: number; tested_at: number };
  request?: { id: string; sha: string };
}
export function jaxonInitialization(dir: string): JaXonInitialization | null {
  return readJson(path.join(dir, INITIALIZATION));
}

const read = (p: string) => fs.readFileSync(p, "utf8").trim();
const readJson = (p: string, fallback: any = null) => {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fallback; }
};
export const writeJson = (file: string, data: unknown, mode?: number) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2) + "\n", { mode });
  fs.renameSync(`${file}.tmp`, file);
};
const writeAtomic = (file: string, data: string, mode?: number, commit?: PromiseCommit) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode, flush: Boolean(commit) });
    if (commit) commit(() => fs.renameSync(tmp, file));
    else fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
};

/** Kernel-held mutex: no stale lock files and no PID to trust. */
export async function acquireLock(name: string, timeoutMs = 10_000): Promise<() => void> {
  try {
    const server = await platform.instanceLock(DATA_ROOT, name, timeoutMs, { discardConnections: false });
    return () => server.close();
  } catch {
    return fail("LOCK_BUSY", name);
  }
}

async function withPresetLock<T>(name: string, fn: () => T | Promise<T>): Promise<T> {
  const release = await acquireLock(`preset:${name}`);
  try { return await fn(); } finally { release(); }
}

export function withCurrentPreset<T>(name: string, expected: string | undefined, action: (current: RevisionInfo) => T | Promise<T>) {
  return withPresetLock(name, () => {
    const selected = current(name);
    if (expected !== undefined && expected !== selected.rev) fail("REVISION_CONFLICT", `current is ${selected.rev}`);
    return action(selected);
  });
}

const presetDir = (name: string) => {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) fail("INVALID_PRESET_NAME", name);
  return path.join(AGENTS, name);
};
const descriptionFile = (name: string) => path.join(presetDir(name), "DESCRIPTION");
const description = (name: string) => {
  try { return read(descriptionFile(name)); } catch { return ""; }
};
const duplicatedFrom = (name: string) => {
  const value = readJson(path.join(presetDir(name), "DUPLICATED_FROM"));
  return value && typeof value.name === "string" && typeof value.revision === "string"
    ? { name: value.name as string, revision: value.revision as string } : undefined;
};

export function current(name: string, revision?: string): RevisionInfo {
  const dir = presetDir(name);
  const pointer = path.join(dir, "CURRENT");
  if (!fs.existsSync(pointer)) fail("PRESET_NOT_FOUND", name);
  const rev = revision ?? read(pointer);
  if (!/^rev_\d{4,}$/.test(rev)) fail("INVALID_REVISION", rev);
  const revDir = path.join(dir, "revisions", rev);
  if (!fs.existsSync(revDir)) fail("REVISION_NOT_FOUND", rev);
  return { presetId: read(path.join(dir, "PRESET_ID")), rev, dir: revDir };
}

function snapshotConfigOf(dir: string, name: "settings.json" | "harness.json") {
  if (path.basename(dir) !== "preset-snapshot") return readJson(path.join(dir, name), {});
  const bytes = readSnapshotConfig(dir, name);
  return bytes === null ? {} : JSON.parse(bytes.toString("utf8"));
}
export const settingsOf = (dir: string) => snapshotConfigOf(dir, "settings.json");
export const hasDefaultModel = (settings: any): boolean =>
  isPiSessionSource(settings) && typeof settings?.defaultProvider === "string" && !!settings.defaultProvider.trim() &&
  typeof settings.defaultModel === "string" && !!settings.defaultModel.trim();
export function sessionSwitchFields(name: string, dir?: string): { session_switch?: SessionSwitch } {
  if (name === JAXON) return {};
  let source = dir;
  if (!source) {
    try { source = current(name).dir; }
    catch (error) {
      if ((error as { code?: string })?.code !== "PRESET_NOT_FOUND") throw error;
    }
  }
  const value = source ? settingsOf(source)?.[sessionSwitchKey] : undefined;
  return { session_switch: isSessionSwitch(value) ? value : defaultSessionSwitch };
}
export const harnessOf = (dir: string): { connection: string | null } => {
  const h = snapshotConfigOf(dir, "harness.json");
  return { connection: typeof h.connection === "string" && h.connection ? h.connection : null };
};
export function connectionMeta(id: string): ConnectionMeta | null {
  if (!/^conn_[A-Za-z0-9_-]+$/.test(id)) return null;
  const meta = readJson(path.join(STATE, "connections", id, "meta.json"));
  return meta?.method === "oauth" || meta?.method === "api_key" ? meta : null;
}
export const connectionAuthFile = (id: string) => path.join(STATE, "connections", id, "auth.json");

const CUSTOM_APIS = { openai: "openai-completions", anthropic: "anthropic-messages", google: "google-generative-ai" } as const;
export function endpointModels(provider: string, protocol: string, baseUrl: string, model: string, loopback = false) {
  return JSON.stringify({ providers: { [provider]: {
    baseUrl, api: protocol, ...(loopback ? { apiKey: LOOPBACK_SDK_PLACEHOLDER } : {}),
    models: [{ id: model, name: model, input: provider === BAILIAN ? ["text"] : ["text", "image"], contextWindow: 131072, maxTokens: 8192 }],
  } } }, null, 2) + "\n";
}
export function connectionModels(meta: ConnectionMeta, model: string) {
  if (!meta.protocol || !meta.base_url) return;
  return endpointModels(meta.provider, CUSTOM_APIS[meta.protocol] ?? meta.protocol, meta.base_url, model);
}

/** Turns a custom connection into the provider and model declarations used by real Pi sessions. */
export function revisionForConnection(settings: any, connection: string | null) {
  const next = { ...settings };
  let modelsJson: string | undefined;
  if (!connection) {
    if (next.backend_kind && next.backend_kind !== "pi") {
      delete next.backend_kind;
      delete next.defaultProvider;
    }
    return { settings: next, modelsJson };
  }
  const native = readNativeConnection(connection);
  if (native) return { settings: { ...next, backend_kind: native.kind, defaultProvider: native.kind }, modelsJson };
  if (next.backend_kind && next.backend_kind !== "pi") {
    delete next.backend_kind;
    next.defaultProvider = connectionMeta(connection)?.provider;
  }
  const meta = connectionMeta(connection);
  if (!meta) return { settings: next, modelsJson };
  if (meta.protocol && meta.base_url && meta.model_id) {
    if (next.defaultProvider !== meta.provider) {
      next.defaultProvider = meta.provider;
      next.defaultModel = meta.model_id;
    } else if (!next.defaultModel) next.defaultModel = meta.model_id;
    const model = next.defaultModel ?? meta.model_id;
    modelsJson = connectionModels(meta, model);
  }
  return { settings: next, modelsJson };
}

export function listPresets() {
  if (!fs.existsSync(AGENTS)) return [];
  return fs.readdirSync(AGENTS).filter((n) => !n.startsWith(".") && fs.existsSync(path.join(AGENTS, n, "CURRENT")))
    .map((name) => {
      const cur = current(name);
      const duplicated_from = duplicatedFrom(name);
      return { name, description: description(name), revision: cur.rev, connection: harnessOf(cur.dir).connection,
        ...(duplicated_from ? { duplicated_from } : {}) };
    });
}

const orphanDir = (presetId: string) => path.join(STATE, "orphaned-credentials", presetId);
function mcpCredentialSource(name: string, presetId: string) {
  const live = path.join(presetDir(name), "credentials");
  return fs.existsSync(live) ? live : orphanDir(presetId);
}

export function setMcpAuth(name: string, json: string) {
  JSON.parse(json);
  return withPresetLock(name, () => {
    const cur = current(name);
    const dir = path.join(presetDir(name), "credentials");
    platform.createPrivateDirectory(dir);
    writeAtomic(path.join(dir, "mcp-auth.json"), json, platform.privateFileMode);
    return { name, preset_id: cur.presetId };
  });
}

export function presetInUse(presetId: string) {
  return fs.existsSync(sessionsDirectory()) && fs.readdirSync(sessionsDirectory()).some((id) => {
    const m = readJson(path.join(sessionsDirectory(), id, "meta.json"));
    return m?.preset_id === presetId && m.status !== "closed";
  });
}

export function releaseOrphanCredentials(presetId: string) {
  if (!presetInUse(presetId)) fs.rmSync(orphanDir(presetId), { recursive: true, force: true });
}

const SECRET = /key|token|secret|password|authorization|headers|env/i;
const redact = (v: any): any => Array.isArray(v) ? v.map(redact)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET.test(k) ? "***" : redact(x)])) : v;
function walk(dir: string, base = dir): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]);
}

export function getPresetRedacted(name: string, includeFiles = true) {
  const { presetId, rev, dir } = current(name);
  const files: Record<string, unknown> = {};
  const live = workingSkills(dir);
  const hasWork = includeFiles && fs.existsSync(live);
  const revisionFiles = includeFiles ? walk(dir).filter(f => !hasWork || !f.startsWith("skills/")) : [];
  const skillFiles = hasWork ? walk(live).map(f => "skills/" + f) : [];
  for (const f of [...revisionFiles, ...skillFiles]) {
    if (f === INITIALIZATION || internalRevisionFiles.has(f)) continue;
    const file = hasWork && f.startsWith("skills/") ? path.join(live, f.slice(7)) : path.join(dir, f);
    if (f.startsWith("skills/") && !fs.lstatSync(file).isFile()) continue;
    const text = fs.readFileSync(file, "utf8");
    try { files[f] = f.endsWith(".json") ? redact(JSON.parse(text)) : text; } catch { files[f] = "<invalid json>"; }
  }
  let mcp: string[] = [];
  try { mcp = Object.keys(JSON.parse(fs.readFileSync(path.join(mcpCredentialSource(name, presetId), "mcp-auth.json"), "utf8"))); } catch {}
  const duplicated_from = duplicatedFrom(name);
  return {
    name, description: description(name), preset_id: presetId, revision: rev,
    connection: harnessOf(dir).connection, files, mcp_credentials_configured: mcp, ...sessionSwitchFields(name, dir),
    ...(duplicated_from ? { duplicated_from } : {}),
    revisions: fs.readdirSync(path.join(presetDir(name), "revisions")).filter((r) => /^rev_/.test(r)).sort(),
  };
}

function applyPatch(revDir: string, patch: Patch) {
  for (const [rel, content] of Object.entries(patch)) {
    const norm = path.normalize(rel).replaceAll("\\", "/");
    if (path.isAbsolute(norm) || norm.startsWith("..")) fail("INVALID_PATCH_PATH", rel);
    const rootEntry = norm.split("/", 1)[0]!.toLowerCase().replace(/[. ]+$/, "");
    if (norm === PROTECTED || (rootEntry === INITIALIZATION || internalRevisionFiles.has(rootEntry))) fail("PROTECTED_FILE", rel);
    if (norm.startsWith("credentials") || path.basename(norm) === "auth.json" || path.basename(norm) === "mcp-auth.json")
      fail("CREDENTIALS_NOT_VIA_AGENT", rel);
    const target = path.join(revDir, norm);
    if (content === null) fs.rmSync(target, { recursive: true, force: true });
    else {
      if (norm.endsWith(".json")) JSON.parse(content);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
  }
}

function validateSessionSwitch(name: string, value: unknown, present: boolean) {
  if (!present) return;
  if (name === JAXON) fail("INVALID_ARGUMENT", "Session switch policy does not apply to JaXon", { field: "session_switch" });
  if (!isSessionSwitch(value)) fail("INVALID_ARGUMENT", `Session switch policy must be one of: ${sessionSwitchValues.join(", ")}`, { field: "session_switch" });
}

function applySessionSwitch(name: string, dir: string, value?: SessionSwitch | null) {
  const settings = settingsOf(dir);
  const hasSetting = settings != null && Object.hasOwn(settings, sessionSwitchKey);
  validateSessionSwitch(name, settings?.[sessionSwitchKey], hasSetting);
  if (value === undefined) return;
  if (name === JAXON) fail("INVALID_ARGUMENT", "Session switch policy does not apply to JaXon", { field: "session_switch" });
  if (value === null && !hasSetting) return;
  if (!settings || typeof settings !== "object" || Array.isArray(settings))
    fail("INVALID_ARGUMENT", "settings.json must be an object to set a session switch policy", { field: "session_switch" });
  if (value === null) delete settings[sessionSwitchKey];
  else {
    validateSessionSwitch(name, value, true);
    settings[sessionSwitchKey] = value;
  }
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(settings, null, 2) + "\n");
}

function validateRevision(name: string, dir: string) {
  const settings = settingsOf(dir);
  const { connection } = harnessOf(dir);
  const kind = sessionSourceKind(settings);
  const native = connection ? readNativeConnection(connection) : null;
  if (native || kind !== "pi") {
    if (name === JAXON || !native || kind !== native.kind || settings.defaultProvider !== native.kind)
      fail("BACKEND_UNAVAILABLE");
    return;
  }
  if (!connection) return;
  const meta = connectionMeta(connection);
  if (!meta) return fail("CONNECTION_NOT_FOUND", connection, { connection_id: connection });
  if (settings.defaultProvider && settings.defaultProvider !== meta.provider)
    return fail("CONNECTION_PROVIDER_MISMATCH", `${connection} is ${meta.provider}, preset needs ${settings.defaultProvider}`,
      { connection_id: connection, expected_provider: settings.defaultProvider });
}

/** Builds a complete revision off to the side, validates it, then atomically switches CURRENT. */
function publish(name: string, fromDir: string | null, patch: Patch, revNo: number, populate?: (staging: string) => void, sessionSwitch?: SessionSwitch | null, commit?: PromiseCommit, checkDraft?: (draft: string, revision: string) => void) {
  const dir = presetDir(name);
  const rev = `rev_${String(revNo).padStart(4, "0")}`;
  const tmp = path.join(dir, `.tmp_${rev}_${process.pid}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  const pointer = path.join(dir, "CURRENT");
  const next = path.join(dir, "revisions", rev);
  const last = name === JAXON && fs.existsSync(pointer) ? current(name) : undefined;
  const initialization = last ? jaxonInitialization(last.dir) : null;
  if (last && !initialization && jaxonInitialization(next)?.result.revision === rev)
    fs.rmSync(next, { recursive: true, force: true });
  try {
    if (fromDir) {
      fs.cpSync(fromDir, tmp, { recursive: true, verbatimSymlinks: true });
      const source = path.dirname(path.dirname(fromDir));
      if (read(path.join(source, "CURRENT")) === path.basename(fromDir)) overlaySkills(fromDir, tmp);
    }
    else fs.mkdirSync(tmp, { recursive: true });
    fs.rmSync(path.join(tmp, INITIALIZATION), { recursive: true, force: true });
    for (const name of internalRevisionFiles) fs.rmSync(path.join(tmp, name), { recursive: true, force: true });
    applyPatch(tmp, patch);
    populate?.(tmp);
    if (initialization) writeJson(path.join(tmp, INITIALIZATION), initialization, platform.privateFileMode);
    applySessionSwitch(name, tmp, sessionSwitch);
    validateRevision(name, tmp);
    checkDraft?.(tmp, rev);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  fs.mkdirSync(path.join(dir, "revisions"), { recursive: true });
  if (readJson(path.join(next, SOURCE_APPLICATION)) && fs.existsSync(pointer) && read(pointer) !== rev)
    fs.rmSync(next, { recursive: true, force: true });
  fs.renameSync(tmp, next);
  try {
    if (fs.existsSync(path.join(dir, ".skill-work"))) skillsLocation(next);
    if (commit) syncDirectory(path.dirname(next));
    writeAtomic(pointer, rev + "\n", undefined, commit);
  } catch (error) {
    const previous = path.join(dir, "CURRENT");
    if (fs.existsSync(previous) && fs.existsSync(workingSkills(next))) {
      skillsLocation(path.join(dir, "revisions", read(previous)));
      fs.rmSync(path.dirname(workingSkills(next)), { recursive: true, force: true });
    }
    fs.rmSync(next, { recursive: true, force: true });
    throw error;
  }
  if (commit) syncDirectory(dir);
  return rev;
}

function createFrom(name: string, fromDir: string | null, patch: Patch, desc: string, sessionSwitch?: SessionSwitch | null,
  duplicated_from?: { name: string; revision: string }, commit?: PromiseCommit) {
  return withPresetLock(name, () => {
    const dir = presetDir(name);
    if (fs.existsSync(path.join(dir, "CURRENT"))) fail("PRESET_EXISTS", name);
    const presetId = `pst_${randomUUID().replace(/-/g, "")}`;
    fs.mkdirSync(dir, { recursive: true });
    try {
      const staged = commit ? undefined : publish(name, fromDir, patch, 1, undefined, sessionSwitch);
      fs.writeFileSync(path.join(dir, "PRESET_ID"), presetId + "\n");
      if (duplicated_from) writeAtomic(path.join(dir, "DUPLICATED_FROM"), JSON.stringify(duplicated_from, null, 2) + "\n");
      fs.writeFileSync(descriptionFile(name), desc.trim() + "\n");
      const cred = path.join(dir, "credentials");
      platform.createPrivateDirectory(cred);
      if (!fs.existsSync(path.join(cred, "mcp-auth.json"))) fs.writeFileSync(path.join(cred, "mcp-auth.json"), "{}", { mode: platform.privateFileMode });
      const rev = staged ?? publish(name, fromDir, patch, 1, undefined, sessionSwitch, commit);
      return { name, preset_id: presetId, revision: rev, ...sessionSwitchFields(name, path.join(dir, "revisions", rev)),
        ...(duplicated_from ? { duplicated_from } : {}) };
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  });
}

export function createPreset(name: string, patch: Patch, desc: string, sessionSwitch?: SessionSwitch | null, commit?: PromiseCommit) {
  return createFrom(name, null, patch, desc, sessionSwitch, undefined, commit);
}

export interface DuplicateOverrides {
  from_revision?: string;
  description?: string;
  instructions?: string;
  tools?: string[];
  thinking?: string;
  model?: string;
  connection?: string | null;
  session_switch?: SessionSwitch | null;
  patch?: Patch;
}

export async function duplicatePreset(source: string, name: string, o: DuplicateOverrides, commit?: PromiseCommit) {
  const src = current(source, o.from_revision);
  if (source === JAXON && !o.instructions) fail("JAXON_DUPLICATE_NEEDS_INSTRUCTIONS");
  const settings = settingsOf(src.dir);
  if (o.model !== undefined) settings.defaultModel = o.model;
  if (o.thinking !== undefined) settings.defaultThinkingLevel = o.thinking;
  if (o.tools !== undefined) settings.defaultTools = o.tools;
  const patch: Patch = { "settings.json": JSON.stringify(settings, null, 2) + "\n", ...(o.patch ?? {}) };
  if (o.instructions !== undefined) patch["APPEND_SYSTEM.md"] = o.instructions + "\n";
  if (o.connection !== undefined) {
    patch["harness.json"] = JSON.stringify({ connection: o.connection }, null, 2) + "\n";
    const custom = revisionForConnection(JSON.parse(patch["settings.json"]!), o.connection);
    patch["settings.json"] = JSON.stringify(custom.settings, null, 2) + "\n";
    if (custom.modelsJson && !patch["models.json"]) patch["models.json"] = custom.modelsJson;
  }
  const result = await createFrom(name, src.dir, patch, o.description ?? description(source), o.session_switch,
    { name: source, revision: src.rev }, commit);
  let mcpAuth: string[] = [];
  try { mcpAuth = Object.keys(readJson(path.join(mcpCredentialSource(source, src.presetId), "mcp-auth.json"), {})); } catch {}
  return { ...result, not_copied: { mcp_auth: mcpAuth } };
}

export function stagePublishedSourceApplication(draft: string, sessionIds: string[]) {
  if (!sessionIds.length) return;
  fs.writeFileSync(path.join(draft, SOURCE_APPLICATION), JSON.stringify(sessionIds), { mode: platform.privateFileMode, flush: true });
  syncDirectory(draft);
}

// Called with the preset mutex held. A revision above CURRENT was not admitted.
export async function finishPublishedSourceApplications(cur: RevisionInfo, apply: (dir: string, revision: string, id: string) => Promise<void>) {
  const revisions = path.dirname(cur.dir);
  const number = (revision: string) => Number(revision.slice(4));
  for (const revision of fs.readdirSync(revisions).filter(r => /^rev_\d+$/.test(r) && number(r) <= number(cur.rev))
      .sort((a, b) => number(a) - number(b))) {
    const dir = path.join(revisions, revision);
    const record = path.join(dir, SOURCE_APPLICATION);
    if (!fs.existsSync(record)) continue;
    const ids: unknown = JSON.parse(fs.readFileSync(record, "utf8"));
    if (!Array.isArray(ids) || ids.some(id => typeof id !== "string")) return fail("INVALID_ARGUMENT");
    const cursor = path.join(dir, SOURCE_APPLICATION_CURSOR);
    let next = fs.existsSync(cursor) ? Number(read(cursor)) : 0;
    if (!Number.isSafeInteger(next) || next < 0 || next > ids.length) return fail("INVALID_ARGUMENT");
    while (next < ids.length) {
      await apply(dir, revision, ids[next]!);
      fs.writeFileSync(`${cursor}.tmp`, `${++next}\n`, { mode: platform.privateFileMode, flush: true });
      fs.renameSync(`${cursor}.tmp`, cursor);
      syncDirectory(dir);
    }
    fs.rmSync(record);
    syncDirectory(dir);
    fs.rmSync(cursor, { force: true });
  }
}

export function updatePresetRevision(name: string, patch: Patch, expectedRev?: string, desc?: string, fromRevision?: string, sessionSwitch?: SessionSwitch | null, commit?: PromiseCommit, checkDraft?: (draft: string, revision: string, base: RevisionInfo) => void, forceRevision = false, afterPublication?: (current: RevisionInfo) => Promise<void>) {
  return withPresetLock(name, async () => {
    const cur = current(name);
    if (expectedRev !== undefined && expectedRev !== cur.rev) fail("REVISION_CONFLICT", `current is ${cur.rev}`);
    const base = fromRevision ? current(name, fromRevision) : cur;
    const publishesRevision = forceRevision || Object.keys(patch).length || fromRevision !== undefined || sessionSwitch !== undefined;
    if (!publishesRevision) checkDraft?.(cur.dir, cur.rev, cur);
    const rev = publishesRevision
      ? publish(name, base.dir, patch, Number(cur.rev.slice(4)) + 1, undefined, sessionSwitch, commit,
          checkDraft && ((draft, revision) => checkDraft(draft, revision, cur))) : cur.rev;
    if (desc !== undefined) writeAtomic(descriptionFile(name), desc.trim() + "\n", undefined, publishesRevision ? undefined : commit);
    if (afterPublication) await afterPublication(current(name));
    return { name, preset_id: cur.presetId, revision: rev, description: description(name), ...sessionSwitchFields(name) };
  });
}

export function commitJaXonInitialization(base: RevisionInfo, patch: Patch,
  assertUninitialized: (cur: RevisionInfo) => void, record: Omit<JaXonInitialization, "result">,
  result: () => Omit<JaXonInitialization["result"], "revision">) {
  return withPresetLock(JAXON, () => {
    const cur = current(JAXON);
    assertUninitialized(cur);
    if (cur.rev !== base.rev || cur.presetId !== base.presetId) fail("REVISION_CONFLICT");
    const revisionNumber = Number(cur.rev.slice(4)) + 1;
    const revision = `rev_${String(revisionNumber).padStart(4, "0")}`;
    const committed = { ...result(), revision };
    publish(JAXON, cur.dir, {}, revisionNumber, staging => {
      applySnapshotPatch(staging, patch);
      writeJson(path.join(staging, INITIALIZATION), { ...record, result: committed }, platform.privateFileMode);
    });
    return committed;
  });
}

export function listMcpServers(name: string, revision: string) {
  const dir = current(name, revision).dir;
  const config = readJson(path.join(dir, "mcp.json"), {});
  return Object.entries<any>(config?.mcpServers ?? {}).map(([name, entry]) => ({
    name, enabled: entry?.enabled !== false, transport: entry?.url !== undefined ? "http" : "stdio",
    command: entry?.command, cwd: entry?.cwd, url: entry?.url,
    args: Array.isArray(entry?.args) ? entry.args : [],
  }));
}

export async function updateMcpServer(params: unknown) {
  const parsed = serverChange.safeParse(params);
  if (!parsed.success) return fail("INVALID_ARGUMENT", parsed.error.issues.map(i => i.path.join(".") + ": " + i.message).join("; "));
  const change = parsed.data;
  const cur = current(change.name);
  if (cur.rev !== change.expected_rev) return fail("REVISION_CONFLICT", "Reload the page to edit the current revision.");
  const file = path.join(cur.dir, "mcp.json");
  const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const updated = changeServer(config, change);
  return updatePresetRevision(change.name, { "mcp.json": JSON.stringify(updated, null, 2) + "\n" }, change.expected_rev);
}

const namespace = (name: string) => name.replaceAll("-", "_");
function serverConfig(dir: string) {
  const file = path.join(dir, "mcp.json");
  const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  if (!config || typeof config !== "object" || Array.isArray(config) ||
      (config.mcpServers !== undefined && (!config.mcpServers || typeof config.mcpServers !== "object" || Array.isArray(config.mcpServers))))
    fail("INVALID_MCP_CONFIG");
  return config;
}

export function resourceInventory(name: string, source?: string) {
  const target = current(name);
  const dir = skillsLocation(target.dir);
  const skills = skillEntries(workingSkills(target.dir));
  const result = { directory: dir, skills, revision: target.rev, sources: listPresets().map(p => p.name).filter(n => n !== name).sort() };
  if (!source) return result;
  if (source === name) return fail("SAME_PRESET");
  const origin = current(source);
  skillsLocation(origin.dir);
  const servers = new Set(Object.keys(serverConfig(target.dir).mcpServers ?? {}).map(namespace));
  const names = new Set(skills.map(s => s.name));
  return { ...result, source_revision: origin.rev,
    servers: listMcpServers(source, origin.rev).map(s => ({ name: s.name, detail: s.transport, exists: servers.has(namespace(s.name)) })),
    source_skills: skillEntries(workingSkills(origin.dir)).map(s => ({ name: s.name, detail: s.description, exists: names.has(s.name) })),
  };
}

export function cloneResource(name: string, source: string, kind: string, item: string, sourceRevision: string, expected: string) {
  if (typeof item !== "string" || !item || !["mcp", "skill"].includes(kind)) return fail("INVALID_ARGUMENT");
  if (name === source) return fail("SAME_PRESET");
  return withPresetLock(name, () => {
    const target = current(name);
    const origin = current(source);
    if (kind === "skill") {
      skillsLocation(target.dir);
      skillsLocation(origin.dir);
    }
    const targetCfg = kind === "mcp" ? serverConfig(target.dir) : undefined;
    const exists = kind === "mcp"
      ? Object.keys(targetCfg.mcpServers ?? {}).some(n => namespace(n) === namespace(item))
      : skillEntries(workingSkills(target.dir)).some(s => s.name === item);
    if (exists) return { status: "exists", revision: target.rev };
    if (target.rev !== expected || origin.rev !== sourceRevision) return fail("REVISION_CONFLICT", "Refresh the list and try again.");
    const patch: Patch = {};
    if (kind === "mcp") {
      const entries = serverConfig(origin.dir).mcpServers ?? {};
      if (!Object.hasOwn(entries, item)) return fail("MCP_SERVER_NOT_FOUND", item);
      targetCfg.mcpServers = { ...targetCfg.mcpServers, [item]: entries[item] };
      patch["mcp.json"] = JSON.stringify(targetCfg, null, 2) + "\n";
    }
    const revision = publish(name, target.dir, patch, Number(target.rev.slice(4)) + 1,
      kind === "skill" ? staging => copySkill(workingSkills(origin.dir), path.join(staging, "skills"), item) : undefined);
    return { status: "cloned", revision };
  });
}

export function deletePreset(name: string, expectedRev?: string, commit?: PromiseCommit) {
  if (name === JAXON) fail("CANNOT_DELETE_JAXON");
  return withPresetLock(name, () => {
    const cur = current(name);
    if (expectedRev && expectedRev !== cur.rev) fail("REVISION_CONFLICT", `current is ${cur.rev}`);
    if (commit) {
      const dir = presetDir(name);
      const live = path.join(dir, "credentials");
      const tomb = path.join(AGENTS, `.deleted-${cur.presetId}-${randomUUID()}`);
      const orphan = orphanDir(cur.presetId);
      const staged = `${orphan}.tmp-${randomUUID()}`;
      let publishedOrphan = false;
      try {
        if (presetInUse(cur.presetId) && fs.existsSync(live)) {
          platform.createPrivateDirectory(path.dirname(orphan));
          fs.cpSync(live, staged, { recursive: true, verbatimSymlinks: true });
          fs.rmSync(orphan, { recursive: true, force: true });
          fs.renameSync(staged, orphan);
          publishedOrphan = true;
        }
        commit(() => fs.renameSync(dir, tomb));
      } catch (error) {
        if (publishedOrphan) fs.rmSync(orphan, { recursive: true, force: true });
        throw error;
      } finally { fs.rmSync(staged, { recursive: true, force: true }); }
      fs.rmSync(tomb, { recursive: true, force: true });
      return { deleted: name, preset_id: cur.presetId };
    }
    const live = path.join(presetDir(name), "credentials");
    if (presetInUse(cur.presetId) && fs.existsSync(live)) {
      fs.mkdirSync(path.dirname(orphanDir(cur.presetId)), { recursive: true });
      fs.rmSync(orphanDir(cur.presetId), { recursive: true, force: true });
      fs.renameSync(live, orphanDir(cur.presetId));
    }
    fs.rmSync(presetDir(name), { recursive: true, force: true });
    return { deleted: name, preset_id: cur.presetId };
  });
}

function applySnapshotPatch(dir: string, patch: Patch) {
  for (const file of ["settings.json", "harness.json", "models.json"]) {
    if (Object.hasOwn(patch, file)) fs.rmSync(path.join(dir, file), { force: true });
  }
  applyPatch(dir, patch);
}

/** Candidate snapshots apply their own configuration and never link model credentials. */
export function snapshotRevision(name: string, targetDir: string, revision?: string, candidatePatch?: Patch) {
  return withPresetLock(name, () => {
    const cur = current(name, revision);
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.cpSync(cur.dir, targetDir, { recursive: true, verbatimSymlinks: true });
    fs.rmSync(path.join(targetDir, INITIALIZATION), { force: true });
    for (const name of internalRevisionFiles) fs.rmSync(path.join(targetDir, name), { force: true });
    if (candidatePatch) applySnapshotPatch(targetDir, candidatePatch);
    assertNoPresetConfigRefs(targetDir);
    // Only JaXon uses this key. Keep it out of Pi's runtime settings, including probe snapshots.
    const settings = settingsOf(targetDir);
    if (!isPiSessionSource(settings)) validateRevision(name, targetDir);
    if (settings != null && Object.hasOwn(settings, sessionSwitchKey)) {
      delete settings[sessionSwitchKey];
      const file = path.join(targetDir, "settings.json");
      fs.rmSync(file);
      fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
    }
    if (!revision || read(path.join(presetDir(name), "CURRENT")) === revision) overlaySkills(cur.dir, targetDir);
    const { connection } = harnessOf(targetDir);
    const auth = path.join(targetDir, "auth.json");
    fs.rmSync(auth, { force: true });
    if (!connection) fs.writeFileSync(auth, "{}", { mode: platform.privateFileMode });
    else if (!candidatePatch && !readNativeConnection(connection)) (platform.createCredentialLink ?? fs.symlinkSync)(connectionAuthFile(connection), auth);
    const mcp = path.join(targetDir, "mcp-auth.json");
    fs.rmSync(mcp, { force: true });
    (platform.createCredentialLink ?? fs.symlinkSync)(path.join(mcpCredentialSource(name, cur.presetId), "mcp-auth.json"), mcp);
    return { presetId: cur.presetId, rev: cur.rev, connection };
  });
}

export function snapshotConnection(snapshotDir: string) {
  return harnessOf(snapshotDir).connection;
}

/** Converts the previous per-preset model credentials into shared connections. */
export async function migrateLegacyCredentials() {
  if (!fs.existsSync(AGENTS)) return;
  for (const name of fs.readdirSync(AGENTS)) {
    const file = path.join(AGENTS, name, "credentials", "auth.json");
    const auth = readJson(file);
    if (!auth || !fs.existsSync(path.join(AGENTS, name, "CURRENT"))) continue;
    const cur = current(name);
    const provider = settingsOf(cur.dir).defaultProvider;
    let bound: string | null = null;
    for (const [p, credential] of Object.entries(auth)) {
      const id = `conn_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const dir = path.join(STATE, "connections", id);
      platform.createPrivateDirectory(dir);
      writeJson(path.join(dir, "auth.json"), { [p]: credential }, platform.privateFileMode);
      writeJson(path.join(dir, "meta.json"), {
        connection_id: id, label: `${name} ${p}`, provider: p, method: (credential as any)?.type === "oauth" ? "oauth" : "api_key",
        status: "active", generation: 1, created_at: Date.now(), updated_at: Date.now(),
      });
      if (p === provider) bound = id;
    }
    if (bound && !harnessOf(cur.dir).connection)
      await updatePresetRevision(name, { "harness.json": JSON.stringify({ connection: bound }, null, 2) + "\n" });
    fs.rmSync(file, { force: true });
  }
}

export async function ensureJaXonPreset() {
  if (fs.existsSync(path.join(AGENTS, JAXON, "CURRENT"))) return;
  const template = path.join(CODE_ROOT, "dist", "templates", JAXON);
  await createPreset(JAXON, {
    "settings.json": fs.readFileSync(path.join(template, "settings.json"), "utf8"),
    "APPEND_SYSTEM.md": fs.readFileSync(path.join(template, "APPEND_SYSTEM.md"), "utf8"),
  }, fs.readFileSync(path.join(template, "DESCRIPTION"), "utf8"));
}
