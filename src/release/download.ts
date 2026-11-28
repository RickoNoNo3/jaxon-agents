import { execFile } from "node:child_process";
import { platform } from "../platform/index.ts";
import { npmInvocation } from "../platform/commands.ts";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { promisify } from "node:util";
import { copyAndVerify, installSelf } from "../launcher.ts";
import { file } from "./store.ts";

const run = promisify(execFile);
const selector = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,127}$/;
export function npmSelector(input: string) {
  if (!selector.test(input)) throw new Error("INVALID_UPGRADE_TARGET: expected a version or dist-tag");
  return input;
}

export async function npmQuery(args: string[], cwd: string, timeout = 25_000) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(JAXON_|NODE_PATH$|NODE_OPTIONS$)/.test(key)) delete env[key];
  const { stdout } = await run(...npmInvocation(["--global=false", "--workspaces=false", "--ignore-scripts", "--no-update-notifier", "--fetch-retries=0", ...args], env),
    { cwd, env, timeout, maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export async function integrityOf(name: string) {
  const hash = createHash("sha512");
  for await (const bytes of fs.createReadStream(name)) hash.update(bytes);
  return `sha512-${hash.digest("base64")}`;
}

export async function extractArchive(archive: string, dir: string) {
    const tar = (args: string[]) => run(platform.tarCommand, args, { cwd: dir, timeout: 15_000, maxBuffer: 8 * 1024 * 1024,
      env: { ...platform.runtimeEnv?.(), PATH: platform.systemPath, LANG: "C", LC_ALL: "C" } });
    const list = async (option: string) => (await tar([option, archive, ...platform.tarListOptions])).stdout.trimEnd().split(/\r?\n/);
    const names = await list("-tzf");
    const entries = await list("-tvzf");
    const keys = platform.archiveEntryKey ? names.map(platform.archiveEntryKey) : names;
    if (names.length !== entries.length || names.length !== new Set(keys).size || keys.includes("") ||
        names.some(n => !/^package\/[0-9A-Za-z_@+./ -]+$/.test(n) || n.split("/").some(s => !s || s === "." || s === "..")) ||
        entries.some(e => !e.startsWith("-"))) throw new Error("RELEASE_VERIFY_FAILED: unsafe archive entries");
    await tar(["-xzf", archive, ...platform.tarExtractOptions]);
    return path.join(dir, "package");
}

export async function inspectPackage(name: string, source: { self: string } | { tarball: string }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jaxon-package-"));
  try {
    const dest = path.join(dir, "verified");
    fs.mkdirSync(dest, { mode: platform.privateDirectoryMode });
    if ("self" in source) return { ...await copyAndVerify(source.self, dest, name), integrity: undefined };
    const copy = path.join(dir, "input.tgz");
    if (!fs.statSync(source.tarball).isFile()) throw new Error("INVALID_UPGRADE_TARGET: expected a tarball file");
    fs.copyFileSync(source.tarball, copy, fs.constants.COPYFILE_EXCL);
    const input = await extractArchive(copy, dir);
    return { ...await copyAndVerify(input, dest, name), integrity: await integrityOf(copy) };
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT" || (error as Error).message.startsWith("RELEASE_VERIFY_FAILED") || (error as { code?: string }).code === "CATALOG_INVALID")
      throw new Error("RELEASE_VERIFY_FAILED: incomplete or invalid release metadata", { cause: error });
    throw error;
  } finally { fs.rmSync(dir, { force: true, recursive: true }); }
}

export async function installArchive(root: string, packageName: string, source: ({ tarball: string } | { version: string }) & { integrity?: string },
  options: Parameters<typeof installSelf>[3]) {
  const staging = file(root, "staging");
  platform.createPrivateDirectory(staging);
  const dir = fs.mkdtempSync(path.join(staging, "archive-"));
  const archive = path.join(dir, "candidate.tgz");
  try {
    if ("tarball" in source) {
      if (!fs.statSync(source.tarball).isFile()) throw new Error("INVALID_UPGRADE_TARGET: expected a tarball file");
      fs.copyFileSync(source.tarball, archive, fs.constants.COPYFILE_EXCL);
    } else {
      const result = await npmQuery(["pack", `${packageName}@${npmSelector(source.version)}`, "--json", "--pack-destination", dir], dir, 90_000);
      const name = result?.[0]?.filename;
      if (typeof name !== "string" || path.basename(name) !== name || !name.endsWith(".tgz")) throw new Error("RELEASE_INSTALL_FAILED: npm did not return a tarball");
      fs.renameSync(path.join(dir, name), archive);
    }
    if (source.integrity && await integrityOf(archive) !== source.integrity) throw Object.assign(new Error("CATALOG_MISMATCH: tarball integrity differs"), { code: "CATALOG_MISMATCH" });
    return await installSelf(root, await extractArchive(archive, dir), packageName, { ...options, origin: "tarball" in source ? "tarball" : "registry" });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
