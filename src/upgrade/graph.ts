import { createHash } from "node:crypto";
import { appVersion, boundedRange, compare, isPre } from "./semver.ts";

export interface Runtime { pi: string; pty: string; protocol: number; state_schema: number; resumes_pi: string }
export type Edge = { id: string; range: string; include_prerelease?: boolean } &
  ({ kind: "replace" } | { kind: "migrate"; migration: string; cost: number });
export interface Upgrade { format: 1; from: Edge[] }
export interface Release { version: string; runtime: Runtime; upgrade: Upgrade; integrity?: string; tarball?: string; npm?: string; deprecated?: boolean }
export interface Hop { from: string; to: string; edge: string; declaration: Edge; kind: Edge["kind"];
  tier: "T1" | "T2" | "T3" | null; consent: boolean; available: boolean; reason?: string }
export interface Plan { plan_id: string; target: string; hops: Hop[]; blocked_reason?: string; diagnostics: { from?: string; to?: string; edge?: string; reason: string; detail?: string }[] }

function invalid(reason: string): never { throw Object.assign(new Error(`CATALOG_INVALID: ${reason}`), { code: "CATALOG_INVALID" }); }
export function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !allowed.includes(k))) invalid("unexpected fields");
  return value as Record<string, unknown>;
}
export const canonical = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v && typeof v === "object" ?
  `{${Object.entries(v).filter(([,value]) => value !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}` : JSON.stringify(v);

export function readUpgrade(value: unknown, target: string): Upgrade {
  const { format, from } = fields(value, ["format", "from"]);
  if (format !== 1 || !Array.isArray(from) || from.length > 128) return invalid("invalid upgrade declaration");
  const ids = new Set();
  for (const input of from) {
    const e = fields(input, ["id", "range", "include_prerelease", "kind", "migration", "cost"]);
    if (typeof e.id !== "string" || !/^[a-z0-9-]{1,40}$/.test(e.id) || ids.has(e.id) || typeof e.range !== "string" ||
      (Object.hasOwn(e, "include_prerelease") && typeof e.include_prerelease !== "boolean")) invalid("invalid upgrade edge");
    ids.add(e.id);
    try { boundedRange(e.range as string, target); } catch { invalid("invalid or unbounded upgrade range"); }
    if (e.kind === "replace" && (Object.hasOwn(e, "migration") || Object.hasOwn(e, "cost"))) invalid("replace cannot declare migration or cost");
    if (e.kind === "migrate" && (typeof e.migration !== "string" || !/^[a-z0-9-]{1,60}$/.test(e.migration) ||
        typeof e.cost !== "number" || !Number.isInteger(e.cost) || e.cost < 1 || e.cost > 100)) invalid("invalid named migration");
    if (e.kind !== "replace" && e.kind !== "migrate") invalid("unknown upgrade edge kind");
  }
  return value as Upgrade;
}

export function readRuntime(input: unknown): Runtime {
  const r = fields(input, ["pi", "pty", "protocol", "state_schema", "resumes_pi"]);
  if (typeof r.pi !== "string" || typeof r.pty !== "string" || typeof r.resumes_pi !== "string" || !r.resumes_pi || r.resumes_pi.length > 256 ||
    ![r.protocol, r.state_schema].every(n => typeof n === "number" && Number.isSafeInteger(n) && n > 0)) invalid("invalid runtime metadata");
  try { compare(r.pi as string, r.pi as string); compare(r.pty as string, r.pty as string); } catch { invalid("invalid runtime version"); }
  return input as Runtime;
}

export function metadataTier(from: Runtime, to: Runtime, a: string, b: string): Hop["tier"] {
  if (from.state_schema !== to.state_schema) return null;
  if (from.pi !== to.pi || from.pty !== to.pty || from.protocol !== to.protocol) return "T3";
  return a.split(".")[0] === b.split(".")[0] ? "T1" : "T2";
}

export function edges(from: Pick<Release, "version" | "runtime">, to: Release): Hop[] {
  const result: Hop[] = [];
  for (const edge of to.upgrade.from) {
    if ((isPre(from.version) && !edge.include_prerelease) || !boundedRange(edge.range, to.version)(from.version)) continue;
    if (compare(from.version, to.version) >= 0) invalid("cyclic edge");
    const tier = metadataTier(from.runtime, to.runtime, from.version, to.version);
    const reason = edge.kind === "migrate" ? "MIGRATION_UNAVAILABLE" : tier === "T3" || tier === null ? "edge_contradicts_metadata" : undefined;
    result.push({ from: from.version, to: to.version, edge: `${to.version}#${edge.id}`, declaration: edge,
      kind: edge.kind, tier, consent: tier === "T2", available: !reason, ...(reason ? { reason } : {}) });
  }
  return result;
}

type Route = { hops: Hop[]; score: [number, number, number] };
function order(a: Route, b: Route) {
  for (let i = 0; i < 3; i++) if (a.score[i] !== b.score[i]) return a.score[i] - b.score[i];
  if (a.hops.length !== b.hops.length) return a.hops.length - b.hops.length;
  for (let i = 0; i < a.hops.length; i++) {
    const n = compare(b.hops[i].to, a.hops[i].to);
    if (n) return n;
  }
  const x = a.hops.map(h => h.edge).join("/"), y = b.hops.map(h => h.edge).join("/");
  return x < y ? -1 : x > y ? 1 : 0;
}

export function plan(catalog: { releases: readonly Release[] }, current: Pick<Release, "version" | "runtime">, target: string,
    policy: { channel?: string; failed?: Iterable<string>; maxHops?: number } = {}): Plan {
  appVersion(current.version); appVersion(target); readRuntime(current.runtime);
  const maxHops = Math.max(0, Math.min(8, policy.maxHops ?? 8));
  const failed = new Set(policy.failed), seen = new Set<string>();
  const pool = catalog.releases.filter(node => {
    appVersion(node.version); readRuntime(node.runtime); readUpgrade(node.upgrade, node.version);
    if (seen.has(node.version)) invalid("duplicate release version");
    seen.add(node.version);
    return !node.deprecated && !failed.has(node.version) && compare(node.version, current.version) > 0 && compare(node.version, target) <= 0 &&
      (!isPre(node.version) || isPre(target) || policy.channel === "next");
  }).sort((a, b) => compare(a.version, b.version));
  const diagnostics: Plan["diagnostics"] = [];
  const pairs = new Map(pool.map((to, i) => [to.version, [current, ...pool.slice(0, i)].flatMap(from => edges(from, to))]));
  for (const incoming of pairs.values()) for (const edge of incoming) if (!edge.available && diagnostics.length < 256)
    diagnostics.push({ from: edge.from, to: edge.to, edge: edge.edge, reason: edge.reason!,
      detail: edge.tier === "T3" ? "RUNTIME_MAINTENANCE_UNAVAILABLE" : edge.tier === null ? "STATE_SCHEMA_UNSUPPORTED" : undefined });
  const solve = (includeMigrate: boolean) => {
    const dp = new Map<string, Map<number, Route>>([[current.version, new Map([[0, { hops: [], score: [0, 0, 0] }]])]]);
    let farthest = current.version;
    for (const node of pool) {
      const best = new Map<number, Route>();
      for (const edge of pairs.get(node.version)!) {
        if (!edge.available && !(includeMigrate && edge.kind === "migrate")) continue;
        for (const old of dp.get(edge.from)?.values() ?? []) {
          const length = old.hops.length + 1;
          if (length > maxHops) continue;
          const route: Route = { hops: [...old.hops, edge], score: [old.score[0] + Number(edge.kind === "migrate"),
            old.score[1] + (edge.declaration.kind === "migrate" ? edge.declaration.cost : 0), old.score[2] + Number(edge.tier === "T2")] };
          const prev = best.get(length);
          if (!prev || order(route, prev) < 0) best.set(length, route);
        }
      }
      if (best.size) { dp.set(node.version, best); farthest = node.version; }
    }
    return { route: [...(dp.get(target)?.values() ?? [])].sort(order)[0], farthest };
  };
  const available = solve(false);
  const fallback = available.route ? undefined : solve(true).route;
  const hops = (available.route ?? fallback)?.hops ?? [];
  const blocked_reason = available.route || target === current.version ? undefined : "NO_UPGRADE_PATH";
  if (blocked_reason) diagnostics.push({ from: available.farthest, to: target,
    reason: fallback ? "MIGRATION_UNAVAILABLE" : "no_declared_edge", detail: "farthest reachable version" });
  const plan_id = createHash("sha256").update(canonical({ from: current.version, target, hops, blocked_reason })).digest("hex");
  return { plan_id, target, hops, ...(blocked_reason ? { blocked_reason } : {}), diagnostics };
}