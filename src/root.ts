import * as fs from "node:fs";
import { platform } from "./platform/index.ts";
import * as path from "node:path";
import { codeContext, diskSchema } from "./launcher.ts";
import { fail } from "./ops/errors.ts";

const context = codeContext(import.meta.url);
export const CODE_ROOT = context.codeRoot;
export const DATA_ROOT = context.dataRoot;
export const RELEASE = context.marker;
export const PACKAGE = context.pkg;
export const PREFLIGHT = context.mode === "installed" && process.env.JAXON_PREFLIGHT === "1" &&
  process.argv.length === 3 && process.argv[2] === "--self-test" &&
  process.argv[1] === path.join(CODE_ROOT, "dist/index.js") && path.basename(CODE_ROOT) === "pkg" &&
  path.basename(path.dirname(CODE_ROOT)).startsWith("install-") && path.basename(path.resolve(CODE_ROOT, "../..")) === "staging";
if (context.mode === "installed" && !PREFLIGHT)
  fail("INSTALLED_PACKAGE_NOT_RUNNABLE", "invoke the jaxon-agents launcher instead");
if (RELEASE && process.env.JAXON_RELEASE_ROOT !== undefined && process.env.JAXON_RELEASE_ROOT !== DATA_ROOT)
  fail("DATA_ROOT_INVALID", "launcher and release disagree on the data root");

export const APP_VERSION: string = builtVersion() ?? PACKAGE.version;
export function builtVersion(): string | undefined {
  try {
    const version = JSON.parse(fs.readFileSync(path.join(CODE_ROOT, "dist/RELEASE_META.json"), "utf8")).version;
    if (typeof version === "string") return version;
  } catch (error) { if (RELEASE) throw error; }
  return undefined;
}

export const STATE = path.join(DATA_ROOT, "state");
export const STATE_SCHEMA = 1;

// Call before starting any daemon operation or opening its log on behalf of a new daemon.
export function checkStateSchema() {
  const schema = diskSchema(DATA_ROOT);
  const codeSchema = RELEASE?.runtime.state_schema ?? STATE_SCHEMA;
  if (schema !== codeSchema || codeSchema !== STATE_SCHEMA)
    fail("STATE_SCHEMA_UNSUPPORTED", `data schema ${String(schema)}; code schema ${codeSchema}`, { data_schema: schema ?? null, code_schema: codeSchema });
}

export function ensureStateSchema() {
  const file = path.join(STATE, "schema.json");
  if (!fs.existsSync(file)) {
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ state_schema: STATE_SCHEMA }) + "\n", { mode: platform.privateFileMode });
    fs.renameSync(temporary, file);
  }
}
