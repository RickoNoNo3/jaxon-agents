import * as fs from "node:fs";
import * as path from "node:path";
import { npmQuery, npmSelector } from "../release/download.ts";
import { appVersion, compare, isPre } from "./semver.ts";
import { fields, readRuntime, readUpgrade, type Release } from "./graph.ts";

export interface Catalog { format: "jaxon-upgrade-catalog/1"; package: string; releases: Release[] }
const code = (name: string, detail: string): never => { throw Object.assign(new Error(`${name}: ${detail}`), { code: name }); };
const invalid = (detail: string): never => code("CATALOG_INVALID", detail);
const validIntegrity = (value: unknown): value is string => typeof value === "string" && /^sha512-[A-Za-z0-9+/]{86}==$/.test(value);
const safeRelative = (p: unknown): p is string => typeof p === "string" && p.endsWith(".tgz") &&
  /^[A-Za-z0-9@_./ -]+$/.test(p) && p.split("/").every(s => s && s !== "." && s !== "..");

export function fileCatalog(filename: string, name: string): Catalog {
  try {
    const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let data: unknown;
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o022 || stat.size > 8 * 1024 * 1024) invalid("catalog must be a private, owned regular file");
      data = JSON.parse(fs.readFileSync(fd, "utf8"));
    } finally { fs.closeSync(fd); }
    const input = fields(data, ["format", "package", "releases"]);
    if (input.format !== "jaxon-upgrade-catalog/1" || input.package !== name || !Array.isArray(input.releases) || input.releases.length > 512)
      return invalid("unexpected catalog format or package");
    const seen = new Set();
    const releases = input.releases.map(entry => {
      const item = fields(entry, ["version", "integrity", "tarball", "runtime", "upgrade"]);
      const version = appVersion(item.version);
      const { integrity, tarball } = item;
      if (seen.has(version) || !validIntegrity(integrity) || !safeRelative(tarball)) return invalid("invalid catalog release entry");
      seen.add(version);
      return { version, integrity, tarball, runtime: readRuntime(item.runtime), upgrade: readUpgrade(item.upgrade, version) };
    });
    return { format: input.format, package: name, releases };
  } catch (e) {
    if ((e as { code?: string }).code === "CATALOG_INVALID") throw e;
    return invalid("cannot read catalog or invalid release metadata");
  }
}

export function localTarball(filename: string, relative: string) {
  if (!safeRelative(relative)) return invalid("expected a relative tarball path");
  const base = fs.realpathSync(path.dirname(filename));
  const tarball = path.join(base, relative);
  if (fs.realpathSync(tarball) !== tarball || !fs.lstatSync(tarball).isFile()) return invalid("tarball must be an in-catalog regular file");
  return tarball;
}

export function catalogSource(input: unknown, root: string) {
  if (input === undefined) return { kind: "npm" as const };
  if ((input as { kind?: unknown } | null)?.kind === "https") return code("CATALOG_SOURCE_UNSUPPORTED", "HTTPS catalogs are disabled");
  const v = fields(input, ["kind", "path"]);
  if (v.kind === "npm" && v.path === undefined) return { kind: "npm" as const };
  if (v.kind === "file" && typeof v.path === "string" && v.path && !v.path.includes(":") && !v.path.includes("\0"))
    return { kind: "file" as const, path: path.resolve(root, v.path) };
  return invalid("expected npm or file catalog source");
}

export async function npmCatalog(name: string, cwd: string, target?: string, current?: string) {
  const raw = await npmQuery(["view", name, "versions", "--json"], cwd);
  const versions: string[] = [...new Set((Array.isArray(raw) ? raw : [raw]).flatMap(input => {
    try { return [appVersion(input)]; } catch { return []; }
  }))].filter(v => (!target || compare(v, target) <= 0) && (!current || compare(v, current) > 0));
  if (versions.length > 512) return invalid("registry catalog exceeds supported size");
  const releases: Release[] = [];
  for (let i = 0; i < versions.length; i += 8) {
    const batch = await Promise.all(versions.slice(i, i + 8).map(async version => {
      const info = await npmQuery(["view", `${name}@${version}`, "version", "jaxon", "dist.integrity", "deprecated", "--json"], cwd);
      if (info?.version !== version) return invalid("registry version mismatch");
      if (info?.jaxon?.upgrade === undefined) return null; // Older npm packages declare no edges.
      fields(info.jaxon, ["packaged", "runtime", "upgrade"]);
      if (!validIntegrity(info["dist.integrity"])) return invalid("registry integrity missing");
      return { version, integrity: info["dist.integrity"] as string, deprecated: Boolean(info.deprecated),
        runtime: readRuntime(info.jaxon.runtime), upgrade: readUpgrade(info.jaxon.upgrade, version) };
    }));
    releases.push(...batch.filter((entry): entry is NonNullable<typeof entry> => entry !== null));
  }
  return { format: "jaxon-upgrade-catalog/1" as const, package: name, releases };
}

export function fileTarget(catalog: Catalog, selector: string, channel: string) {
  if (catalog.releases.some(r => r.version === selector)) return selector;
  if (selector !== channel && selector !== "latest" && selector !== "next") return appVersion(selector);
  const found = catalog.releases.filter(r => selector === "next" || !isPre(r.version)).map(r => r.version).sort(compare).at(-1);
  if (!found) throw new Error("NO_UPGRADE_PATH: empty catalog for channel");
  return found;
}

export async function registryTarget(name: string, cwd: string, selector: string) {
  return appVersion(await npmQuery(["view", `${name}@${npmSelector(selector)}`, "version", "--json"], cwd));
}