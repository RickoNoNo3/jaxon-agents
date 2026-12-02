import { spawnSync } from "node:child_process";
import { platform } from "../src/platform/index.ts";
import { scratchDirectory, temporaryEnvironment } from "../src/platform/temporary.ts";
import { npmInvocation } from "../src/platform/commands.ts";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { git, gitEnv, provenance, sourceUpgrade, validateVersions } from "./release-version.mjs";
import { wireUpgrade } from "../src/upgrade/graph.ts";

const checkout = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const roots = ["dist", "examples", "runtime"];
const docs = ["README.md", "README.agent.md", "README.zh.md", "LICENSE"];

const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function run(bin, args, cwd, capture = false, env = process.env) {
  const proc = spawnSync(bin, args, { cwd, env: { ...env, ...temporaryEnvironment(),
    GIT_CEILING_DIRECTORIES: gitEnv.GIT_CEILING_DIRECTORIES }, stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit", maxBuffer: 16 * 1024 * 1024 });
  if (proc.error || proc.status !== 0) throw new Error(`${bin} ${args[0]} failed`, { cause: proc.error });
  return proc.stdout;
}

function args(argv) {
  const flags = new Map();
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!["--out", "--ref", "--worktree"].includes(key) || flags.has(key)) throw new Error(`Invalid option ${key}`);
    const value = key === "--worktree" ? true : argv[++i];
    if (!value || (typeof value === "string" && value.startsWith("--"))) throw new Error(`Missing value for ${key}`);
    flags.set(key, value);
  }
  if (!flags.has("--out") || (flags.has("--worktree") && flags.has("--ref")))
    throw new Error("Usage: node scripts/pack-candidate.mjs --out <dir> [--ref <git-ref> | --worktree]");
  return flags;
}

function outputDirectory(requested) {
  let parent = path.resolve(requested);
  const missing = [];
  while (!fs.existsSync(parent)) {
    missing.unshift(path.basename(parent));
    parent = path.dirname(parent);
  }
  const physicalParent = fs.realpathSync(parent);
  const out = path.join(physicalParent, ...missing);
  const relative = path.relative(fs.realpathSync(checkout), out);
  const withinCheckout = !(relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative));
  const components = out.split(path.sep).map(part => platform.tag === "win32" ? part.toLowerCase() : part);
  if (withinCheckout || components.includes("node_modules") || components.includes(".git"))
    throw new Error("Output must be outside node_modules and git worktrees");
  fs.mkdirSync(out, { recursive: true, mode: platform.privateDirectoryMode });
  return out;
}

function walk(base, prefix) {
  const entry = fs.lstatSync(path.join(base, prefix));
  if (entry.isFile()) return [prefix];
  if (!entry.isDirectory()) throw new Error(`Unsupported file type: ${prefix}`);
  return fs.readdirSync(path.join(base, prefix)).flatMap((name) => walk(base, `${prefix}/${name}`));
}

function exportTree(dir, flags, commit) {
  if (!flags.has("--worktree")) {
    const archive = path.join(dir, ".git-export.tar");
    run("git", ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "archive", "--format=tar", `--output=${archive}`, commit], checkout, false, gitEnv);
    run(platform.tarCommand, ["-xf", archive], dir);
    fs.unlinkSync(archive);
    return;
  }
  const tracked = run("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], checkout, true, gitEnv);
  for (const name of new Set(tracked.toString().split("\0").filter(Boolean))) {
    const input = path.join(checkout, name);
    let stat;
    try { stat = fs.lstatSync(input); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
    if (!stat.isFile() || fs.realpathSync(input) !== path.join(fs.realpathSync(checkout), name)) throw new Error(`Cannot export non-regular file: ${name}`);
    const dest = path.join(dir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(input, dest, fs.constants.COPYFILE_EXCL);
  }
}

function allowed(name) {
  const components = name.split("/");
  if (components.some((segment) => !segment || segment === "." || segment === ".." ||
      /^(?:node_modules|auth\.json|mcp-auth\.json|PLAN\.md|\.env.*|\.dist-.*|.*\.log)$/i.test(segment))) return false;
  return name === "package.json" || docs.includes(name) || (components.length > 1 && roots.includes(components[0]));
}

function audit(dir, names, originalLockHash) {
  const patterns = [/\/home\//, /Nextcloud/i, /\b(?:conn|ses|pst|stn|ins|inst)_[0-9a-f]{8,}\b/i,
    /\b[a-p]{32}\b/, /\bsk-[A-Za-z0-9]{8,}/, /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/];
  try {
    for (const line of (process.env.JAXON_AUDIT_EXTRA_PATTERNS ?? "").split("\n").filter(Boolean)) patterns.push(new RegExp(line));
  } catch { throw new Error("Invalid extra audit pattern"); }
  for (const name of names) {
    if (!allowed(name)) throw new Error("Candidate contains a file outside the publication allowlist");
    if (patterns.some((pattern) => pattern.test(name) || pattern.test(fs.readFileSync(path.join(dir, name), "utf8"))))
      throw new Error("Candidate contains a disallowed disclosure pattern");
  }
  const manifest = json(path.join(dir, "package.json"));
  if (["scripts", "dependencies", "devDependencies", "optionalDependencies", "bundleDependencies", "bundledDependencies", "peerDependencies"].some((key) => key in manifest))
    throw new Error("Candidate is not a zero-dependency package");
  if (!names.includes(manifest.bin["jaxon-agents"]) || !fs.readFileSync(path.join(dir, manifest.bin["jaxon-agents"]), "utf8").startsWith("#!/usr/bin/env node\n"))
    throw new Error("Missing executable launcher");
  const lockPath = path.join(dir, "runtime/runtime-lock.json");
  if (digest(fs.readFileSync(lockPath)) !== originalLockHash) throw new Error("Runtime lock differs from exported lock");
  const { packages } = json(lockPath);
  for (const entry of Object.values(packages)) {
    if (entry.link || (entry.resolved && !/^https?:\/\//i.test(entry.resolved))) throw new Error("Runtime lock refers to a non-registry dependency");
  }
  const runtime = manifest.jaxon.runtime;
  if (runtime.pi !== packages["node_modules/@earendil-works/pi-coding-agent"]?.version || runtime.pty !== packages["node_modules/node-pty"]?.version)
    throw new Error("Runtime metadata differs from exported lock");
  return runtime;
}

function pack() {
  const flags = args(process.argv.slice(2));
  const out = outputDirectory(flags.get("--out"));
  const dir = scratchDirectory("pack");
  try { packExport(flags, out, dir); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function packExport(flags, out, dir) {
  const source = provenance(flags);
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (epoch !== undefined && !/^\d+$/.test(epoch)) throw new Error("Invalid SOURCE_DATE_EPOCH");
  const builtAt = new Date(Number(epoch ?? git(["show", "-s", "--format=%ct", source.commit]).trim()) * 1000).toISOString();
  exportTree(dir, flags, source.commit);
  const manifestFile = path.join(dir, "package.json");
  const lock = fs.readFileSync(path.join(dir, "package-lock.json"));
  const manifest = json(manifestFile);
  const version = validateVersions(manifest, JSON.parse(lock));
  const upgrade = sourceUpgrade(manifest);
  run(...npmInvocation(["ci", "--include=dev", "--ignore-scripts", "--no-audit", "--no-fund"]), dir);
  // The source build keeps its local timestamp/ID semantics. Normalize only
  // exported package bytes, before creating the publication manifest.
  run(...npmInvocation(["run", "build"]), dir);
  const stampPath = path.join(dir, "dist/BUILD_INFO.json");
  const { content_hash } = json(stampPath);
  writeJson(stampPath, { build_id: `pkg-${content_hash.slice(0, 16)}`, built_at: builtAt, content_hash });
  fs.mkdirSync(path.join(dir, "runtime"));
  writeJson(path.join(dir, "runtime/runtime-package.json"), {
    name: manifest.name, version: manifest.version, private: true,
    dependencies: manifest.dependencies, devDependencies: manifest.devDependencies,
  });
  fs.writeFileSync(path.join(dir, "runtime/runtime-lock.json"), lock);
  writeJson(path.join(dir, "runtime/provenance.json"), { version, ...source });
  const { name, description, bin, os, engines, license, repository, type } = manifest;
  const { runtime } = json(path.join(dir, "dist/RELEASE_META.json"));
  writeJson(manifestFile, { name, version, description, type, bin, os, engines, license, repository,
    files: [...roots.map((root) => `${root}/`), ...docs], jaxon: { packaged: true, runtime, upgrade: wireUpgrade(upgrade) }, publishConfig: { access: "public" } });
  const included = ["package.json", ...roots, ...docs.filter((name) => fs.existsSync(path.join(dir, name)))];
  const names = included.flatMap((name) => walk(dir, name)).sort();
  audit(dir, names, digest(lock));
  const integrityFile = "dist/PACKAGE_MANIFEST.json";
  writeJson(path.join(dir, integrityFile), Object.fromEntries(names.map((name) => [name, digest(fs.readFileSync(path.join(dir, name)))])));
  const expected = [...names, integrityFile].sort();
  const packed = JSON.parse(run(...npmInvocation(["pack", "--ignore-scripts", "--json", "--pack-destination", dir]), dir, true).toString())[0];
  const tarball = path.join(dir, path.basename(packed.filename));
  const listing = run(platform.tarCommand, ["-tzf", tarball], dir, true).toString().trimEnd().split(/\r?\n/).sort();
  if (JSON.stringify(listing) !== JSON.stringify(expected.map((name) => `package/${name}`)))
    throw new Error("Tarball does not match candidate manifest");
  const bytes = fs.readFileSync(tarball);
  const extracted = fs.mkdtempSync(path.join(dir, ".verify-pack-"));
  try {
    run(platform.tarCommand, ["-xzf", tarball], extracted);
    for (const name of expected) {
      if (digest(fs.readFileSync(path.join(extracted, "package", name))) !== digest(fs.readFileSync(path.join(dir, name))))
        throw new Error("Published bytes differ from candidate manifest");
    }
  } finally { fs.rmSync(extracted, { recursive: true, force: true }); }
  const filename = path.basename(tarball);
  fs.copyFileSync(tarball, path.join(out, filename), fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(path.join(out, "pack-report.json"), JSON.stringify({
    filename, size: bytes.length, integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    version, kind: source.kind, provenance: { version, ...source }, runtime, upgrade, files: expected, runtime_lock_hash: digest(lock), license_pending: !names.includes("LICENSE"),
  }, null, 2) + "\n", { flag: "wx" });
  console.log(path.join(out, filename));
}

try { pack(); } catch (error) { console.error(`pack-candidate: ${error.message}`); process.exitCode = 1; }
