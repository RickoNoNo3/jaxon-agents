import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { installSelf } from "../launcher.ts";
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
  const { stdout } = await run("npm", ["--global=false", "--workspaces=false", "--ignore-scripts", "--fetch-retries=0", ...args],
    { cwd, env, timeout, maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export async function installArchive(root: string, packageName: string, source: { tarball: string } | { version: string },
  options: Parameters<typeof installSelf>[3]) {
  const staging = file(root, "staging");
  fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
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
    const tar = (args: string[]) => run("tar", args, { cwd: dir, timeout: 15_000, maxBuffer: 8 * 1024 * 1024,
      env: { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" } });
    const list = async (option: string) => (await tar([option, archive, "--quoting-style=escape"])).stdout.trimEnd().split("\n");
    const names = await list("-tzf");
    const entries = await list("-tvzf");
    if (names.length !== entries.length || names.length !== new Set(names).size ||
        names.some(n => !/^package\/[0-9A-Za-z_@+./ -]+$/.test(n) || n.split("/").some(s => !s || s === "." || s === "..")) ||
        entries.some(e => !e.startsWith("-"))) throw new Error("RELEASE_VERIFY_FAILED: unsafe archive entries");
    await tar(["-xzf", archive, "--no-same-owner", "--no-same-permissions", "--delay-directory-restore"]);
    return await installSelf(root, path.join(dir, "package"), packageName, { ...options, origin: "tarball" in source ? "tarball" : "registry" });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
