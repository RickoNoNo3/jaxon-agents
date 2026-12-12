#!/usr/bin/env node
import { fsyncPath, readOpening, writeOpenedSelection } from "./release/opening-state.ts";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// Bootstrap imports must run without installed third-party dependencies.
import type { NativeBuild } from "./release/install-runtime.ts";
import { npmInvocation } from "./platform/commands.ts";
import { assertSupportedPlatform, platform } from "./platform/index.ts";
import { temporaryEnvironment } from "./platform/temporary.ts";
import { CLI_HELP, CONSOLE_HELP, isHelp } from "./cli-help.ts";

export interface RuntimeMeta { pi: string; pty: string; protocol: number; state_schema: number; resumes_pi: string }
export interface NodeStat { dev: string; ino: string; mtime: string; size: string }
export interface ReleaseMarker {
  id: string; version: string; content_hash: string; runtime: RuntimeMeta;
  node: { exec_path: string; abi: string; stat: NodeStat };
  data_root: string; source: string; verified_at: string; native?: NativeBuild;
}
export interface Current { release: string; previous: string | null; committed_at: string; handoff_id?: string; opening_previous?: string }
const semverPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const hash = (content: Buffer | string) => createHash("sha256").update(content).digest("hex");
export const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
export const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
export const pathExists = (file: string) => { try { fs.lstatSync(file); return true; } catch (error) { if (missing(error)) return false; throw error; } };

export function diskSchema(dataRoot: string): unknown {
  try { return readJson(path.join(dataRoot, "state/schema.json"))?.state_schema ?? null; }
  catch (error) {
    if (missing(error)) return 1;
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export function runtimeValid(meta: any): meta is RuntimeMeta {
  return typeof meta?.pi === "string" && semverPattern.test(meta.pi) &&
    typeof meta?.pty === "string" && semverPattern.test(meta.pty) &&
    Number.isSafeInteger(meta.protocol) && meta.protocol > 0 && Number.isSafeInteger(meta.state_schema) && meta.state_schema > 0 &&
    typeof meta.resumes_pi === "string" && meta.resumes_pi.length > 0;
}

export function compareVersions(a: string, b: string) {
  const x = semverPattern.exec(a), y = semverPattern.exec(b);
  if (!x || !y) throw new Error("Invalid release version");
  const compareNumbers = (p: string, q: string) => BigInt(p) < BigInt(q) ? -1 : BigInt(p) > BigInt(q) ? 1 : 0;
  for (let i = 1; i < 4; i++) { const diff = compareNumbers(x[i], y[i]); if (diff) return diff; }
  if (!x[4] || !y[4]) return Number(!x[4]) - Number(!y[4]);
  const xp = x[4].split("."), yp = y[4].split(".");
  for (let i = 0; i < Math.min(xp.length, yp.length); i++) {
    const p = xp[i], q = yp[i];
    if (p === q) continue;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn !== qn) return pn ? -1 : 1;
    const diff = pn ? compareNumbers(p, q) : p < q ? -1 : 1;
    if (diff) return diff;
  }
  return xp.length - yp.length;
}

export function safeId(id: unknown): id is string {
  return platform.isReleaseId(id);
}

export function readRelease(root: string, dataRoot: string): ReleaseMarker {
  if (fs.realpathSync(root) !== root || fs.realpathSync(path.join(root, ".jaxon-release.json")) !== path.join(root, ".jaxon-release.json"))
    throw new Error("Invalid release directory");
  if (platform.isSealedRelease && !platform.isSealedRelease(root)) throw new Error("Invalid writable release directory");
  const m = readJson(path.join(root, ".jaxon-release.json"));
  if (m?.data_root !== dataRoot || !safeId(m.id) || root !== path.join(dataRoot, "runtime", "releases", m.id) ||
      typeof m.version !== "string" || !semverPattern.test(m.version) || typeof m.content_hash !== "string" || !/^[a-f0-9]{64}$/.test(m.content_hash) ||
      typeof m.node?.abi !== "string" || !/^\d+$/.test(m.node.abi) || m.id !== platform.releaseId(m.version, m.content_hash, m.node.abi) ||
      typeof m.node.exec_path !== "string" || !path.isAbsolute(m.node.exec_path) ||
      !["dev", "ino", "mtime", "size"].every((key) => typeof m.node.stat?.[key] === "string") || !runtimeValid(m.runtime))
    throw new Error("Invalid release marker");
  fs.accessSync(path.join(root, "dist/index.js"), fs.constants.R_OK);
  fs.accessSync(path.join(root, "dist/daemon/main.js"), fs.constants.R_OK);
  return m;
}

export function codeContext(moduleUrl: string) {
  assertSupportedPlatform();
  let codeRoot = path.dirname(fs.realpathSync(fileURLToPath(moduleUrl)));
  while (!fs.existsSync(path.join(codeRoot, "package.json"))) {
    const parent = path.dirname(codeRoot);
    if (parent === codeRoot) throw new Error("Could not locate the JaXon Agents installation");
    codeRoot = parent;
  }
  const pkg = readJson(path.join(codeRoot, "package.json"));
  if (pathExists(path.join(codeRoot, ".jaxon-release.json"))) {
    const dataRoot = path.resolve(codeRoot, "../../..");
    const marker = readRelease(codeRoot, dataRoot);
    validateDataRoot(dataRoot, pkg.name, false);
    return { mode: "release" as const, codeRoot, dataRoot, marker, pkg };
  }
  const parent = path.dirname(codeRoot);
  const installed = pkg.jaxon?.packaged === true || path.basename(parent) === "node_modules" ||
    (path.basename(parent).startsWith("@") && path.basename(path.dirname(parent)) === "node_modules");
  return { mode: installed ? "installed" as const : "source" as const, codeRoot, dataRoot: codeRoot, marker: null, pkg };
}

function projectPath(requested: string): string {
  try { return fs.realpathSync(requested); }
  catch (error) {
    if (!missing(error) || pathExists(requested) || path.dirname(requested) === requested) throw error;
    return path.join(projectPath(path.dirname(requested)), path.basename(requested));
  }
}

const samePath = (a: string, b: string) => platform.samePath?.(a, b) ?? a === b;
const inside = (parent: string, dir: string) => samePath(dir, parent) || samePath(dir.slice(0, parent.length + 1), parent + path.sep);
function privateDirectory(dir: string, create: boolean) {
  if (create) platform.createPrivateDirectory(dir);
  if (pathExists(dir)) platform.assertPrivateDirectory(dir);
}

function validateDataRoot(dir: string, packageName: string, create: boolean) {
  if (path.dirname(dir) === dir || dir.split(path.sep).some(leaf => samePath(leaf, "node_modules"))) throw new Error("DATA_ROOT_INVALID: inside an installation");
  for (let ancestor = dir; path.dirname(ancestor) !== ancestor; ancestor = path.dirname(ancestor)) {
    if (pathExists(path.join(ancestor, ".git")) && pathExists(path.join(ancestor, "package.json")) &&
        readJson(path.join(ancestor, "package.json")).name === packageName)
      throw new Error("DATA_ROOT_INVALID: inside a source checkout");
  }
  for (const home of platform.otherUserHomes()) {
    if (!pathExists(home)) continue;
    if (inside(fs.realpathSync(home), dir)) throw new Error("DATA_ROOT_INVALID: inside another user's home");
  }
  privateDirectory(dir, create);
  for (const name of ["runtime", "runtime/releases"]) privateDirectory(path.join(dir, name), create);
  for (const name of ["state", "agents", "stations", "runtime/staging"]) {
    const child = path.join(dir, name);
    if (pathExists(child) && !fs.lstatSync(child).isDirectory()) throw new Error("DATA_ROOT_INVALID: unexpected directory entry");
  }
  return dir;
}

export async function acquireRootLock(root: string, name: string, timeoutMs: number) {
  try {
    const server = await platform.instanceLock(root, name, timeoutMs, { discardConnections: true });
    return () => new Promise<void>(resolve => server.close(() => resolve()));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "EADDRINUSE") throw error;
    throw Object.assign(new Error(`LOCK_BUSY: ${name}`), { code: "LOCK_BUSY" });
  }
}

export function readCurrent(root: string): { current: Current; marker: ReleaseMarker; releaseRoot: string } | null {
  try {
    const current = readJson(path.join(root, "runtime/current.json"));
    if (!safeId(current?.release)) return null;
    const releaseRoot = path.join(root, "runtime/releases", current.release);
    const marker = readRelease(releaseRoot, root);
    if (safeId(current.opening_previous) && !readOpening(root)) current.previous = current.opening_previous;
    return { current, marker, releaseRoot };
  } catch { return null; }
}

export function writeCurrent(root: string, current: Current) {
  if (writeOpenedSelection(root, current)) return;
  const runtime = path.join(root, "runtime");
  const temp = path.join(runtime, `.current-${randomUUID()}`);
  try {
    fs.writeFileSync(temp, JSON.stringify(current) + "\n", { mode: platform.privateFileMode, flag: "wx", flush: true });
    fs.renameSync(temp, path.join(runtime, "current.json"));
    if (platform.tag !== "win32") fsyncPath(runtime);
  } finally { fs.rmSync(temp, { force: true }); }
}

export function nodeStat(executable: string): NodeStat {
  const stat = fs.statSync(executable, { bigint: true });
  if (!stat.isFile()) throw new Error("Node executable is not a regular file");
  return { dev: String(stat.dev), ino: String(stat.ino), mtime: String(stat.mtimeNs), size: String(stat.size) };
}

export function sameStat(a: NodeStat, b: NodeStat) {
  return a.dev === b.dev && a.ino === b.ino && a.mtime === b.mtime && a.size === b.size;
}

export function checkPinnedNode(pin: ReleaseMarker["node"], previous = pin.stat): NodeStat {
  try {
    const stat = nodeStat(pin.exec_path);
    if (sameStat(stat, previous)) return stat;
    const probe = spawnSync(pin.exec_path, ["-p", "process.versions.modules"], { encoding: "utf8", timeout: 3_000, env: { ...platform.runtimeEnv?.(), PATH: process.env.PATH } });
    if (!probe.error && probe.status === 0 && probe.stdout.trim() === pin.abi && sameStat(stat, nodeStat(pin.exec_path))) return stat;
  } catch { /* Drift and removal both fail closed. */ }
  throw new Error("NODE_RUNTIME_CHANGED: the pinned Node is missing or has an incompatible ABI");
}

function minimumNode(version: string) {
  const [major, minor] = version.split(".").map(Number);
  return major > 22 || (major === 22 && minor >= 19);
}

function probeNodeIdentity(command: string) {
  const probe = spawnSync(command, ["-p", "JSON.stringify({ abi: process.versions.modules, arch: process.arch, version: process.versions.node })"],
    { encoding: "utf8", timeout: 5_000, env: { ...platform.runtimeEnv?.(), PATH: process.env.PATH } });
  if (probe.error || probe.status !== 0) throw new Error("NODE_RUNTIME_INCOMPATIBLE: pinned Node probe failed");
  const node = JSON.parse(probe.stdout);
  if (typeof node.abi !== "string" || !/^\d+$/.test(node.abi) || node.arch !== process.arch || !minimumNode(node.version))
    throw new Error("NODE_RUNTIME_INCOMPATIBLE: unsupported Node");
  return { abi: node.abi as string, version: node.version as string };
}

export const probeNode = (command: string) => probeNodeIdentity(command).abi;

function filesOf(root: string, skipRoot: Set<string>, prefix = ""): string[] {
  return fs.readdirSync(path.join(root, prefix)).flatMap((name) => {
    if (!prefix && skipRoot.has(name)) return [];
    if (/[\\\n\r]/.test(name)) throw new Error("Invalid package file name");
    const relative = prefix ? `${prefix}/${name}` : name;
    const stat = fs.lstatSync(path.join(root, relative));
    if (stat.isDirectory()) return filesOf(root, skipRoot, relative);
    if (stat.isFile()) return [relative];
    throw new Error("Unexpected non-regular package file");
  });
}

export async function copyAndVerify(source: string, dest: string, packageName: string) {
  const manifestPath = "dist/PACKAGE_MANIFEST.json";
  const names = filesOf(source, new Set(["node_modules", ".jaxon-release.json"]));
  const listed = new Set(Object.keys(readJson(path.join(source, manifestPath)) ?? {}));
  for (const name of names) {
    if (name !== manifestPath && !listed.has(name))
      throw new Error("RELEASE_VERIFY_FAILED: unexpected package file");
    const file = path.join(source, name);
    const target = path.join(dest, name);
    if (fs.realpathSync(file) !== file) throw new Error("RELEASE_VERIFY_FAILED: package changed during copy");
    platform.createPrivateDirectory(path.dirname(target));
    fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
  }
  const manifest = readJson(path.join(dest, manifestPath));
  const hashed = names.filter((name) => name !== manifestPath);
  if (Object.keys(manifest).length !== hashed.length || hashed.some((name) => !Object.hasOwn(manifest, name) || manifest[name] !== hash(fs.readFileSync(path.join(dest, name)))))
    throw new Error("RELEASE_VERIFY_FAILED: manifest_mismatch");
  const pkg = readJson(path.join(dest, "package.json"));
  const { version, runtime, upgrade } = readJson(path.join(dest, "dist/RELEASE_META.json"));
  const provenance = readJson(path.join(dest, "runtime/provenance.json"));
  const { canonical, fields, readUpgrade } = await import("./upgrade/graph.ts");
  const { appVersion } = await import("./upgrade/semver.ts");
  appVersion(version);
  if (["scripts", "dependencies", "devDependencies", "optionalDependencies", "bundleDependencies", "bundledDependencies", "peerDependencies", "private"].some(key => Object.hasOwn(pkg, key)))
    throw new Error("RELEASE_VERIFY_FAILED: expected a zero-dependency publication manifest");
  if (!["release", "candidate", "dev"].includes(provenance?.kind) || !/^[a-f0-9]{40,64}$/.test(provenance?.commit ?? "") ||
      typeof provenance?.tree_dirty !== "boolean" || (provenance.kind === "release" ? provenance.tag !== `v${version}` || provenance.tree_dirty : provenance.tag !== null))
    throw new Error("RELEASE_VERIFY_FAILED: invalid provenance");
  const routes = readUpgrade(upgrade, version);
  readUpgrade(fields(pkg.jaxon, ["packaged", "runtime", "upgrade"]).upgrade, version);
  const { content_hash } = readJson(path.join(dest, "dist/BUILD_INFO.json"));
  const lock = readJson(path.join(dest, "runtime/runtime-lock.json"));
  const deps = readJson(path.join(dest, "runtime/runtime-package.json"));
  const expected = lock.packages?.[""];
  if (pkg.name !== packageName || deps.name !== packageName || pkg.jaxon?.packaged !== true || pkg.type !== "module" || pkg.version !== version ||
      provenance?.version !== version || deps.version !== version || lock.version !== version || expected?.version !== version ||
      canonical(upgrade) !== canonical(pkg.jaxon.upgrade) || !runtimeValid(runtime) ||
      JSON.stringify(runtime) !== JSON.stringify(pkg.jaxon?.runtime) || !expected ||
      runtime.pi !== lock.packages["node_modules/@earendil-works/pi-coding-agent"]?.version ||
      runtime.pty !== lock.packages["node_modules/node-pty"]?.version ||
      JSON.stringify(expected.dependencies) !== JSON.stringify(deps.dependencies) ||
      JSON.stringify(expected.devDependencies) !== JSON.stringify(deps.devDependencies) ||
      Object.keys(deps).some((key) => !["name", "version", "private", "dependencies", "devDependencies"].includes(key)) ||
      Object.values(lock.packages).some((entry) => {
        const e = entry as { link?: boolean; resolved?: unknown };
        return e.link || (e.resolved !== undefined && (typeof e.resolved !== "string" || !/^https?:\/\//.test(e.resolved)));
      })) throw new Error("RELEASE_VERIFY_FAILED: meta_mismatch");
  const content = createHash("sha256");
  for (const entry of hashed.filter((name) => name.startsWith("dist/") && name !== "dist/BUILD_INFO.json").sort()) {
    const bytes = fs.readFileSync(path.join(dest, entry));
    content.update(JSON.stringify([entry.slice("dist/".length), bytes.length]) + "\n").update(bytes);
  }
  if (content.digest("hex") !== content_hash) throw new Error("RELEASE_VERIFY_FAILED: content_hash mismatch");
  for (const edge of routes.from) if (edge.kind === "script" && !hashed.includes(`dist/migrations/${edge.script}.mjs`))
    throw new Error(`MIGRATION_SCRIPT_MISSING: ${edge.script}`);
  return { version: version as string, runtime, content_hash: content_hash as string, upgrade: routes, provenance };
}

export function runChild(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, log: number, timeout: number) {
  return new Promise<void>((resolve, reject) => {
    const child = platform.spawnDetached(command, args, { cwd, env, stdio: ["ignore", log, log] });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) { try { platform.signalProcessGroup(child.pid, "SIGKILL"); } catch { /* child already exited */ } }
    }, timeout);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (!timedOut && code === 0) resolve();
      else reject(new Error(timedOut ? "Child process timed out" : `Child exited (${code})`));
    });
  });
}

export const unpublishedReleasePrefix = ".publishing-";

// Caller holds the store lock through installation and publication.
export async function installSelf(root: string, source: string, packageName: string,
  options: { executable?: string; origin?: string;
    offline?: boolean; approve?: (meta: Awaited<ReturnType<typeof copyAndVerify>>, candidateRoot: string) => void } = {}): Promise<ReleaseMarker> {
  const runtime = path.join(root, "runtime");
  privateDirectory(path.join(runtime, "staging"), true);
  privateDirectory(path.join(runtime, "logs"), true);
  const stage = fs.mkdtempSync(path.join(runtime, "staging/install-"));
  const pkg = path.join(stage, "pkg");
  const deps = path.join(stage, "deps");
  const executable = options.executable ?? process.execPath;
  const logPath = path.join(runtime, "logs", `install-${randomUUID()}.log`);
  let log: number | undefined;
  let unpublished: string | undefined;
  try {
    fs.mkdirSync(pkg, { mode: platform.privateDirectoryMode });
    let meta: Awaited<ReturnType<typeof copyAndVerify>>;
    try { meta = await copyAndVerify(source, pkg, packageName); }
    catch (error) {
      if (error instanceof Error && /^(?:RELEASE_VERIFY_FAILED:|MIGRATION_SCRIPT_MISSING:|STATE_SCHEMA_UNSUPPORTED$)/.test(error.message)) throw error;
      throw new Error("RELEASE_VERIFY_FAILED: could not read a complete installed package", { cause: error });
    }
    options.approve?.(meta, pkg);
    if (meta.runtime.state_schema !== 1) throw new Error("STATE_SCHEMA_UNSUPPORTED");
    const stat = nodeStat(executable);
    const { abi, version: nodeVersion } = probeNodeIdentity(executable);
    const id = platform.releaseId(meta.version, meta.content_hash, abi);
    const final = path.join(runtime, "releases", id);
    if (pathExists(final)) {
      const existing = readRelease(final, root);
      if (existing.content_hash !== meta.content_hash ||
          !fs.readFileSync(path.join(final, "runtime/runtime-lock.json")).equals(fs.readFileSync(path.join(pkg, "runtime/runtime-lock.json"))))
        throw new Error("RELEASE_VERIFY_FAILED: duplicate release ID with different contents or dependencies");
      checkPinnedNode(existing.node);
      return existing;
    }
    const marker: ReleaseMarker = { version: meta.version, runtime: meta.runtime, content_hash: meta.content_hash, id, data_root: root, source: options.origin ?? "self", verified_at: new Date().toISOString(),
      node: { exec_path: executable, abi, stat } };
    log = fs.openSync(logPath, "wx", platform.privateFileMode);
    const started = Date.now();
    const phase = (name: string) => fs.writeSync(log!, JSON.stringify({ install_phase: name, elapsed_ms: Date.now() - started }) + "\n");
    fs.mkdirSync(deps, { mode: platform.privateDirectoryMode });
    fs.copyFileSync(path.join(pkg, "runtime/runtime-package.json"), path.join(deps, "package.json"));
    fs.copyFileSync(path.join(pkg, "runtime/runtime-lock.json"), path.join(deps, "package-lock.json"));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(JAXON_|NODE_OPTIONS$|NODE_PATH$)/.test(key)));
    Object.assign(env, temporaryEnvironment(), { PATH: `${path.dirname(executable)}${path.delimiter}${env.PATH ?? platform.systemPath}`, npm_config_global: "false" });
    let config;
    try { config = readJson(path.join(root, "config.json"))?.update; }
    catch { /* configuration validation belongs to discovery */ }
    const offline = options.offline === true || config?.catalog?.kind === "file" ||
      Object.entries(env).some(([key, value]) => key.toLowerCase() === "npm_config_offline" && /^(?:true|1)$/i.test(value ?? ""));
    if (offline) env.npm_config_offline = "true";
    const npm = (args: string[]) => runChild(...npmInvocation(["--prefix", deps, "--global=false", "--workspaces=false", ...(offline ? ["--offline"] : []), ...args], env, executable), deps, env, log!, 90_000);
    const loadPty = () => runChild(executable, ["-e", `require('${platform.ptyPackage}')`], deps, env, log!, 10_000);
    try { await npm(["ci", "--package-lock-only=false", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--no-update-notifier", "--prefer-offline"]); }
    catch { throw new Error(`RELEASE_INSTALL_FAILED: npm ci (see ${logPath})`); }
    phase("dependencies_installed");
    let installer: typeof import("./release/install-runtime.ts");
    const runtimeLock = path.join(pkg, "runtime/runtime-lock.json");
    const verificationFailure = (error: unknown): never => {
      fs.writeSync(log!, `Dependency verification failed: ${error instanceof Error ? error.message : String(error)}\n`);
      throw new Error(`RELEASE_INSTALL_FAILED: dependency_verify_failed (see ${logPath})`, { cause: error });
    };
    try {
      installer = await import("./release/install-runtime.ts");
      // Check before loading/building any native code, then again in its final layout.
      installer.verifyInstalled(deps, runtimeLock, meta.runtime);
    } catch (error) { return verificationFailure(error); }
    phase("dependencies_verified");
    let native: NativeBuild = { pkg: installer.nativePackage, headers_source: "prebuilt", node_version: nodeVersion };
    try { await loadPty(); }
    catch {
      try {
        const rebuild = installer.nativeRebuild({ executable, version: nodeVersion, cwd: deps, stage, installEnv: env,
          policy: process.env.JAXON_NATIVE_HEADERS ?? config?.native_headers, offline });
        native = rebuild.native;
        fs.writeSync(log, `${JSON.stringify({ native })}\n`);
        await runChild(...npmInvocation(rebuild.args, rebuild.env, executable), deps, rebuild.env, log, 90_000);
        await loadPty();
      } catch (error) {
        const detail = error instanceof Error && error.message === "headers_unavailable" ? "; detail: headers_unavailable" : "";
        fs.writeSync(log, `native_build_failed${detail}\n`);
        throw new Error(`RELEASE_INSTALL_FAILED: native_build_failed${detail}; node-pty may need matching Node headers, Python, make and a C++ compiler (see ${logPath})`, { cause: error });
      }
    }
    if (native.headers_source === "prebuilt") fs.writeSync(log, `${JSON.stringify({ native })}\n`);
    marker.native = native;
    phase("native_loaded");
    fs.renameSync(path.join(deps, "node_modules"), path.join(pkg, "node_modules"));
    try {
      installer.verifyInstalled(pkg, runtimeLock, meta.runtime);
      platform.prepareNativeRuntime?.(pkg);
    } catch (error) { return verificationFailure(error); }
    try {
      await runChild(executable, [path.join(pkg, "dist/index.js"), "--self-test"], pkg,
        { ...platform.runtimeEnv?.(), ...temporaryEnvironment(), PATH: `${path.dirname(executable)}${path.delimiter}${platform.systemPath}`, HOME: stage, JAXON_PREFLIGHT: "1" }, log, 60_000);
    } catch { throw new Error(`RELEASE_VERIFY_FAILED: preflight_failed (see ${logPath})`); }
    phase("preflight_verified");
    if (!sameStat(stat, nodeStat(executable))) throw new Error("NODE_RUNTIME_CHANGED: Node changed during installation");
    fs.writeFileSync(path.join(pkg, ".jaxon-release.json"), JSON.stringify(marker) + "\n", { flag: "wx", mode: platform.privateFileMode });
    // Linux requires a moved directory to be writable when its parent changes.
    // Move into a non-release sibling first; seal it before publishing the ID.
    const incoming = path.join(path.dirname(final), `${unpublishedReleasePrefix}${randomUUID()}`);
    fs.renameSync(pkg, incoming);
    unpublished = incoming;
    platform.publishSealedRelease(incoming, final);
    phase("release_published");
    unpublished = undefined;
    return marker;
  } finally {
    if (log !== undefined) fs.closeSync(log);
    if (unpublished && pathExists(unpublished)) {
      platform.unsealReadOnly(unpublished);
      fs.rmSync(unpublished, { force: true, recursive: true });
    }
    if (pathExists(pkg)) platform.unsealReadOnly(pkg);
    fs.rmSync(stage, { force: true, recursive: true });
  }
}

async function bootstrap(root: string, codeRoot: string, name: string) {
  const unlockStore = await acquireRootLock(root, "store", 120_000);
  try {
    const current = readCurrent(root);
    if (current) return current;
    let unlockHost;
    try { unlockHost = await acquireRootLock(root, "host", 0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "LOCK_BUSY") throw error;
      throw new Error("RUNTIME_STORE_CORRUPT: the daemon is running; current was not changed");
    }
    try {
      let active;
      try { active = readOpening(root); }
      catch (cause) { throw new Error("CRASH_LOOP_NEEDS_ROLLBACK: SERVICE_OPENING_RESTORE_BACKUP", { cause }); }
      if (active?.opening.release) throw new Error("CRASH_LOOP_NEEDS_ROLLBACK: SERVICE_OPENING_RESTORE_BACKUP");
      if (pathExists(path.join(root, "runtime/pending.json"))) throw new Error("RUNTIME_STORE_CORRUPT: incomplete handoff; current was not changed");
      const marker = await installSelf(root, codeRoot, name);
      writeCurrent(root, { release: marker.id, previous: null, committed_at: new Date().toISOString() });
      const result = readCurrent(root);
      if (!result) throw new Error("RUNTIME_STORE_CORRUPT: installed release cannot be opened");
      return result;
    } finally { await unlockHost(); }
  } finally { await unlockStore(); }
}

export function isEntry(moduleUrl: string) {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(moduleUrl)); }
  catch { return false; }
}

async function launch() {
  const context = codeContext(import.meta.url);
  if (context.mode !== "installed") { await import("./index.ts"); return; }
  const args = process.argv.slice(2);
  // Help is local and must not bootstrap a release, acquire a lease, or start a daemon.
  if (isHelp(args)) { process.stdout.write(CLI_HELP); return; }
  if (args[0] === "console" && isHelp(args.slice(1))) { process.stdout.write(CONSOLE_HELP); return; }
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 19))
    throw new Error("Node.js 22.19.0 or newer is required");
  if (args[0] === "upgrade") {
    if (args.includes("--restore-state")) throw new Error("STATE_RESTORE_UNAVAILABLE");
    if (args.includes("--allow-runtime-change")) throw new Error("RUNTIME_MAINTENANCE_UNAVAILABLE");
    if (args.includes("--repair-node") && !args.includes("--accept-no-rollback")) throw new Error("ROLLBACK_UNAVAILABLE_REQUIRES_CONSENT");
  }
  const dataRoot = projectPath(platform.dataRoot());
  const version = (args[0] === "--version" || args[0] === "version") && (args.length === 1 || args.length === 2 && args[1] === "--json");
  validateDataRoot(dataRoot, context.pkg.name, false);
  const current = readCurrent(dataRoot);
  if (version) {
    const m = current?.marker;
    const result = { launcher: context.pkg.version, release: m?.id ?? null, version: m?.version ?? null, previous: current?.current.previous ?? null,
      runtime: m?.runtime ?? null, node: m?.node ?? null, mode: "npm", data_root: dataRoot };
    console.log(args[1] === "--json" ? JSON.stringify(result) : `launcher ${result.launcher} · runtime ${result.release ?? "none"} · mode npm · data ${dataRoot}`);
    return;
  }
  if (!current) {
    const schema = diskSchema(dataRoot);
    if (schema !== 1) throw new Error(`STATE_SCHEMA_UNSUPPORTED: data schema ${String(schema)}; code schema 1`);
    validateDataRoot(dataRoot, context.pkg.name, true);
  }
  if (!current) await bootstrap(dataRoot, context.codeRoot, context.pkg.name);
  const leaseDir = path.join(dataRoot, "runtime/leases");
  const starttime = platform.launcherStarttime();
  const leaseName = path.join(leaseDir, `${process.pid}-${starttime}.json`);
  privateDirectory(leaseDir, true);
  function pinCurrent() {
    const selected = readCurrent(dataRoot);
    if (!selected) throw new Error("RUNTIME_STORE_CORRUPT");
    const temporary = leaseName + `.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ release: selected.marker.id, pid: process.pid, starttime }),
        { flag: "wx", mode: platform.privateFileMode });
      fs.renameSync(temporary, leaseName);
    } finally { fs.rmSync(temporary, { force: true }); }
    return selected;
  }
  let selected: ReturnType<typeof pinCurrent>;
  try {
    if (!args.length) {
      // Select only a still-current release after publishing the lease. The collector
      // reads current and scans leases under store; never start a stale selection
      // made before it could observe this lease.
      for (;;) {
        selected = pinCurrent();
        if (readCurrent(dataRoot)?.marker.id === selected.marker.id) break;
      }
    } else {
      const unlock = await acquireRootLock(dataRoot, "store", 120_000);
      try { selected = pinCurrent(); }
      finally { await unlock(); }
    }
  } catch (error) {
    fs.rmSync(leaseName, { force: true });
    throw error;
  }
  const cleanupLease = () => { fs.rmSync(leaseName, { force: true }); };
  process.once("exit", cleanupLease);
  const env: NodeJS.ProcessEnv = { ...process.env, JAXON_RELEASE_ROOT: dataRoot, JAXON_OFFER_NODE: process.execPath };
  for (const key of ["JAXON_PREFLIGHT", "JAXON_DAEMON_PREFLIGHT", "JAXON_HANDOFF_ID", "JAXON_BOOT_ID", "JAXON_OFFER_PACKAGE", "NODE_OPTIONS", "NODE_PATH"]) delete env[key];
  if (compareVersions(context.pkg.version, selected.marker.version) > 0) env.JAXON_OFFER_PACKAGE = context.codeRoot;
  try {
    process.exitCode = await platform.runForeground(process.execPath, [path.join(selected.releaseRoot, "dist/index.js"), ...args], env);
  } finally {
    cleanupLease();
    process.off("exit", cleanupLease);
  }
}

// Do not await here: the source launcher dynamically imports index, which imports this module.
if (isEntry(import.meta.url)) void launch().catch((error) => {
  console.error(`jaxon-agents: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
