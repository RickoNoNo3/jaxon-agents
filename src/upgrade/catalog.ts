import * as fs from "node:fs";
import { platform } from "../platform/index.ts";
import * as path from "node:path";
import { npmQuery, npmSelector } from "../release/download.ts";
import { appVersion, compare, isPre } from "./semver.ts";
import { fields, readRuntime, readUpgrade, type Release } from "./graph.ts";

export interface Catalog { format: "jaxon-upgrade-catalog/1"; package: string; generated_at?: string; source_commit?: string; releases: Release[] }
const code = (name: string, detail: string): never => { throw Object.assign(new Error(`${name}: ${detail}`), { code: name }); };
const invalid = (detail: string): never => code("CATALOG_INVALID", detail);
const validIntegrity = (value: unknown): value is string => typeof value === "string" && /^sha512-[A-Za-z0-9+/]{86}==$/.test(value);
const safeRelative = (p: unknown): p is string => typeof p === "string" && p.endsWith(".tgz") &&
  /^[A-Za-z0-9@_./ -]+$/.test(p) && p.split("/").every(s => s && s !== "." && s !== "..");

function decodeCatalog(data: unknown, name: string, kind: "file" | "https"): Catalog {
  const input = fields(data, ["format", "package", "releases", "generated_at", "source_commit"]);
  if (input.format !== "jaxon-upgrade-catalog/1" || input.package !== name || !Array.isArray(input.releases) || input.releases.length > 512)
    return invalid("unexpected catalog format or package");
  const { generated_at, source_commit } = input;
  if ((kind === "https" || generated_at !== undefined || source_commit !== undefined) &&
      (typeof generated_at !== "string" || !Number.isFinite(Date.parse(generated_at)) || typeof source_commit !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(source_commit)))
    return invalid("invalid catalog provenance");
  const seen = new Set<string>();
  const releases = input.releases.map(entry => {
    const item = fields(entry, ["version", "integrity", "tarball", "npm", "runtime", "upgrade", "deprecated"]);
    const version = appVersion(item.version);
    const { integrity, tarball, npm, deprecated } = item;
    if (seen.has(version) || !validIntegrity(integrity) || (deprecated !== undefined && typeof deprecated !== "boolean") ||
        (kind === "https" && deprecated === undefined) ||
        (tarball === undefined ? npm !== `${name}@${version}` : (kind !== "file" || npm !== undefined || !safeRelative(tarball))))
      return invalid("invalid catalog release entry");
    seen.add(version);
    return { version, integrity, tarball: tarball as string | undefined, npm: npm as string | undefined,
      deprecated: deprecated as boolean | undefined, runtime: readRuntime(item.runtime), upgrade: readUpgrade(item.upgrade, version) };
  });
  return { format: input.format, package: name, releases, ...(typeof generated_at === "string" && typeof source_commit === "string" ? { generated_at, source_commit } : {}) };
}

export function fileCatalog(filename: string, name: string): Catalog {
  try {
    const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let data: unknown;
    try {
      const stat = fs.fstatSync(fd);
      if (!platform.isOwnedNonWritableFile(stat, filename) || stat.size > 8 * 1024 * 1024) invalid("catalog must be a private, owned regular file");
      data = JSON.parse(fs.readFileSync(fd, "utf8"));
    } finally { fs.closeSync(fd); }
    return decodeCatalog(data, name, "file");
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
  const v = fields(input, ["kind", "path", "url"]);
  if (v.kind === "npm" && v.path === undefined && v.url === undefined) return { kind: "npm" as const };
  if (v.kind === "file" && v.url === undefined && typeof v.path === "string" && v.path && !v.path.includes(":") && !v.path.includes("\0"))
    return { kind: "file" as const, path: path.resolve(root, v.path) };
  if (v.kind === "https" && v.path === undefined && typeof v.url === "string") return { kind: "https" as const, url: httpsUrl(v.url).href };
  return code("CATALOG_SOURCE_UNSUPPORTED", "expected an npm, local file or HTTPS catalog");
}

function httpsUrl(input: string) {
  try {
    const url = new URL(input);
    if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash) return url;
  } catch { /* handled below */ }
  return code("CATALOG_SOURCE_UNSUPPORTED", "expected HTTPS without credentials, query or fragment");
}

export async function httpsCatalog(input: string, name: string): Promise<Catalog> {
  let url = httpsUrl(input);
  const host = url.host;
  const signal = AbortSignal.timeout(10_000);
  const maxBytes = 1024 * 1024;
  let raw: string;
  try {
    for (let redirects = 0; ; redirects++) {
      const response = await fetch(url, { redirect: "manual", credentials: "omit", signal, headers: { Accept: "application/json" } });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get("location");
        if (!location || redirects >= 4) throw new Error("invalid redirect");
        url = httpsUrl(new URL(location, url).href);
        if (url.host !== host) throw new Error("cross-host redirect");
        continue;
      }
      if (!response.ok || !response.body || Number(response.headers.get("content-length")) > maxBytes) {
        await response.body?.cancel();
        throw new Error("invalid catalog response");
      }
      const reader = response.body.getReader();
      let size = 0;
      const chunks: Uint8Array[] = [];
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > maxBytes) { await reader.cancel(); throw new Error("catalog too large"); }
        chunks.push(next.value);
      }
      raw = Buffer.concat(chunks).toString("utf8");
      break;
    }
  } catch {
    const proxy = Object.keys(process.env).some(key => /^(?:https?|all)_proxy$/i.test(key));
    return code("UPDATE_CHECK_FAILED", `HTTPS catalog fetch failed${proxy ? "; try the npm catalog if fetch cannot use your proxy" : ""}`);
  }
  try { return decodeCatalog(JSON.parse(raw), name, "https"); }
  catch (error) { if ((error as { code?: string }).code === "CATALOG_INVALID") throw error; return invalid("invalid HTTPS catalog metadata"); }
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