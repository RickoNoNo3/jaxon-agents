import { readSnapshotConfig, runtimeAgentPath, writeSnapshotConfig } from "./snapshot-config.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import * as store from "../agents/directory-store.ts";
import { requirePiSessionSource, sessionSourceKind, type SessionSourceKind } from "./source-kind.ts";
import { platform } from "../platform/index.ts";

/**
 * The source layer of one session (PLAN §16.14.1): what the session must run on.
 * The record in `meta.json` is authoritative; the files under `preset-snapshot/`
 * are derived from it and are rewritten whenever the record changes.
 */
export interface SessionSource {
  backend_kind?: SessionSourceKind;
  provider: string;
  model: string;
  /** Empty means "whatever Pi defaults to"; the preset did not pin a level. */
  thinking: string;
  connection: string | null;
  preset_revision: string;
}

export type SwitchState = "pending" | "applying" | "switched" | "recorded" | "rejected" | "unchanged";
export type SwitchPath = "in_place" | "relaunch" | "recorded";

/** What a session's record carries besides the source fields. */
export interface SourceRecord extends SessionSource {
  confirmed: boolean;
  switch?: {
    state: SwitchState;
    target: SessionSource;
    from?: SessionSource;
    path?: SwitchPath;
    reason?: string;
    error_code?: string;
    since: number;
  };
}

export const SOURCE_FILES = ["settings.json", "harness.json", "models.json", "auth.json"] as const;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const readText = (file: string) => {
  try { return fs.readFileSync(file, "utf8"); } catch { return null; }
};
const writeAtomic = (file: string, data: string, mode?: number) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, data, { mode });
  fs.renameSync(`${file}.tmp`, file);
};

/** Reads the source fields the snapshot currently declares (used for verification). */
export function readSourceLayer(dir: string, presetRevision: string): SessionSource {
  const settings = store.settingsOf(dir) ?? {};
  const kind = sessionSourceKind(settings);
  if (!kind) requirePiSessionSource(settings);
  const { connection } = store.harnessOf(dir);
  return {
    ...(kind && kind !== "pi" ? { backend_kind: kind } : {}),
    provider: text(settings.defaultProvider),
    model: text(settings.defaultModel),
    thinking: text(settings.defaultThinkingLevel),
    connection,
    preset_revision: presetRevision,
  };
}

/** The source a preset revision declares. */
export function sourceOfRevision(name: string, revision?: string): SessionSource {
  const cur = store.current(name, revision);
  return readSourceLayer(cur.dir, cur.rev);
}

export function sourceOfCurrent(name: string): SessionSource {
  return sourceOfRevision(name);
}

export function sameSourceFields(a: Partial<SessionSource> | null | undefined, b: Partial<SessionSource> | null | undefined) {
  if (!a || !b) return false;
  return sessionSourceKind(a) === sessionSourceKind(b) && a.provider === b.provider && a.model === b.model && a.thinking === b.thinking && (a.connection ?? null) === (b.connection ?? null);
}

export function sourceFields(source: SessionSource) {
  const { provider, model, thinking, connection } = source;
  return { ...(source.backend_kind ? { backend_kind: source.backend_kind } : {}), provider, model, thinking, connection };
}

/** The record of a session; sessions created before §16.14 fall back to their creation revision. */
export function sourceOfMeta(meta: any): SessionSource | null {
  if (meta?.source && typeof meta.source === "object") return meta.source as SessionSource;
  if (typeof meta?.agent === "string" && typeof meta?.preset_revision === "string") {
    try { return sourceOfRevision(meta.agent, meta.preset_revision); } catch { return null; }
  }
  return null;
}

/** The models.json a revision ships (local endpoints and fixed proxies declare their own). */
function revisionModels(name: string, revision: string): string | null {
  try { return readText(path.join(store.current(name, revision).dir, "models.json")); } catch { return null; }
}

/**
 * A revision's own models.json declares the whole source layer, often several models of one
 * provider. A connection-derived file names a single model, so it must never replace a
 * declaration that already covers the target provider (MS2: in-place switches to a second
 * model of the same provider).
 */
function declaresProvider(text: string | null | undefined, provider: string): boolean {
  if (!text) return false;
  try {
    const providers = JSON.parse(text)?.providers;
    return Boolean(providers && typeof providers === "object" && Object.hasOwn(providers, provider));
  } catch { return false; }
}

/**
 * Rewrites the source layer of a snapshot directory from the record. Instruction-layer
 * files (system prompt, tools, skills, extension files) are left byte-identical.
 * Returns true when at least one file changed.
 */
export function writeSourceLayer(dir: string, source: SessionSource, modelsFallback?: string | null): boolean {
  const kind = sessionSourceKind(source);
  if (!kind) requirePiSessionSource(source);
  const native = kind !== "pi";
  if (!source.provider || (!native && !source.model)) throw new Error("SOURCE_INCOMPLETE: provider and model are required");
  if (!fs.existsSync(dir)) throw new Error("SOURCE_SNAPSHOT_MISSING: " + dir);
  let changed = false;

  const settings = store.settingsOf(dir) ?? {};
  const merged: Record<string, unknown> = { ...settings, defaultProvider: source.provider, defaultModel: source.model };
  if (native) merged.backend_kind = kind;
  if (source.thinking) merged.defaultThinkingLevel = source.thinking;
  else delete merged.defaultThinkingLevel;
  const custom = store.revisionForConnection(merged, source.connection);
  if (custom.settings.defaultProvider !== source.provider)
    throw new Error(`SOURCE_PROVIDER_MISMATCH: ${source.connection ?? "no connection"} is ${custom.settings.defaultProvider}, session needs ${source.provider}`);
  const settingsText = JSON.stringify(custom.settings, null, 2) + "\n";
  if (readSnapshotConfig(dir, "settings.json")?.toString("utf8") !== settingsText) {
    writeSnapshotConfig(dir, "settings.json", settingsText);
    changed = true;
  }

  const modelsFile = path.join(dir, "models.json");
  const modelsText = native ? null : declaresProvider(modelsFallback, source.provider) ? modelsFallback! : custom.modelsJson ?? null;
  if (modelsText !== null) {
    if (readText(modelsFile) !== modelsText) {
      writeAtomic(modelsFile, modelsText);
      changed = true;
    }
  } else if (fs.existsSync(modelsFile)) {
    fs.rmSync(modelsFile);
    changed = true;
  }

  const harnessText = JSON.stringify({ connection: source.connection }, null, 2) + "\n";
  if (readSnapshotConfig(dir, "harness.json")?.toString("utf8") !== harnessText) {
    writeSnapshotConfig(dir, "harness.json", harnessText);
    changed = true;
  }

  const authFile = path.join(dir, "auth.json");
  if (native) {
    if (readText(authFile) !== null || (() => { try { return fs.lstatSync(authFile).isSymbolicLink(); } catch { return false; } })()) {
      fs.rmSync(authFile, { force: true });
      changed = true;
    }
  } else if (source.connection) {
    const credential = store.connectionAuthFile(source.connection);
    // Every observable symlink points at a file that exists for this connection (0.3 I11).
    if (!fs.existsSync(credential)) throw new Error(`SOURCE_CREDENTIAL_MISSING: ${source.connection}`);
    const current = (() => {
      try { return fs.lstatSync(authFile).isSymbolicLink() ? fs.readlinkSync(authFile) : null; } catch { return null; }
    })();
    if (current !== credential) {
      // A fresh temporary link renamed over the old one keeps every observable symlink intact.
      const temp = `${authFile}.tmp`;
      fs.rmSync(temp, { force: true });
      fs.symlinkSync(credential, temp);
      fs.renameSync(temp, authFile);
      changed = true;
    }
  } else if (!fs.existsSync(authFile) || fs.lstatSync(authFile).isSymbolicLink()) {
    fs.rmSync(authFile, { force: true });
    fs.writeFileSync(authFile, "{}", { mode: platform.privateFileMode });
    changed = true;
  }
  return changed;
}

/** Rewrites `<session>/preset-snapshot` from the record; returns true when files changed. */
export function syncSnapshotSource(sessionDir: string, agent: string, source: SessionSource): boolean {
  const models = revisionModels(agent, source.preset_revision);
  const snapshot = path.join(sessionDir, "preset-snapshot");
  const changed = writeSourceLayer(snapshot, source, models);
  const runtime = runtimeAgentPath(sessionDir);
  if (fs.existsSync(runtime)) {
    const models = readText(path.join(snapshot, "models.json"));
    const file = path.join(runtime, "models.json");
    if (models !== null) {
      if (readText(file) !== models) writeAtomic(file, models, platform.privateFileMode);
    } else fs.rmSync(file, { force: true });
  }
  return changed;
}

/** The `source` object exposed by session_list / session_read (§16.14.7). */
export function sourceView(record: SourceRecord | undefined, current: SessionSource | null) {
  if (!record) return undefined;
  const { switch: pending, confirmed, ...source } = record;
  return {
    ...sourceFields(source),
    preset_revision: source.preset_revision,
    current_revision: current?.preset_revision ?? null,
    source_differs: current ? !sameSourceFields(source, current) : false,
    confirmed: confirmed !== false,
    ...(pending ? { switch: { state: pending.state, target: pending.target,
      ...(pending.reason ? { reason: pending.reason } : {}), ...(pending.error_code ? { error_code: pending.error_code } : {}),
      since: pending.since } } : {}),
  };
}
