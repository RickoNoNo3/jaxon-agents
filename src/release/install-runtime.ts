import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { platform } from "../platform/index.ts";
import { npmInvocation } from "../platform/commands.ts";

interface Pin { name?: string; version: string; integrity: string; dev?: boolean; optional?: boolean; os?: string[]; cpu?: string[]; libc?: string[] }
interface Lock { packages: Record<string, Pin> }
const leaf = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
export const nativePackage = platform.ptyPackage;
const ptyPath = "node_modules/" + nativePackage;

function compatible(values: string[] | undefined, actual: string | undefined) {
  if (values === undefined) return true;
  if (!Array.isArray(values) || values.some(value => typeof value !== "string")) throw new Error("invalid platform constraint");
  if (!actual) return true; // Unknown platforms cannot justify omitting a package.
  return !values.includes(`!${actual}`) && (!values.some(v => !v.startsWith("!")) || values.includes(actual) || values.includes("any"));
}

function directory(file: string) {
  if (!fs.lstatSync(file).isDirectory()) throw new Error("expected a real directory");
}

/** npm ci checks tarball SRI; independently check the tree we will actually run. */
export function verifyInstalled(root: string, filename: string, versions: { pi: string; pty: string }) {
  const lock = JSON.parse(fs.readFileSync(filename, "utf8")) as Lock;
  if (!lock.packages || Array.isArray(lock.packages) || typeof lock.packages !== "object") throw new Error("invalid runtime lock");
  const expected = new Map<string, Pin>();
  for (const [key, pin] of Object.entries(lock.packages)) {
    if (!key) continue;
    if (!key.startsWith("node_modules/") || !key.slice(13).split("/node_modules/").every(name => leaf.test(name))) throw new Error("invalid locked package path");
    if (pin.dev === true) continue;
    if (typeof pin.version !== "string" || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(pin.integrity) || (pin.name !== undefined && !leaf.test(pin.name)))
      throw new Error(`invalid lock pin: ${key}`);
    expected.set(key, pin);
  }
  const checked = new Map<string, string>();
  const walk = (relative: string, top: boolean) => {
    const location = path.join(root, relative);
    try { directory(location); } catch (error) { if (!top && (error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    function walkPackage(name: string) {
      if (!leaf.test(name)) throw new Error("invalid installed package path");
      const key = `${relative}/${name}`;
      const pin = expected.get(key);
      if (!pin) throw new Error(`unexpected installed package: ${key}`);
      const dir = path.join(root, key);
      directory(dir);
      const filename = path.join(dir, "package.json");
      if (!fs.lstatSync(filename).isFile()) throw new Error(`invalid installed manifest: ${key}`);
      const pkg = JSON.parse(fs.readFileSync(filename, "utf8"));
      if (pkg.name !== (pin.name ?? name) || pkg.version !== pin.version) throw new Error(`installed name or version mismatch: ${key}`);
      checked.set(key, pkg.version);
      walk(`${key}/node_modules`, false);
    }
    for (const entry of fs.readdirSync(location)) {
      if (entry === ".bin" || entry === ".package-lock.json") continue;
      if (entry.startsWith("@")) {
        directory(path.join(location, entry));
        for (const member of fs.readdirSync(path.join(location, entry))) walkPackage(`${entry}/${member}`);
      } else walkPackage(entry);
    }
  };
  walk("node_modules", true);
  // Linux installations are normally glibc or musl. Never infer musl from an
  // unavailable runtime report; a missing optional must be demonstrably incompatible.
  let libc: string | undefined;
  for (const [key, pin] of expected) {
    if (checked.has(key)) continue;
    if (pin.optional && pin.libc && libc === undefined)
      libc = platform.runtimeLibc();
    const incompatible = !compatible(pin.os, platform.tag) || !compatible(pin.cpu, process.arch) || !compatible(pin.libc, libc);
    if (pin.optional !== true || !incompatible) throw new Error(`missing locked package: ${key}`);
  }
  if (checked.get("node_modules/@earendil-works/pi-coding-agent") !== versions.pi || checked.get(ptyPath) !== versions.pty)
    throw new Error("installed Pi or PTY pin mismatch");
}

export interface NativeBuild { pkg: typeof nativePackage; headers_source: "prebuilt" | "user_nodedir" | "local" | `download:${string}`; node_version: string }
const defaultDist = "https://nodejs.org/download/release/";

function npmValue(key: string, cwd: string, env: NodeJS.ProcessEnv) {
  const read = Object.entries(env).find(([name, value]) => name.toLowerCase() === `npm_config_${key}` && value?.trim())?.[1];
  if (read) return read;
  // config get is local-only already; passing --offline would mask the real setting.
  const text = execFileSync(...npmInvocation(["--prefix", cwd, "--global=false", "--no-update-notifier", "config", "get", key], env), {
    cwd, env, encoding: "utf8", timeout: 5_000, maxBuffer: 8192, stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  if (/[\r\n]/.test(text)) throw new Error("invalid native npm configuration");
  return text && text !== "undefined" && text !== "null" ? text : undefined;
}

function matchesHeaders(prefix: string, nodeVersion: string) {
  try {
    const filename = path.join(prefix, "include/node/node_version.h");
    if (!fs.statSync(filename).isFile()) return false;
    const header = fs.readFileSync(filename, "utf8");
    const numbers = ["MAJOR", "MINOR", "PATCH"].map(part => header.match(new RegExp(`^\\s*#\\s*define\\s+NODE_${part}_VERSION[ \\t]+(\\d+)\\b`, "m"))?.[1]);
    return numbers.join(".") === nodeVersion;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

export function nativeRebuild(options: { executable: string; version: string; cwd: string; stage: string;
  installEnv: NodeJS.ProcessEnv; policy: unknown; offline: boolean }) {
  const { executable, version, cwd, stage, installEnv, policy, offline } = options;
  if (policy !== undefined && policy !== "auto" && policy !== "local-only") throw new Error("invalid native_headers policy");
  const user = npmValue("nodedir", cwd, installEnv);
  const prefix = path.dirname(path.dirname(fs.realpathSync(executable)));
  let headers_source: NativeBuild["headers_source"];
  let directory: string | undefined;
  let dist: URL | undefined;
  if (user) {
    directory = path.resolve(cwd, user);
    headers_source = "user_nodedir";
  } else if (matchesHeaders(prefix, version)) {
    directory = prefix;
    headers_source = "local";
  } else {
    if (policy === "local-only" || offline || npmValue("offline", cwd, installEnv) === "true") throw new Error("headers_unavailable");
    dist = new URL(npmValue("disturl", cwd, installEnv) ?? defaultDist);
    if (dist.protocol !== "https:" || dist.username || dist.password || dist.search || dist.hash) throw new Error("invalid HTTPS headers disturl");
    headers_source = `download:${dist.host}`;
  }
  // Only the chosen headers source and target reach the lifecycle. An ambient
  // target, tarball, alternate npmrc or node-gyp override cannot change them.
  const env = Object.fromEntries(Object.entries(installEnv).filter(([key]) =>
    !/^(?:npm_config_|npm_package_config_|node_gyp_|GYP_|NODE_TLS_REJECT_UNAUTHORIZED$)/i.test(key)));
  Object.assign(env, { npm_config_nodedir: directory, npm_config_disturl: dist?.href, npm_config_target: version,
    npm_package_config_node_gyp_nodedir: directory, npm_package_config_node_gyp_dist_url: dist?.href,
    npm_package_config_node_gyp_target: version, npm_package_config_node_gyp_devdir: path.join(stage, "native-headers"),
    npm_config_build_from_source: "true" });
  // Isolated npm config falls back to the public registry. Disable ancillary
  // lookups explicitly; this step only rebuilds installed bytes. The numeric
  // loopback registry prevents fallback DNS independently of npm offline mode.
  // Node-gyp gets its allowed headers source separately, never via registry.
  const args = ["--prefix", cwd, "--global=false", "--workspaces=false", "--no-update-notifier", "--no-audit", "--no-fund",
    "--registry=http://127.0.0.1:1/", "--noproxy=127.0.0.1", "--userconfig", path.join(stage, "native-user.npmrc"),
    "--globalconfig", path.join(stage, "native-global.npmrc"), "--cache", path.join(stage, "native-cache"),
    ...(directory ? ["--offline"] : []), "rebuild", nativePackage, "--ignore-scripts=false", "--foreground-scripts"];
  return { env, args, native: { pkg: nativePackage, headers_source, node_version: version } satisfies NativeBuild };
}
