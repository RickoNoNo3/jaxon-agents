import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { STATE, writeJson } from "../agents/directory-store.ts";
import { platform } from "../platform/index.ts";
import { nativeConfigFingerprint } from "../native-cli/environment.ts";
import { NATIVE_CLI_KINDS, type NativeCliKind } from "../native-cli/contract.ts";
import { nativeModelCatalog } from "../native-cli/model-catalog.ts";
import { fail } from "../ops/errors.ts";

export type NativeCheckState = "never_checked" | "checking" | "ready" | "sign_in_required" | "auth_unknown"
  | "route_unverified" | "not_found" | "unsupported" | "unavailable";
export interface NativeCheck {
  check_state: NativeCheckState;
  resolved_executable_path?: string;
  cli_version?: string;
  checked_at?: number;
  reason_code?: string;
}
export interface NativeConnection {
  kind: NativeCliKind;
  connection_id: string;
  label: string;
  executable_path?: string | null;
  model_id?: string | null;
  enabled: boolean;
  generation: number;
  created_at: number;
  updated_at: number;
}
interface NativeRecord extends NativeConnection { accepted_terms_revision?: string; enabled_revision?: number; config_fingerprint?: string }
export interface PublicNativeConnection extends NativeConnection {
  harness: NativeCliKind;
  native_cli: NativeCheck & { ready_to_enable: boolean };
  terms_confirmed: boolean;
  terms_revision: string;
  used_by?: string[];
}
export interface NativeDraft { kind: NativeCliKind; executable_path?: string | null }
export interface NativeCreate extends NativeDraft { label?: string; model_id?: string | null }
export type NativePatch = Partial<Pick<NativeConnection, "label" | "executable_path" | "model_id" | "enabled">>;
const directory = () => path.join(STATE, "connections");
const file = (id: string) => path.join(directory(), id, "meta.json");
const terms = (kind: NativeCliKind) => `${kind}_2026_12_v1`;
export function isNativeKind(value: unknown): value is NativeCliKind {
  return NATIVE_CLI_KINDS.some(kind => kind === value);
}
export function readNativeConnection(id: string): NativeRecord | null {
  if (!/^conn_[A-Za-z0-9_-]+$/.test(id)) return null;
  let record: NativeRecord | null;
  try { record = JSON.parse(fs.readFileSync(file(id), "utf8")); } catch { return null; }
  return record && isNativeKind(record.kind) ? record : null;
}
const confirmed = (record: NativeRecord) => record.accepted_terms_revision === terms(record.kind);
const ready = (check?: NativeCheck) => check?.check_state === "ready";
const has = (data: object, key: string) => Object.hasOwn(data, key);
function validate(data: object, keys: string[]) {
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some(key => !keys.includes(key)))
    fail("INVALID_ARGUMENT");
}
function executable(value: unknown) {
  if (value === undefined || value === null || value === "") return value === undefined ? undefined : null;
  if (typeof value !== "string" || !path.isAbsolute(value) || value.includes("\0")) return fail("INVALID_ARGUMENT", "", { field: "executable_path" });
  return value;
}
const displayNames: Record<NativeCliKind, string> = { claude_code: "Claude Code", antigravity: "Antigravity" };
function label(value: unknown, kind: NativeCliKind) {
  if (value !== undefined && typeof value !== "string") return fail("INVALID_LABEL");
  return value?.trim() || displayNames[kind];
}
function modelSelection(value: unknown, kind: NativeCliKind) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !nativeModelCatalog.selectable(kind, value))
    return fail("INVALID_ARGUMENT", "Model is not selectable by this harness path", { field: "model_id" });
  return value;
}

export class NativeConnections {
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly checks = new Map<string, { generation: number; attempt: number; result: NativeCheck }>();
  private attempt = 0;

  private readonly probe: (draft: NativeDraft) => Promise<NativeCheck>;
  private readonly location: (id: string) => string;
  constructor(probe: (draft: NativeDraft) => Promise<NativeCheck>, location: (id: string) => string) {
    this.probe = probe;
    this.location = location;
  }

  private require(id: string) {
    return readNativeConnection(id) ?? fail("CONNECTION_NOT_FOUND", "", { connection_id: id });
  }

  private error(id: string, code: string, reason: string): never {
    return fail(code, "", { connection_id: id, console_url: this.location(id), reason_code: reason, outcome: "not_executed" });
  }

  project(record: NativeRecord): PublicNativeConnection {
    const { accepted_terms_revision: _, enabled_revision: _revision, config_fingerprint: _fingerprint, ...publicRecord } = record;
    const observed = this.checks.get(record.connection_id);
    const result: NativeCheck = observed?.generation === record.generation && record.config_fingerprint === nativeConfigFingerprint(record.kind, record.executable_path) ? observed.result : { check_state: "never_checked" };
    return { ...publicRecord, harness: record.kind, native_cli: { ...result, ready_to_enable: !record.enabled && ready(result) },
      terms_revision: terms(record.kind), terms_confirmed: confirmed(record) };
  }

  async detect(input: NativeDraft): Promise<NativeCheck> {
    validate(input, ["kind", "executable_path"]);
    if (!isNativeKind(input.kind)) fail("INVALID_ARGUMENT", "", { field: "kind" });
    return this.inspect({ kind: input.kind, executable_path: executable(input.executable_path) });
  }

  private async inspect(input: NativeDraft): Promise<NativeCheck> {
    let result: NativeCheck;
    try { result = await this.probe(input); }
    catch { result = { check_state: "unavailable", reason_code: "BACKEND_UNAVAILABLE" }; }
    return { ...result, checked_at: Date.now() };
  }

  async create(input: NativeCreate) {
    validate(input, ["kind", "label", "executable_path", "model_id"]);
    if (!isNativeKind(input.kind)) fail("INVALID_ARGUMENT", "", { field: "kind" });
    const now = Date.now();
    const record: NativeRecord = {
      connection_id: `conn_${randomUUID().replace(/-/g, "").slice(0, 16)}`, kind: input.kind,
      label: label(input.label, input.kind), executable_path: executable(input.executable_path),
      model_id: modelSelection(input.model_id, input.kind), enabled: false,
      generation: 1, created_at: now, updated_at: now,
    };
    record.config_fingerprint = nativeConfigFingerprint(record.kind, record.executable_path);
    record.enabled_revision = 0;
    platform.createPrivateDirectory(path.dirname(file(record.connection_id)));
    writeJson(file(record.connection_id), record, platform.privateFileMode);
    return this.check(record.connection_id);
  }

  private serialized<T>(id: string, action: () => Promise<T>): Promise<T> {
    const task = (this.pending.get(id) ?? Promise.resolve()).catch(() => {}).then(action);
    this.pending.set(id, task);
    return task.finally(() => { if (this.pending.get(id) === task) this.pending.delete(id); });
  }

  private async runCheck(record: NativeRecord) {
    const id = record.connection_id;
    const attempt = ++this.attempt;
    const fingerprint = nativeConfigFingerprint(record.kind, record.executable_path);
    if (fingerprint !== record.config_fingerprint) {
      record = { ...record, generation: record.generation + 1, config_fingerprint: fingerprint };
      writeJson(file(id), record, platform.privateFileMode);
    }
    const generation = record.generation;
    this.checks.set(id, { attempt, generation, result: { check_state: "checking" } });
    const result = await this.inspect({ kind: record.kind, executable_path: record.executable_path });
    const latest = this.require(id);
    if (latest.generation === generation && this.checks.get(id)?.attempt === attempt) {
      if (latest.enabled_revision === record.enabled_revision && fingerprint === nativeConfigFingerprint(latest.kind, latest.executable_path))
        this.checks.set(id, { attempt, generation, result });
      else this.checks.delete(id);
    }
    return this.project(latest);
  }

  check(id: string) { return this.serialized(id, () => this.runCheck(this.require(id))); }

  update(id: string, patch: NativePatch) {
    validate(patch, ["label", "executable_path", "model_id", "enabled"]);
    const record = this.require(id);
    const next = { ...record, updated_at: Date.now() };
    if (has(patch, "label")) next.label = label(patch.label, record.kind);
    if (has(patch, "executable_path")) next.executable_path = executable(patch.executable_path);
    if (has(patch, "model_id")) next.model_id = modelSelection(patch.model_id, record.kind);
    const pathChanged = (next.executable_path ?? null) !== (record.executable_path ?? null);
    next.config_fingerprint = nativeConfigFingerprint(next.kind, next.executable_path);
    const changed = pathChanged || (next.model_id ?? null) !== (record.model_id ?? null) ||
      next.config_fingerprint !== record.config_fingerprint;
    if (changed) next.generation++;
    if (has(patch, "enabled")) {
      if (typeof patch.enabled !== "boolean") return fail("INVALID_ARGUMENT", "", { field: "enabled" });
      if (patch.enabled && !record.enabled) {
        if (!confirmed(record)) this.error(id, "TERMS_CONFIRMATION_REQUIRED", "terms_confirmation_required");
        if (changed || !ready(this.project(record).native_cli)) this.error(id, "BACKEND_UNAVAILABLE", "connection_not_ready");
      }
      next.enabled = patch.enabled;
    }
    if (next.enabled !== record.enabled) next.enabled_revision = (record.enabled_revision ?? 0) + 1;
    writeJson(file(id), next, platform.privateFileMode);
    if (changed || (record.enabled !== next.enabled && this.checks.get(id)?.result.check_state === "checking")) this.checks.delete(id);
    return this.project(next);
  }

  confirm(id: string, revision: string) {
    const record = this.require(id);
    if (revision !== terms(record.kind)) this.error(id, "TERMS_CONFIRMATION_REQUIRED", "terms_revision_changed");
    const next = { ...record, accepted_terms_revision: revision, updated_at: Date.now() };
    writeJson(file(id), next, platform.privateFileMode);
    return this.project(next);
  }

  forget(id: string) { this.checks.delete(id); }

  assertEnabled(id: string, kind: NativeCliKind) {
    const record = this.require(id);
    if (record.kind !== kind) this.error(id, "BACKEND_UNAVAILABLE", "connection_source_mismatch");
    if (!record.enabled) this.error(id, "BACKEND_UNAVAILABLE", "connection_disabled");
    if (!confirmed(record)) this.error(id, "TERMS_CONFIRMATION_REQUIRED", "terms_confirmation_required");
    return record;
  }

  dispatch<T>(id: string, kind: NativeCliKind, action: (view: PublicNativeConnection, guard: () => boolean,
    revoke: (state: "sign_in_required" | "route_unverified", reason: string) => void) => Promise<T>): Promise<T> {
    this.assertEnabled(id, kind);
    return this.serialized(id, async () => {
      const initial = this.assertEnabled(id, kind);
      const cached = this.project(initial);
      const view = ready(cached.native_cli) ? cached : await this.runCheck(initial);
      const record = this.assertEnabled(id, kind);
      if (record.enabled_revision !== initial.enabled_revision || record.generation !== view.generation)
        this.error(id, "BACKEND_UNAVAILABLE", "connection_admission_changed");
      const observed = this.checks.get(id);
      if (!ready(view.native_cli)) {
        const state = view.native_cli.check_state;
        const code = state === "sign_in_required" ? "NEEDS_HUMAN_AUTH" : state === "auth_unknown" ? "AUTH_STATE_UNKNOWN"
          : state === "route_unverified" ? "BACKEND_ROUTE_UNVERIFIED" : "BACKEND_UNAVAILABLE";
        this.error(id, code, view.native_cli.reason_code ?? "connection_not_ready");
      }
      const check = observed && { ...observed, attempt: ++this.attempt };
      if (check) this.checks.set(id, check);
      const stillCurrent = () => {
        const current = readNativeConnection(id);
        return !!current && current.enabled && confirmed(current) && current.generation === record.generation &&
          current.enabled_revision === record.enabled_revision && current.config_fingerprint === record.config_fingerprint &&
          nativeConfigFingerprint(current.kind, current.executable_path) === record.config_fingerprint && this.checks.get(id) === check;
      };
      return action(view, stillCurrent, (state, reason) => {
        if (check && stillCurrent()) this.checks.set(id, { ...check, result: { ...check.result, check_state: state, reason_code: reason, checked_at: Date.now() } });
      });
    });
  }
}
