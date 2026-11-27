import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const versionSyntax = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[A-Za-z][A-Za-z0-9-]*\.(?:0|[1-9]\d*))?$/;
const validIntegrity = value => typeof value === "string" && /^sha512-[A-Za-z0-9+/]{86}==$/.test(value);
export const tarballName = (name, version) => `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
export const integrity = file => `sha512-${createHash("sha512").update(fs.readFileSync(file)).digest("base64")}`;

export function npmInfo(name, version, cwd) {
  if (!packageName.test(name) || !versionSyntax.test(version)) throw new Error("Invalid package or version");
  const result = spawnSync("npm", ["view", `${name}@${version}`, "version", "dist.integrity", "deprecated", "--json", "--fetch-retries=0"],
    { cwd, encoding: "utf8", timeout: 25_000, maxBuffer: 1024 * 1024 });
  if (result.error) throw new Error("npm registry query did not complete", { cause: result.error });
  let response;
  try { response = JSON.parse(result.stdout); } catch { throw new Error("npm registry did not return JSON"); }
  if (result.status !== 0) {
    if (response?.error?.code === "E404") return null;
    throw new Error("npm registry query failed");
  }
  if (response?.version !== version || !validIntegrity(response["dist.integrity"])) throw new Error("Unexpected npm registry metadata");
  return { integrity: response["dist.integrity"], deprecated: Boolean(response.deprecated) };
}

export function decision(tgz, name, version, cwd) {
  if (!packageName.test(name) || !versionSyntax.test(version) || path.basename(tgz) !== tarballName(name, version)) throw new Error("Invalid candidate identity");
  const local = integrity(tgz);
  const remote = npmInfo(name, version, cwd);
  return remote ? remote.integrity === local ? "skip_identical" : "skip_foreign" :
    process.env.JAXON_NPM_TRUSTED_PUBLISHING === "1" ? "publish" : "skip_bootstrap";
}

export function outputs(values) {
  if (!process.env.GITHUB_OUTPUT) return;
  for (const [key, value] of Object.entries(values)) {
    if (/[\r\n]/.test(value)) throw new Error("Invalid multiline workflow output");
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  }
}

export function verdictExit(verdict) {
  console.log(verdict);
  if (verdict === "skip_bootstrap") console.error("Publish the first version manually, then rerun the workflow to mirror the npm bytes.");
  process.exitCode = { publish: 0, skip_bootstrap: 10, skip_identical: 11, skip_foreign: 12 }[verdict];
}

function standalone(args) {
  if (![2, 3].includes(args.length) || args[0] !== "--artifact" || (args.length === 3 && args[2] !== "--expect-published"))
    throw new Error("Specify --artifact <directory> [--expect-published]");
  const dir = path.resolve(args[1]);
  const verified = JSON.parse(fs.readFileSync(path.join(dir, "verify.json"), "utf8"));
  const { name, version, dist_tag } = verified;
  if (verified.kind !== "release" || !packageName.test(name) || !versionSyntax.test(version) || dist_tag !== (version.includes("-") ? "next" : "latest"))
    throw new Error("Invalid publish artifact metadata");
  const tgz = path.join(dir, tarballName(name, version));
  if (integrity(tgz) !== verified.integrity) throw new Error("Artifact integrity differs from verification output");
  if (args.length === 3) {
    for (let i = 0; i < 6; i++) {
      const info = npmInfo(name, version, dir);
      if (info?.integrity === verified.integrity) return "published";
      if (info) throw new Error("npm integrity differs from the published artifact");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
    throw new Error("Published version is not visible in the registry");
  }
  const verdict = decision(tgz, name, version, dir);
  if (verdict === "publish") {
    const installed = spawnSync("npm", ["--version"], { cwd: dir, encoding: "utf8", timeout: 5_000 });
    const match = /^(\d+)\.(\d+)\.(\d+)\s*$/.exec(installed.stdout ?? "");
    const [major, minor, patch] = match ? match.slice(1).map(Number) : [0, 0, 0];
    if (installed.error || installed.status !== 0 || major < 11 || (major === 11 && (minor < 5 || (minor === 5 && patch < 1))))
      throw new Error("npm 11.5.1 or later is required for Trusted Publishing");
  }
  outputs({ name, version, dist_tag, tgz, verdict });
  return verdict;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const verdict = standalone(process.argv.slice(2)); if (verdict === "published") console.log(verdict); else verdictExit(verdict); }
  catch (error) { console.error(`ci-publish-check: ${error.message}`); process.exitCode = 1; }
}
