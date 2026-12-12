import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { acquireRootLock, readJson } from "../launcher.ts";
import { checkStateSchema, CODE_ROOT, DATA_ROOT, PACKAGE } from "../root.ts";
import { openingGeneration, previousSourceVersion, restoreOpeningBackup } from "./opening-generation.ts";
import { discardOpeningStaging, fsyncPath } from "./opening-state.ts";

const exec = promisify(execFile);
const git = async (...args: string[]) => (await exec("git", ["-c", "core.hooksPath=/dev/null", "-C", CODE_ROOT, ...args], {
  timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
})).stdout.trim();

export async function rollbackSource() {
  const unlock = await acquireRootLock(DATA_ROOT, "host", 0);
  try {
    checkStateSchema();
    const version = PACKAGE.version;
    if (openingGeneration(DATA_ROOT, version).kind !== "legacy") throw restoreOpeningBackup();
    const previous = previousSourceVersion(version);
    if (!previous || fs.realpathSync(await git("rev-parse", "--show-toplevel")) !== CODE_ROOT)
      throw new Error("NO_PREVIOUS_RELEASE");
    const original = await git("rev-parse", "HEAD");
    const branch = await git("branch", "--show-current");
    let target;
    try { target = await git("rev-parse", "--verify", `refs/tags/v${previous}^{commit}`); }
    catch (cause) { throw new Error("NO_PREVIOUS_RELEASE", { cause }); }
    const assertClean = async () => {
      if (await git("status", "--porcelain", "--untracked-files=no")) throw new Error("SOURCE_WORKTREE_DIRTY");
    };
    await assertClean();
    const runtime = path.join(DATA_ROOT, "runtime");
    fs.mkdirSync(runtime, { recursive: true, mode: 0o700 });
    const temporary = fs.mkdtempSync(path.join(runtime, ".source-rollback-"));
    const checkout = path.join(temporary, "checkout");
    const backup = path.join(temporary, "dist");
    const dist = path.join(CODE_ROOT, "dist");
    let switched = false;
    let installed = false;
    let keepTemporary = false;
    try {
      await git("worktree", "add", "--detach", checkout, target);
      const pkg = readJson(path.join(checkout, "package.json"));
      if (pkg.name !== PACKAGE.name || pkg.version !== previous) throw new Error("NO_PREVIOUS_RELEASE");
      const dependencies = (root: string) => Object.entries(readJson(path.join(root, "package-lock.json")).packages).filter(([name]) => name !== "");
      if (JSON.stringify(dependencies(CODE_ROOT)) !== JSON.stringify(dependencies(checkout))) throw new Error("SOURCE_ROLLBACK_DEPENDENCIES_CHANGED");
      fs.symlinkSync(path.join(CODE_ROOT, "node_modules"), path.join(checkout, "node_modules"), "dir");
      const env = { ...process.env };
      delete env.NODE_OPTIONS;
      delete env.NODE_PATH;
      await exec(process.execPath, ["scripts/build.mjs"], { cwd: checkout, env, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
      const prepared = path.join(checkout, "dist");
      if (readJson(path.join(prepared, "RELEASE_META.json")).version !== previous) throw new Error("SOURCE_ROLLBACK_BUILD_INVALID");
      await assertClean();
      if (original !== await git("rev-parse", "HEAD") || branch !== await git("branch", "--show-current")) throw new Error("SOURCE_WORKTREE_CHANGED");
      if (openingGeneration(DATA_ROOT, version).kind !== "legacy") throw restoreOpeningBackup();
      discardOpeningStaging(DATA_ROOT);
      await git("switch", "--detach", "--no-overwrite-ignore", target);
      switched = true;
      fs.renameSync(dist, backup);
      fs.renameSync(prepared, dist);
      installed = true;
      fsyncPath(CODE_ROOT);
      return previous;
    } catch (error) {
      try {
        if (switched) {
          if (installed) fs.renameSync(dist, path.join(checkout, "dist"));
          if (fs.existsSync(backup)) fs.renameSync(backup, dist);
          if (branch) await git("switch", "--no-overwrite-ignore", branch);
          else await git("switch", "--detach", "--no-overwrite-ignore", original);
        }
      } catch {
        keepTemporary = true;
      }
      throw error;
    } finally {
      if (!keepTemporary) {
        if (fs.existsSync(checkout)) await git("worktree", "remove", "--force", checkout).catch(() => { keepTemporary = true; });
        if (!keepTemporary) fs.rmSync(temporary, { recursive: true, force: true });
      }
    }
  } finally { await unlock(); }
}
