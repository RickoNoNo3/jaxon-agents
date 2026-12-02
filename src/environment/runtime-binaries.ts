import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import { CODE_ROOT, PREFLIGHT, RELEASE } from "../root.ts";
import { checkPinnedNode } from "../launcher.ts";
import { fail } from "../ops/errors.ts";

const requireFromRoot = createRequire(path.join(CODE_ROOT, "package.json"));
const resolved = new Map<string, string>();

export function runtimeBin(name: string, bin: string): string {
  const key = `${name}:${bin}`;
  const cached = resolved.get(key);
  if (cached) return cached;
  // Some packages do not export package.json. Use the same resolver search paths for
  // their manifests without requiring a private JS export or a .bin shim.
  let manifest: string | undefined;
  try { manifest = requireFromRoot.resolve(`${name}/package.json`); }
  catch {
    for (const search of requireFromRoot.resolve.paths(name) ?? []) {
      const candidate = path.join(search, name, "package.json");
      if (fs.existsSync(candidate)) { manifest = candidate; break; }
    }
  }
  if (!manifest) throw new Error(`Missing runtime package ${name}`);
  const root = path.dirname(fs.realpathSync(manifest));
  if ((RELEASE || PREFLIGHT) && !root.startsWith(path.join(CODE_ROOT, "node_modules") + path.sep))
    throw new Error(`Runtime package ${name} is outside the release`);
  const config = JSON.parse(fs.readFileSync(manifest, "utf8"));
  const entry = typeof config.bin === "string" ? config.bin : config.bin?.[bin];
  if (config.name !== name || typeof entry !== "string") throw new Error(`Missing runtime entry ${bin} for ${name}`);
  const absolute = fs.realpathSync(path.resolve(root, entry));
  if (!absolute.startsWith(root + path.sep)) throw new Error(`Invalid runtime entry ${bin}`);
  resolved.set(key, absolute);
  return absolute;
}

let checkedStat = RELEASE?.node.stat;
let onDrift: (() => void) | undefined;
export function setNodeDriftHandler(handler: () => void) { onDrift = handler; }
const nodeChanged = (message: string): never => {
  onDrift?.();
  return fail("NODE_RUNTIME_CHANGED", message, { retryable: true });
};
export function runtimeNode() {
  if (!RELEASE) return process.execPath;
  if (process.execPath !== RELEASE.node.exec_path || process.versions.modules !== RELEASE.node.abi)
    return nodeChanged("daemon is not running on its pinned Node");
  try { checkedStat = checkPinnedNode(RELEASE.node, checkedStat); }
  catch { return nodeChanged("the pinned Node is unavailable; automatic ABI replacement is not enabled"); }
  return RELEASE.node.exec_path;
}

export function piExec() {
  const bundled = runtimeBin("@earendil-works/pi-coding-agent", "pi");
  // The bundle keeps its own AgentSession class, inaccessible to an out-of-process extension.
  // The equivalent modular entry shares the public subscribe() API with our harness extension,
  // which lets us report native auto_retry_start/end decisions without duplicating retry policy.
  const modular = path.resolve(path.dirname(bundled), "../cli.js");
  if (!fs.existsSync(modular)) throw new Error("Missing modular Pi CLI entry");
  return [runtimeNode(), modular];
}
