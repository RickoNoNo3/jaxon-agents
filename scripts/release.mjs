import * as fs from "node:fs";
import { platform } from "../src/platform/index.ts";
import { scratchDirectory } from "../src/platform/temporary.ts";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { decision, tarballName, verdictExit } from "./ci-publish-check.mjs";
import { ciBuild, ciGate, distTag, mirror, registryCatalog } from "./release-ci.mjs";
import { appVersion, compare, isPre, parseVersion } from "../src/upgrade/semver.ts";
import { canonical, edges, plan, wireUpgrade } from "../src/upgrade/graph.ts";
import { fileCatalog, httpsCatalog, npmCatalog } from "../src/upgrade/catalog.ts";
import { extractArchive, integrityOf } from "../src/release/download.ts";
import { copyAndVerify } from "../src/launcher.ts";
import { root, git, json, commitOf, tagInfo, tagRef, packageFiles, sourceUpgrade, dataAt, validateVersions, runtimeFromLock as lockRuntime } from "./release-version.mjs";

const local = name => path.join(root, name);
const get = (file, commit) => commit ? dataAt(commit, file) : json(local(file));
const shell = text => `'${text.replaceAll("'", "'\\''")}'`;
const versionTag = version => `v${version}`;
function args(argv, schema) {
  const flags = new Map(), positional = [];
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith("-")) { positional.push(key); continue; }
    if (!Object.hasOwn(schema, key) || flags.has(key)) throw new Error(`Invalid option ${key}`);
    const value = schema[key] ? argv[++i] : true;
    if (!value || (typeof value === "string" && value.startsWith("--"))) throw new Error(`Missing value for ${key}`);
    flags.set(key, value);
  }
  return { flags, positional };
}
function expect(list, count) { if (list.length !== count) throw new Error("Unexpected positional arguments"); }
function tagAt(ref, version) {
  const tag = ref.replace(/^refs\/tags\//, "");
  if (git(["check-ref-format", tagRef(tag)], true) !== null && git(["cat-file", "-t", tagRef(tag)], true)) return tagInfo(tag, version);
  return commitOf(ref);
}
function releases() {
  return git(["for-each-ref", "--format=%(objecttype) %(refname:short)", "refs/tags/v*"]).trim().split("\n").flatMap(line => {
    if (!line.startsWith("tag v")) return [];
    const tag = line.slice(4);
    let version;
    try { version = appVersion(tag.slice(1)); } catch { return []; }
    const commit = tagInfo(tag, version);
    const pkg = dataAt(commit, "package.json"), lock = dataAt(commit, "package-lock.json");
    const upgrade = pkg.jaxon === undefined ? { format: 1, from: [] } : sourceUpgrade(pkg);
    return [{ version, runtime: lockRuntime(lock), upgrade }];
  }).sort((a, b) => compare(a.version, b.version));
}
function scanVersions(commit) {
  const pattern = '["\x27`][0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?["\x27`]';
  const found = spawnSync("git", ["grep", "-l", "-E", pattern, ...(commit ? [commit] : []), "--", "src", "templates"],
    { cwd: root, encoding: "utf8" });
  if (found.error || (found.status !== 0 && found.status !== 1)) throw new Error("Could not check for embedded version literals");
  if (found.status === 0) throw new Error(`Hard-coded version literal in ${found.stdout.trim().replaceAll("\n", ", ")}`);
}
function check({ ref, strict = false, build = true } = {}) {
  const commit = ref ? commitOf(ref) : undefined;
  const pkg = get("package.json", commit), lock = get("package-lock.json", commit);
  const version = validateVersions(pkg, lock);
  if (ref && tagAt(ref, version) !== commit) throw new Error("Ambiguous release ref; use refs/tags/v<version>");
  const upgrade = sourceUpgrade(pkg);
  scanVersions(commit);
  const warnings = [];
  if (build) {
    let built;
    try { built = json(local("dist/RELEASE_META.json")); } catch { /* unbuilt */ }
    if (built?.version !== version || canonical(built?.upgrade) !== canonical(wireUpgrade(upgrade)) || canonical(built?.runtime) !== canonical(lockRuntime(lock)))
      warnings.push("dist is unbuilt or stale; rebuild before use");
  }
  const older = releases();
  const previous = older.filter(r => !isPre(r.version) && compare(r.version, version) < 0).at(-1);
  if (previous && plan({ releases: [...older.filter(r => r.version !== version), { version, runtime: lockRuntime(lock), upgrade }] },
      previous, version).blocked_reason) warnings.push(`No upgrade path from previous stable ${previous.version} to ${version}`);
  if (strict && warnings.length) throw new Error(warnings.join("; "));
  for (const warning of warnings) console.error(`Warning: ${warning}`);
  return { version, pkg, lock };
}
function clean() {
  if (git(["rev-parse", "--show-toplevel"]).trim() !== fs.realpathSync(root)) throw new Error("Run this command from a source checkout");
  if (!git(["symbolic-ref", "-q", "HEAD"], true)) throw new Error("Release changes require an attached branch");
  if (git(["status", "--porcelain=v1", "--untracked-files=all"]).trim()) throw new Error("Release changes require a clean worktree and index");
}
function bumpVersion(old, step, preid) {
  if (!["major", "minor", "patch", "premajor", "preminor", "prepatch", "prerelease"].includes(step)) return appVersion(step);
  const { core, pre } = parseVersion(old);
  if (!/^[A-Za-z][0-9A-Za-z-]*$/.test(preid)) throw new Error("Invalid prerelease identifier");
  const label = step.replace(/^pre/, "");
  if (step === "prerelease") {
    if (!pre.length) core[2]++;
    return `${core.join(".")}-${preid}.${pre[0] === preid ? BigInt(pre[1]) + 1n : 0n}`;
  }
  const i = ["major", "minor", "patch"].indexOf(label);
  if (step.startsWith("pre") || !pre.length || core.slice(i + 1).some(n => n !== 0n)) core[i]++;
  for (let j = i + 1; j < core.length; j++) core[j] = 0n;
  return `${core.join(".")}${step.startsWith("pre") ? `-${preid}.0` : ""}`;
}
function derive(old, version, text, file) {
  let remaining = file === "package.json" ? 1 : 2;
  const result = text.replace(/("version"\s*:\s*)"([^"\\]*)"/g, (match, prefix, value) =>
    remaining > 0 && value === old ? (remaining--, `${prefix}${JSON.stringify(version)}`) : match);
  const expected = JSON.parse(text);
  expected.version = version;
  if (file !== "package.json") expected.packages[""].version = version;
  if (remaining || canonical(expected) !== canonical(JSON.parse(result))) throw new Error(`Cannot update only the version fields in ${file}`);
  return result;
}
function writeGroup(files) {
  const temps = files.map(entry => ({ ...entry, temp: `${entry.name}.${randomUUID()}.tmp`, swapped: false }));
  try {
    for (const entry of temps) fs.writeFileSync(entry.temp, entry.next, { flag: "wx", mode: entry.mode });
    for (const entry of temps) { fs.renameSync(entry.temp, entry.name); entry.swapped = true; }
  } catch (error) {
    for (const entry of temps.filter(e => e.swapped)) {
      fs.writeFileSync(entry.temp, entry.original, { flag: "wx", mode: entry.mode });
      fs.renameSync(entry.temp, entry.name);
    }
    throw error;
  } finally { for (const entry of temps) fs.rmSync(entry.temp, { force: true }); }
}
function bump(step, flags) {
  clean();
  if (flags.has("--tag") && !flags.has("--commit")) throw new Error("--tag requires --commit");
  const { version: old, pkg } = check();
  const version = appVersion(bumpVersion(old, step, flags.get("--preid") ?? parseVersion(old).pre[0] ?? "rc"));
  if (compare(version, old) <= 0) throw new Error("Version must increase");
  noTag(version);
  if (flags.has("--check-registry")) {
    const found = spawnSync(platform.npmCommand, ["view", `${pkg.name}@${version}`, "version", "--json"], { cwd: root, encoding: "utf8", timeout: 25_000 });
    if (!found.error && found.status === 0) throw new Error("Version is already present in the registry");
    let code;
    try { code = JSON.parse(found.stdout).error?.code; } catch { /* not a valid registry reply */ }
    if (code !== "E404") throw new Error("Could not confirm version availability");
  }
  try {
    const { pid, mode } = json(local("state/daemon.json"));
    if (mode !== "npm" && Number.isInteger(pid) && pid > 1) {
      platform.signalProcess(pid, 0);
      console.error("Warning: changing the lock may trigger the live source daemon's normal quiet restart");
    }
  } catch { /* no live daemon detected */ }
  const files = packageFiles.map(file => {
    const name = local(file), original = fs.readFileSync(name, "utf8");
    return { name, original, mode: fs.statSync(name).mode & 0o777, next: derive(old, version, original, file) };
  });
  validateVersions(...files.map(entry => JSON.parse(entry.next)));
  writeGroup(files);
  try { check(); } catch (error) { writeGroup(files.map(e => ({ ...e, next: e.original, original: e.next }))); throw error; }
  if (flags.has("--commit")) git(["commit", "-m", `release: v${version}`, "--", ...packageFiles]);
  if (flags.has("--tag")) annotate(version);
  console.log(`Application version: ${version}\nNext: ${flags.has("--tag") ? `node scripts/release.mjs pack --out <dir> --ref v${version}` : `commit both manifests and run node scripts/release.mjs tag`}`);
}
function noTag(version) {
  if (git(["show-ref", "--verify", "--quiet", tagRef(versionTag(version))], true) !== null) throw new Error("Release tag already exists");
}
function annotate(version) {
  noTag(version);
  git(["tag", "-a", versionTag(version), "-m", `Release v${version}`, "HEAD"]);
}
function abort() {
  const changed = git(["status", "--porcelain=v1", "--untracked-files=all"]).trimEnd().split("\n").sort();
  const old = dataAt("HEAD", "package.json").version;
  const now = validateVersions(...packageFiles.map(file => get(file)));
  if (changed.join("\n") === " M package-lock.json\n M package.json" && compare(now, old) > 0 && packageFiles.every(file =>
    fs.readFileSync(local(file), "utf8") === derive(old, now, git(["show", `HEAD:${file}`]), file))) {
    git(["restore", "--worktree", "--", ...packageFiles]);
    console.log(`Restored ${old}`);
  } else {
    console.log(`No isolated uncommitted bump to restore. For unpublished local changes only, inspect git tag -d v${now} and git reset before using them. Never reuse a pushed tag or published npm version; bump again.`);
  }
}
async function verify(input, ref, kind = "release") {
  const archive = path.resolve(input);
  const work = scratchDirectory("release-verify");
  try {
    if (!fs.statSync(archive).isFile()) throw new Error("Expected a tarball file");
    const copy = path.join(work, "candidate.tgz");
    fs.copyFileSync(archive, copy, fs.constants.COPYFILE_EXCL);
    const extracted = await extractArchive(copy, work);
    const pkg = json(path.join(extracted, "package.json"));
    const name = get("package.json").name;
    const verified = path.join(work, "verified");
    fs.mkdirSync(verified);
    const meta = await copyAndVerify(extracted, verified, name);
    if (meta.provenance?.kind !== kind || meta.provenance.tree_dirty !== false || path.basename(archive) !== tarballName(name, meta.version))
      throw new Error(`Expected a ${kind} tarball`);
    const tag = ref?.replace(/^refs\/tags\//, "") ?? meta.provenance.tag;
    if (kind === "release" && meta.provenance.tag !== tag) throw new Error("Tarball tag does not match the selected tag");
    const commit = kind === "release" ? tagInfo(tag, meta.version) : commitOf(ref ?? meta.provenance.commit);
    if (commit !== meta.provenance.commit) throw new Error("Tarball provenance commit does not match the selected commit");
    const lock = git(["show", `${commit}:package-lock.json`]);
    const source = dataAt(commit, "package.json");
    if (source.name !== pkg.name || source.version !== meta.version || canonical(source.repository) !== canonical(pkg.repository) || canonical(meta.runtime) !== canonical(lockRuntime(JSON.parse(lock))) ||
        canonical(meta.upgrade) !== canonical(sourceUpgrade(source)) || fs.readFileSync(path.join(verified, "runtime/runtime-lock.json"), "utf8") !== lock)
      throw new Error("Tarball does not match the tagged runtime lock or upgrade declaration");
    const manifest = json(path.join(verified, "dist/PACKAGE_MANIFEST.json"));
    delete manifest["dist/BUILD_INFO.json"]; // Non-deterministic build stamp is still verified within each tarball.
    return { name, version: meta.version, integrity: await integrityOf(copy), runtime: meta.runtime, upgrade: meta.upgrade,
      kind, commit, tag: kind === "release" ? tag : null, dist_tag: kind === "release" ? distTag(meta.version) : null,
      payload: createHash("sha256").update(canonical(manifest)).digest("hex") };
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}
async function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  const schemas = { status: { "--json": false }, check: { "--ref": true, "--strict": false },
    bump: { "--preid": true, "--commit": false, "--tag": false, "--check-registry": false }, tag: {}, abort: {},
    pack: { "--out": true, "--ref": true, "--worktree": false }, verify: { "--ref": true, "--kind": true, "--json": false }, graph: { "--json": false },
    catalog: { "--tarballs": true, "--from-registry": false, "--out": true },
    "ci-gate": { "--tag": true, "--dist-tag": true }, "ci-publish-check": { "--tgz": true, "--name": true, "--version": true },
    "ci-build": { "--out": true }, "ci-mirror": { "--tag": true, "--out": true, "--artifact": true }, plan: { "--catalog": true, "--from": true, "--to": true, "--json": false } };
  if (!Object.hasOwn(schemas, cmd)) throw new Error(`Expected one of: ${Object.keys(schemas).join(", ")}`);
  const { flags, positional } = args(argv, schemas[cmd]);
  expect(positional, ["bump", "verify"].includes(cmd) ? 1 : 0);
  const print = value => console.log(JSON.stringify(value, null, flags.has("--json") ? 2 : 0));
  if (cmd === "ci-gate") print(ciGate(check, flags.get("--tag"), flags.get("--dist-tag")));
  else if (cmd === "ci-publish-check") {
    if (!["--tgz", "--name", "--version"].every(key => flags.has(key))) throw new Error("Expected --tgz, --name and --version");
    verdictExit(decision(flags.get("--tgz"), flags.get("--name"), flags.get("--version"), root));
  } else if (cmd === "ci-build") {
    if (!flags.has("--out")) throw new Error("Specify --out");
    await ciBuild(check, verify, path.resolve(flags.get("--out")));
  } else if (cmd === "ci-mirror") {
    if (!["--tag", "--out", "--artifact"].every(key => flags.has(key))) throw new Error("Expected --tag, --out and --artifact");
    await mirror(check, verify, flags.get("--tag"), path.resolve(flags.get("--out")), path.resolve(flags.get("--artifact")));
  } else if (cmd === "pack") {
    const result = spawnSync(process.execPath, [local("scripts/pack-candidate.mjs"), ...argv], { cwd: root, stdio: "inherit" });
    if (result.error || result.status !== 0) throw new Error("Candidate packaging failed");
  } else if (cmd === "check") check({ ref: flags.get("--ref"), strict: flags.has("--strict"), build: !flags.has("--ref") });
  else if (cmd === "bump") bump(positional[0], flags);
  else if (cmd === "tag") { clean(); annotate(check().version); }
  else if (cmd === "abort") abort();
  else if (cmd === "verify") {
    const kind = flags.get("--kind") ?? "release";
    if (!["release", "candidate"].includes(kind)) throw new Error("Expected --kind release or candidate");
    const result = await verify(positional[0], flags.get("--ref"), kind);
    if (flags.has("--json")) print(result);
    else if (kind === "candidate") console.log(`${result.integrity}\nCandidate: not publishable`);
    else console.log(`${result.integrity}\nnpm publish ${shell(positional[0])} --tag ${result.dist_tag} --access public`);
  } else if (cmd === "status") {
    const pkg = get("package.json"), lock = get("package-lock.json"), version = appVersion(pkg.version);
    let built; try { built = get("dist/RELEASE_META.json"); } catch { /* unbuilt */ }
    const tag = versionTag(version);
    const tagType = git(["cat-file", "-t", tagRef(tag)], true)?.trim();
    let commit = null; try { if (tagType) commit = commitOf(tagRef(tag)); } catch { /* not a commit */ }
    let tagMatches = null; try { if (tagType) tagMatches = tagInfo(tag, version) === commit; } catch { tagMatches = false; }
    print({ version, lock: lock.version, lock_root: lock.packages?.[""]?.version, built: built?.version ?? "unbuilt",
      tag, annotated: tagType === "tag", commit, consistent: lock.version === version && lock.packages?.[""]?.version === version && built?.version === version && tagMatches !== false });
  } else if (cmd === "graph") {
    const nodes = releases();
    print({ releases: nodes, edges: nodes.flatMap((to, i) => nodes.slice(0, i).flatMap(from => edges(from, to))) });
  } else if (cmd === "catalog") {
    if (flags.has("--from-registry")) {
      if (!flags.has("--out") || flags.has("--tarballs")) throw new Error("Specify --from-registry --out without --tarballs");
      return registryCatalog(check, verify, path.resolve(flags.get("--out")));
    }
    const dir = fs.realpathSync(path.resolve(flags.get("--tarballs") ?? ""));
    if (!flags.has("--tarballs") || !flags.has("--out")) throw new Error("Specify --tarballs and --out");
    const out = path.resolve(flags.get("--out"));
    const prefix = path.relative(fs.realpathSync(path.dirname(out)), dir);
    if (prefix.split(path.sep).includes("..")) throw new Error("Tarballs must be below the catalog directory");
    const nodes = [], seen = new Set();
    for (const leaf of fs.readdirSync(dir).filter(file => file.endsWith(".tgz")).sort()) {
      const meta = await verify(path.join(dir, leaf));
      if (seen.has(meta.version)) throw new Error("Duplicate release version");
      seen.add(meta.version);
      nodes.push({ version: meta.version, integrity: meta.integrity, runtime: meta.runtime, upgrade: wireUpgrade(meta.upgrade), tarball: path.join(prefix, leaf), deprecated: false });
    }
    if (!nodes.length) throw new Error("No official release tarballs found");
    fs.writeFileSync(out, JSON.stringify({ format: "jaxon-upgrade-catalog/1", package: get("package.json").name, generated_at: new Date().toISOString(), source_commit: commitOf("HEAD"),
      releases: nodes.sort((a, b) => compare(a.version, b.version)) }, null, 2) + "\n", { mode: platform.privateFileMode, flag: "wx" });
  } else if (cmd === "plan") {
    const requested = flags.get("--catalog");
    if (!requested) throw new Error("Specify --catalog");
    const from = appVersion(flags.get("--from")), to = appVersion(flags.get("--to")), name = get("package.json").name;
    const catalog = requested === "npm" ? await npmCatalog(name, root, to) : /^[a-z][a-z\d+.-]*:\/\//i.test(requested) ?
      await httpsCatalog(requested, name) : fileCatalog(path.resolve(requested), name);
    const current = catalog.releases.find(r => r.version === from) ?? releases().find(r => r.version === from);
    if (!current) throw new Error("Unknown source version");
    print(plan(catalog, current, to));
  }
}
try { await main(); } catch (error) { console.error(`release: ${error.message}`); process.exitCode = 1; }