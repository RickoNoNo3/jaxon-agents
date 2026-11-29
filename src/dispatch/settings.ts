import * as fs from "node:fs";
import * as path from "node:path";
import { DATA_ROOT, STATE } from "../root.ts";
import { fail } from "../ops/errors.ts";
import { platform } from "../platform/index.ts";
import { atomic, json } from "../stations/station-store.ts";

export type DispatchGate = "enforce" | "advisory" | "off";
const DEFAULT_GATE: DispatchGate = "enforce";
export const configFile = path.join(DATA_ROOT, "config.json");
export const dispatchDirectory = path.join(STATE, "dispatch");
const policyLog = path.join(dispatchDirectory, "policy.jsonl");

export function readConfig() {
  try {
    const value = JSON.parse(fs.readFileSync(configFile, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object");
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

function mode(value: unknown): DispatchGate {
  if (value === undefined) return DEFAULT_GATE;
  return value === "advisory" || value === "off" ? value : "enforce";
}

function lastObservedGate(): DispatchGate {
  try {
    const rows = fs.readFileSync(policyLog, "utf8").trimEnd().split("\n");
    const last = rows.at(-1);
    if (last) return mode(JSON.parse(last).gate);
  } catch { /* No usable prior policy record. */ }
  return DEFAULT_GATE;
}

// Initial reads are observations, not policy changes. Resume from the last recorded
// mode so dispatchGate() does not invent a local_config entry on first use.
let observed: DispatchGate | undefined = lastObservedGate();
function record(previous: DispatchGate | undefined, gate: DispatchGate, origin: "local_config" | "console") {
  platform.createPrivateDirectory(dispatchDirectory);
  fs.appendFileSync(policyLog, JSON.stringify({ at: Date.now(), previous: previous ?? null, gate, origin }) + "\n",
    { mode: platform.privateFileMode });
  observed = gate;
}

/** Read on use so edits to the local file do not require a daemon restart. */
export function dispatchGate(): DispatchGate {
  let next: DispatchGate = "enforce";
  try { next = mode(readConfig().dispatch?.gate); }
  catch { /* Invalid or temporarily unavailable configuration must not disable the gate. */ }
  if (next !== observed) record(observed, next, "local_config");
  return next;
}

/** Human console only; deliberately not an operation exposed by any tool registry. */
export function setDispatchGate(next: DispatchGate): DispatchGate {
  if (next !== "enforce" && next !== "advisory" && next !== "off") fail("INVALID_ARGUMENT", "Unknown dispatch gate mode");
  const config = readConfig();
  const previous = mode(config.dispatch?.gate);
  if (next !== previous) {
    atomic(configFile, json({ ...config, dispatch: { ...config.dispatch, gate: next } }));
    record(previous, next, "console");
  }
  return next;
}
