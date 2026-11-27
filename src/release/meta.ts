import { createRequire } from "node:module";
import { metadataTier } from "../upgrade/graph.ts";
import { compareVersions, nodeStat, probeNode, sameStat, type ReleaseMarker, type RuntimeMeta } from "../launcher.ts";

interface Version { id?: string; version: string; runtime: RuntimeMeta }
export const versionOrder = compareVersions;

function resumes(version: string, range: string) {
  if (version === range) return true;
  try {
    // T3 is always refused; this locked, pure-JS helper only enriches the diagnostic.
    const semver = createRequire(import.meta.url)("semver") as { satisfies: (version: string, range: string) => boolean };
    return semver.satisfies(version, range);
  } catch { return false; }
}

export function releaseTier(from: Version, to: Version) {
  const tier = metadataTier(from.runtime, to.runtime, from.version, to.version);
  if (tier === null) return { tier: null, reason: "STATE_SCHEMA_UNSUPPORTED" } as const;
  const differences = (["pi", "pty", "protocol"] as const).filter(key => from.runtime[key] !== to.runtime[key]);
  if (tier === "T3") {
    const resume = differences.includes("pi") ? resumes(from.runtime.pi, to.runtime.resumes_pi) : undefined;
    return { tier: "T3", reason: "RUNTIME_MAINTENANCE_UNAVAILABLE", details: {
      fields: differences, resumes_pi: resume, ...(resume === false ? { resume: "SESSION_RESUME_INCOMPATIBLE" } : {}),
    } } as const;
  }
  if (from.id && to.id === from.id) return { tier: "T0" } as const;
  if (tier === "T2") return { tier: "T2", reason: "MAJOR_UPGRADE_REQUIRES_CONSENT" } as const;
  return { tier: "T1" } as const;
}

export function sameNode(from: ReleaseMarker["node"], to: ReleaseMarker["node"]) {
  return from.exec_path === to.exec_path && from.abi === to.abi && sameStat(from.stat, to.stat);
}

export function assertRestartable(node: ReleaseMarker["node"]) {
  try {
    if (!sameStat(node.stat, nodeStat(node.exec_path)) || node.abi !== probeNode(node.exec_path) ||
        !sameStat(node.stat, nodeStat(node.exec_path))) throw new Error("pin mismatch");
  } catch { throw new Error("NODE_RUNTIME_CHANGED: the pinned executable is not restartable"); }
}
