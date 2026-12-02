import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { readJson, runChild, type ReleaseMarker } from "../launcher.ts";
import { platform } from "../platform/index.ts";
import { validScriptId } from "../upgrade/graph.ts";
import { file, readOptional, releasePath, writeAtomic } from "./store.ts";

export type MigrationFailure = "MIGRATION_SCRIPT_MISSING" | "MIGRATION_SCRIPT_FAILED";
export class MigrationError extends Error {
  readonly code: MigrationFailure;
  constructor(code: MigrationFailure, detail: string, cause?: unknown) {
    super(`${code}: ${detail}`, { cause });
    this.code = code;
  }
}

export async function runMigration(root: string, from: ReleaseMarker, to: ReleaseMarker, id: string) {
  try { await migrate(root, from, to, id); }
  catch (error) {
    if (error instanceof MigrationError) throw error;
    throw new MigrationError("MIGRATION_SCRIPT_FAILED", id, error);
  }
}

async function migrate(root: string, from: ReleaseMarker, to: ReleaseMarker, id: string) {
  if (!validScriptId(id)) throw new MigrationError("MIGRATION_SCRIPT_FAILED", "invalid script ID");
  const rel = `dist/migrations/${id}.mjs`;
  const release = releasePath(root, to.id);
  const script = path.join(release, rel);
  const stat = fs.lstatSync(script, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new MigrationError("MIGRATION_SCRIPT_MISSING", id);
  const manifest = readJson(path.join(release, "dist/PACKAGE_MANIFEST.json"));
  if (fs.realpathSync(script) !== script || manifest[rel] !== createHash("sha256").update(fs.readFileSync(script)).digest("hex"))
    throw new MigrationError("MIGRATION_SCRIPT_FAILED", "script differs from verified package");

  // A migration may read settled data and prepare target-specific files.
  // Older releases never consume these files; no migration writes live state.
  const parent = file(root, `migrations/${to.id}`);
  platform.createPrivateDirectory(parent);
  platform.assertPrivateDirectory(parent);
  const result = path.join(parent, "result.json");
  const previous = readOptional<{ directory?: string }>(result)?.directory;
  const staging = fs.mkdtempSync(path.join(parent, "output-"));
  try {
    const state = path.join(root, "state");
    const log = fs.openSync(path.join(staging, "migration.log"), "wx", platform.privateFileMode);
    const output = path.join(staging, "data");
    try {
      platform.createPrivateDirectory(output);
      await runChild(to.node.exec_path, [
        "--permission",
        "--allow-fs-read=" + script,
        "--allow-fs-read=" + state,
        "--allow-fs-read=" + output,
        "--allow-fs-write=" + output,
        script, state, output, from.version, to.version,
      ], staging, { ...platform.runtimeEnv?.() }, log, 60_000);
    } finally { fs.closeSync(log); }
    writeAtomic(result, {
      from: from.id, to: to.id, script: id, directory: path.basename(staging) + "/data",
    });
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  if (typeof previous === "string" && /^output-[a-z0-9]{6}\/data$/i.test(previous)) {
    try { fs.rmSync(path.join(parent, path.dirname(previous)), { recursive: true, force: true }); }
    catch (error) { console.error("Cleaning obsolete migration output", error); }
  }
}
