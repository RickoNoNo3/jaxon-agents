import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Platform } from "./index.ts";

const afterComm = (stat: string) => stat.slice(stat.lastIndexOf(")") + 2);
const pidDirectory = (pid: number) => `/proc/${pid}`;
const systemRoot = "/";

export const linux: Platform = {
  tag: "linux",
  systemRoot,
  processIdentity(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 1) return null;
    try {
      if (fs.statSync(pidDirectory(pid)).uid !== process.getuid?.()) return null;
      const fields = afterComm(fs.readFileSync(`${pidDirectory(pid)}/stat`, "utf8")).trim().split(/\s+/);
      return fields[0] !== "Z" && fields[0] !== "X" && /^\d+$/.test(fields[19] ?? "") ? { pid, starttime: fields[19] } : null;
    } catch { return null; }
  },
  launcherStarttime() {
    const starttime = afterComm(fs.readFileSync("/proc/self/stat", "utf8")).split(/\s+/)[19];
    if (!/^\d+$/.test(starttime ?? "")) throw new Error("Could not establish launcher release lease");
    return starttime;
  },
  processIds() {
    return fs.readdirSync("/proc").filter(name => /^\d+$/.test(name)).map(Number);
  },
  processEnvironmentHas(pid, entry) {
    return fs.readFileSync(`${pidDirectory(pid)}/environ`, "utf8").split("\0").includes(entry);
  },
  processArgs(pid) {
    return fs.readFileSync(`${pidDirectory(pid)}/cmdline`, "utf8").split("\0");
  },
  dataRoot() {
    return path.resolve(process.env.JAXON_HOME ||
      path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local/share"), "jaxon-agents"));
  },
  *otherUserHomes() {
    for (const line of fs.readFileSync("/etc/passwd", "utf8").split("\n")) {
      const [, , uid, , , home] = line.split(":");
      if (Number(uid) === process.getuid?.() || !home?.startsWith(systemRoot) || home === systemRoot) continue;
      yield home;
    }
  },
  createPrivateDirectory(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  },
  assertPrivateDirectory(dir) {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
      throw new Error("DATA_ROOT_INVALID: expected a private directory owned by the current user");
  },
  spawnDetached: (command, args, options) => spawn(command, args, { ...options, detached: true }),
  signalProcess: (pid, signal) => { process.kill(pid, signal); },
  signalProcessGroup: (pid, signal) => { process.kill(-pid, signal); },
  releaseId: (version, content, abi) => `${version}-${content.slice(0, 12)}-linux-${process.arch}-abi${abi}`,
  isReleaseId: (id: unknown): id is string => typeof id === "string" && id.length < 200 && /^[0-9][0-9A-Za-z.+-]*-linux-[a-z0-9]+-abi[0-9]+$/.test(id),
};
