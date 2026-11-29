import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { appVersion } from "../src/upgrade/semver.ts";
import { platform } from "../src/platform/index.ts";
import { fields, readUpgrade } from "../src/upgrade/graph.ts";

export const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const packageFiles = ["package.json", "package-lock.json"];
export const json = filename => JSON.parse(fs.readFileSync(filename, "utf8"));
export const gitEnv = { ...process.env };
if (platform.tag !== "win32") {
  gitEnv.GIT_CEILING_DIRECTORIES = [fs.realpathSync("/tmp"), gitEnv.GIT_CEILING_DIRECTORIES].filter(Boolean).join(path.delimiter);
}
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete gitEnv[key];
export function git(args, optional = false) {
  const result = spawnSync("git", args, { cwd: root, env: gitEnv, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.status === 0) return result.stdout;
  if (optional && !result.error) return null;
  throw new Error(`git ${args[0]} failed: ${result.error?.message ?? result.stderr.trim()}`);
}
export const dataAt = (commit, file) => JSON.parse(git(["show", `${commit}:${file}`]));
export const commitOf = ref => git(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).trim();
export const tagRef = tag => `refs/tags/${tag}`;
export function validateVersions(pkg, lock) {
  const version = appVersion(pkg.version);
  if (lock.version !== version || lock.packages?.[""]?.version !== version)
    throw new Error("package.json and both package-lock.json versions must match");
  return version;
}
export function sourceUpgrade(pkg) {
  const upgrade = readUpgrade(fields(pkg.jaxon, ["upgrade"]).upgrade, pkg.version);
  if (upgrade.from.some(edge => edge.kind === "migrate")) throw new Error("MIGRATION_UNAVAILABLE: no migrations are registered");
  return upgrade;
}
export function runtimeFromLock(lock) {
  const pi = lock.packages?.["node_modules/@earendil-works/pi-coding-agent"]?.version;
  const pty = lock.packages?.["node_modules/node-pty"]?.version;
  if (!pi || !pty) throw new Error("Runtime pins missing in lock");
  return { pi, pty, protocol: 1, state_schema: 1, resumes_pi: pi };
}
export function tagInfo(tag, version) {
  if (tag !== `v${version}` || git(["cat-file", "-t", tagRef(tag)], true)?.trim() !== "tag")
    throw new Error("Release must use a matching annotated v<version> tag");
  const commit = commitOf(tagRef(tag));
  if (validateVersions(...packageFiles.map(file => dataAt(commit, file))) !== version) throw new Error("Tag points to a different version");
  return commit;
}
export function provenance(flags) {
  const worktree = flags.has("--worktree");
  const ref = flags.get("--ref") ?? "HEAD";
  const tag = ref.startsWith("refs/tags/") ? ref.slice(10) : ref;
  const tagType = !worktree && flags.has("--ref") && git(["check-ref-format", tagRef(tag)], true) !== null ? git(["cat-file", "-t", tagRef(tag)], true) : null;
  const commit = commitOf(tagType ? tagRef(tag) : ref);
  const value = { kind: worktree ? "dev" : "candidate", commit, tag: null, tree_dirty: worktree && Boolean(git(["status", "--porcelain=v1", "--untracked-files=all"]).trim()) };
  if (tagType) {
    const version = dataAt(commit, "package.json").version;
    tagInfo(tag, version);
    return { ...value, kind: "release", tag };
  }
  return value;
}