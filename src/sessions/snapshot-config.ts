import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { platform } from "../platform/index.ts";
import { readSnapshotObject, storeSnapshotObject, syncDirectory, type ObjectRef } from "./objects.ts";

export const snapshotConfigNames = ["settings.json", "harness.json"] as const;
type ConfigName = typeof snapshotConfigNames[number];
const refKey = "$jaxon_snapshot_object";
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const label = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.:@+/-]{0,159}$/.test(value) &&
  !value.includes("://") && !/(?:^|\/)(?:\.\.?)(?:\/|$)|\b(?:sk-|conn_|ses_|stn_|pst_)/i.test(value);
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value);

function shareable(name: ConfigName, value: unknown): boolean {
  if (!record(value)) return false;
  if (name === "harness.json") return Object.keys(value).length === 1 && value.connection === null;
  return Object.entries(value).every(([key, field]) => {
    switch (key) {
      case "defaultProvider": case "defaultModel": case "defaultThinkingLevel": case "backend_kind": return label(field);
      case "lastChangelogVersion": return typeof field === "string" && /^\d+\.\d+\.\d+$/.test(field);
      case "defaultTools": return Array.isArray(field) && field.every(label);
      case "quietStartup": return typeof field === "boolean";
      case "compaction": return record(field) && Object.entries(field).every(([option, setting]) => {
        if (option === "enabled") return typeof setting === "boolean";
        if (option === "reserveTokens" || option === "keepRecentTokens") return number(setting);
        return option === "modelOverrides" && record(setting) && Object.entries(setting).every(([model, override]) =>
          label(model) && record(override) && Object.entries(override).every(([k, v]) =>
            (k === "reserveTokens" || k === "keepRecentTokens") && number(v)));
      });
      default: return false;
    }
  });
}

export function snapshotConfigRef(name: ConfigName, value: unknown): ObjectRef | undefined {
  if (!record(value) || !Object.hasOwn(value, refKey)) return;
  const ref = value[refKey] as ObjectRef | undefined;
  if (Object.keys(value).length !== 1 || !ref || ref.kind !== "preset_config" ||
      ref.logical_name !== `preset-snapshot/${name}` || !Number.isSafeInteger(ref.bytes) || ref.bytes < 0)
    throw new Error("Invalid snapshot config reference");
  return ref;
}

export function readSnapshotConfig(dir: string, name: ConfigName): Buffer | null {
  let bytes: Buffer;
  try { bytes = fs.readFileSync(path.join(dir, name)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  if (path.basename(dir) !== "preset-snapshot") return bytes;
  const ref = snapshotConfigRef(name, JSON.parse(bytes.toString("utf8")));
  return ref ? readSnapshotObject(ref) : bytes;
}

export function assertNoPresetConfigRefs(dir: string) {
  for (const name of snapshotConfigNames) {
    const file = path.join(dir, name);
    if (fs.existsSync(file) && snapshotConfigRef(name, JSON.parse(fs.readFileSync(file, "utf8"))))
      throw new Error("Reserved snapshot config reference");
  }
}

export function writeSnapshotConfig(dir: string, name: ConfigName, source: Buffer | string) {
  const bytes = Buffer.isBuffer(source) ? source : Buffer.from(source);
  const value = JSON.parse(bytes.toString("utf8"));
  let stored = bytes;
  if (path.basename(dir) === "preset-snapshot" && shareable(name, value)) {
    const ref = storeSnapshotObject(`preset-snapshot/${name}`, "preset_config", bytes);
    stored = Buffer.from(JSON.stringify({ [refKey]: ref }) + "\n");
  }
  const file = path.join(dir, name);
  if (fs.existsSync(file) && fs.readFileSync(file).equals(stored)) return;
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, stored, { flag: "wx", mode: platform.privateFileMode, flush: true });
    fs.renameSync(temp, file);
    syncDirectory(dir);
  } finally { fs.rmSync(temp, { force: true }); }
}

export function sealSnapshotConfigs(dir: string) {
  for (const name of snapshotConfigNames) {
    const bytes = readSnapshotConfig(dir, name);
    if (bytes) writeSnapshotConfig(dir, name, bytes);
  }
}

export const runtimeAgentPath = (session: string) => path.join(session, "home", "pi-agent");

export function projectRuntimeAgent(session: string) {
  const source = path.join(session, "preset-snapshot");
  const target = runtimeAgentPath(session);
  fs.rmSync(target, { force: true, recursive: true });
  fs.mkdirSync(target, { recursive: true, mode: platform.privateDirectoryMode });
  try {
    for (const leaf of fs.readdirSync(source)) {
      const name = snapshotConfigNames.find(n => n === leaf);
      if (name) {
        const bytes = readSnapshotConfig(source, name);
        if (bytes) fs.writeFileSync(path.join(target, name), bytes, { mode: platform.privateFileMode, flag: "wx" });
      } else fs.cpSync(path.join(source, leaf), path.join(target, leaf), { recursive: true, verbatimSymlinks: true });
    }
  } catch (error) {
    fs.rmSync(target, { force: true, recursive: true });
    throw error;
  }
  return target;
}
