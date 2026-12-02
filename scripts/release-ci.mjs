import { spawnSync } from "node:child_process";
import { wireUpgrade } from "../src/upgrade/graph.ts";
import { platform } from "../src/platform/index.ts";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { scratchDirectory, temporaryEnvironment } from "../src/platform/temporary.ts";
import * as path from "node:path";
import { appVersion, compare, isPre } from "../src/upgrade/semver.ts";
import { root, git, json, commitOf, tagInfo, tagRef } from "./release-version.mjs";
import { npmInfo, outputs, tarballName } from "./ci-publish-check.mjs";

const local = name => path.join(root, name);
export const distTag = version => isPre(version) ? "next" : "latest";

export function ciGate(check, tag, requestedDistTag) {
  if (typeof tag !== "string" || !tag.startsWith("v")) throw new Error("Expected an annotated v<version> tag");
  const version = appVersion(tag.slice(1));
  const commit = tagInfo(tag, version);
  const { pkg } = check({ ref: tagRef(tag), strict: true, build: false });
  const branch = git(["symbolic-ref", "refs/remotes/origin/HEAD"]).trim();
  if (git(["merge-base", "--is-ancestor", commit, branch], true) === null) throw new Error("Release tag is not on the default branch");
  const repo = process.env.GITHUB_REPOSITORY;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? "") || pkg.repository?.url !== `https://github.com/${repo}`)
    throw new Error("Release repository.url does not match GITHUB_REPOSITORY");
  const dist_tag = distTag(version);
  if (requestedDistTag !== undefined && requestedDistTag !== dist_tag) throw new Error("Incorrect dist-tag for this version");
  return { commit, version, name: pkg.name, dist_tag, tag };
}

function run(bin, argv, cwd, inherit = false) {
  const proc = spawnSync(bin, argv, { cwd, env: { ...process.env, ...temporaryEnvironment() }, encoding: "utf8", stdio: inherit ? "inherit" : ["ignore", "pipe", "inherit"],
    maxBuffer: 4 * 1024 * 1024, timeout: 30 * 60_000 });
  if (proc.error || proc.status !== 0) throw new Error(`${bin} ${argv[0]} failed`, { cause: proc.error });
  return proc.stdout;
}

export async function ciBuild(check, verify, out) {
  const eventRef = process.env.GITHUB_REF ?? "";
  const isTag = /^refs\/tags\/v[0-9]/.test(eventRef);
  const requested = process.env.JAXON_CI_REF;
  const dry = process.env.GITHUB_EVENT_NAME === "workflow_dispatch" && (process.env.JAXON_CI_DRY_RUN !== "false" ||
    !isTag || !!requested && requested !== eventRef && requested !== eventRef.slice(10));
  if (!isTag && !dry) throw new Error("Publishing requires an actual GitHub tag ref");
  const tag = isTag ? eventRef.slice(10) : null;
  let ref = "HEAD", kind = "candidate";
  if (tag) {
    appVersion(tag.slice(1));
    git(["fetch", "--force", "origin", `${tagRef(tag)}:${tagRef(tag)}`]);
    if (commitOf(tagRef(tag)) !== commitOf("HEAD")) throw new Error("Refreshed tag no longer identifies the workflow checkout");
    ciGate(check, tag);
    ref = tagRef(tag); kind = "release";
  }
  run(process.execPath, [local("scripts/pack-candidate.mjs"), "--out", out, "--ref", ref], root, true);
  const report = json(path.join(out, "pack-report.json"));
  const verified = await verify(path.join(out, report.filename), ref, kind);
  const artifact = path.join(out, "artifact");
  fs.mkdirSync(artifact, { mode: platform.privateDirectoryMode });
  for (const file of [report.filename, "pack-report.json"]) fs.copyFileSync(path.join(out, file), path.join(artifact, file), fs.constants.COPYFILE_EXCL);
  fs.copyFileSync(local("scripts/ci-publish-check.mjs"), path.join(artifact, "ci-publish-check.mjs"), fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(path.join(artifact, "verify.json"), JSON.stringify(verified, null, 2) + "\n", { flag: "wx" });
  outputs({ name: verified.name, version: verified.version, dist_tag: verified.dist_tag ?? distTag(verified.version),
    dry_run: String(dry), tag: tag ?? "", tgz: path.join(artifact, report.filename), artifact });
}

function fetchNpm(name, version, dir) {
  const info = npmInfo(name, version, dir);
  if (!info) return null;
  const filename = tarballName(name, version);
  const candidate = JSON.parse(run(platform.npmCommand, ["pack", `${name}@${version}`, "--ignore-scripts", "--json", "--pack-destination", dir], dir));
  if (candidate?.[0]?.filename !== filename) throw new Error("npm pack returned an unexpected filename");
  return { ...info, tgz: path.join(dir, filename) };
}
async function npmBytes(verify, name, tag, dir, baseline) {
  const version = appVersion(tag.slice(1));
  const remote = fetchNpm(name, version, dir);
  if (!remote) return null;
  try {
    const result = await verify(remote.tgz, tag);
    if (result.integrity !== remote.integrity || result.payload !== baseline.payload)
      throw new Error("Registry bytes do not match the verified tag payload or integrity");
    return { ...result, deprecated: remote.deprecated, tgz: remote.tgz };
  } catch (error) { throw new Error(`REGISTRY_BYTES_MISMATCH_TAG: ${tag}: ${error.message}`); }
}
function summary(message) {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + "\n");
  else console.error(message);
}
export async function mirror(check, verify, tag, dir, artifact) {
  const gate = ciGate(check, tag);
  const baseline = json(path.join(artifact, "verify.json"));
  if (baseline.kind !== "release" || baseline.commit !== gate.commit || baseline.name !== gate.name || baseline.version !== gate.version ||
      baseline.tag !== gate.tag) throw new Error("Build artifact is for a different tag");
  fs.mkdirSync(dir, { mode: platform.privateDirectoryMode });
  const pkg = await npmBytes(verify, gate.name, tag, dir, baseline);
  if (!pkg) { outputs({ mirrored: "false" }); summary("The release is not on npm; rerun after the manual first release."); return; }
  const { tgz, ...verified } = pkg;
  const report = path.join(dir, "pack-report.json"), sums = path.join(dir, "SHA512SUMS");
  const packed = json(path.join(artifact, "pack-report.json"));
  fs.writeFileSync(report, JSON.stringify({ ...packed, ...verified, size: fs.statSync(tgz).size, source: "npm" }, null, 2) + "\n");
  fs.writeFileSync(sums, Buffer.from(pkg.integrity.slice(7), "base64").toString("hex") + "  " + path.basename(tgz) + "\n");
  if (pkg.integrity !== baseline.integrity) summary("This version was published by another channel; its npm bytes passed verification.");
  outputs({ mirrored: "true", tgz, report, sums, prerelease: String(isPre(pkg.version)) });
}
export async function registryCatalog(check, verify, out) {
  const name = json(local("package.json")).name;
  const releases = [];
  for (const tag of git(["for-each-ref", "--format=%(objecttype) %(refname:strip=2)", "refs/tags/v*"]).trim().split("\n")
    .filter(line => line.startsWith("tag v")).map(line => line.slice(4))) {
    const dir = scratchDirectory("registry-catalog");
    try {
      const version = appVersion(tag.slice(1));
      tagInfo(tag, version);
      if (process.env.GITHUB_ACTIONS === "true") ciGate(check, tag);
      if (!npmInfo(name, version, dir)) continue;
      const reference = path.join(dir, "reference");
      run(process.execPath, [local("scripts/pack-candidate.mjs"), "--out", reference, "--ref", tagRef(tag)], root, true);
      const baseline = await verify(path.join(reference, tarballName(name, version)), tag);
      const result = await npmBytes(verify, name, tag, dir, baseline);
      if (result) releases.push({ version, integrity: result.integrity, npm: `${name}@${version}`, runtime: result.runtime,
        upgrade: wireUpgrade(result.upgrade), deprecated: result.deprecated });
    } catch (error) { summary(`Catalog omitted ${tag}: ${error.message}`); }
    finally { fs.rmSync(dir, { force: true, recursive: true }); }
  }
  const data = JSON.stringify({ format: "jaxon-upgrade-catalog/1", package: name, generated_at: new Date().toISOString(),
    source_commit: commitOf("HEAD"), releases: releases.sort((a, b) => compare(a.version, b.version)) }, null, 2) + "\n";
  if (Buffer.byteLength(data) > 1024 * 1024) throw new Error("Catalog exceeds the client size limit");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, data, { mode: platform.privateFileMode, flag: "wx" });
  fs.writeFileSync(`${out}.sha512`, createHash("sha512").update(data).digest("hex") + "  " + path.basename(out) + "\n", { flag: "wx" });
}
