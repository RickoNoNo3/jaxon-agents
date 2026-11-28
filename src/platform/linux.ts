import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as net from "node:net";
import * as fs from "node:fs";
import * as os from "node:os";
import { createRequire } from "node:module";
import * as path from "node:path";
import type { Platform } from "./index.ts";

const afterComm = (stat: string) => stat.slice(stat.lastIndexOf(")") + 2);
const pidDirectory = (pid: number) => `/proc/${pid}`;
const systemRoot = "/";
const privateDirectoryMode = 0o700;
const privateFileMode = 0o600;

function setWritable(dir: string, writable: boolean) {
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink()) return; // dependency bins link to files within node_modules
  if (writable) fs.chmodSync(dir, stat.mode | 0o200);
  if (stat.isDirectory()) for (const name of fs.readdirSync(dir)) setWritable(path.join(dir, name), writable);
  if (!writable) fs.chmodSync(dir, stat.mode & ~0o222);
}

const shellEscape = (arg: string) => `'${arg.replace(/'/g, `'\\''`)}'`;

export function probePosixPty(root: string, command: string, args: string[], systemPath: string, extraEnv?: Record<string, string>) {
  const require = createRequire(path.join(root, "package.json"));
  if (!require.resolve(linux.ptyPackage).startsWith(path.join(root, "node_modules") + path.sep))
    throw new Error("PTY native binding is outside the staged release");
  const pty = require(linux.ptyPackage);
  return new Promise<void>((resolve, reject) => {
    const terminal = pty.spawn(command, args, { cwd: root, env: { ...extraEnv, PATH: systemPath, TERM: "xterm" } });
    const timer = setTimeout(() => {
      try { terminal.kill("SIGKILL"); } catch { /* already closed */ }
      reject(new Error("PTY preflight timed out"));
    }, 5_000);
    terminal.onExit(({ exitCode }: { exitCode: number }) => {
      clearTimeout(timer);
      if (exitCode === 0) resolve();
      else reject(new Error(`PTY preflight exited ${exitCode}`));
    });
  });
}

export const linux: Platform & Required<Pick<Platform, "processEnvironmentHas">> = {
  tag: "linux",
  systemPath: "/usr/bin:/bin",
  npmCommand: "npm",
  tarCommand: "tar",
  tarListOptions: ["--quoting-style=escape"],
  tarExtractOptions: ["--no-same-owner", "--no-same-permissions", "--delay-directory-restore"],
  ptyPackage: "node-pty",
  probePty: root => probePosixPty(root, "/bin/true", [], linux.systemPath),
  runtimeLibc: () => (process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header?.glibcVersionRuntime ? "glibc" : undefined,
  hasGui: () => Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY),
  openUrl(url) {
    try {
      const child = linux.spawnDetached("xdg-open", [url], { stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
    } catch { /* browser launch is best effort */ }
  },
  piShellEnvironment(home) {
    const basePath = [path.dirname(process.execPath), path.join(home, ".local", "bin"), "/usr/local/bin", linux.systemPath].join(path.delimiter);
    return { PATH: process.env.PATH ? basePath + path.delimiter + process.env.PATH : basePath, SHELL: "/bin/bash" };
  },
  shellExec: args => "exec " + args.map(shellEscape).join(" "),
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
  processEnvironmentHas(pid, entry) {
    return fs.readFileSync(`${pidDirectory(pid)}/environ`, "utf8").split("\0").includes(entry);
  },
  // For abort diagnostics only: inspect an exact marker on live, same-user processes.
  processesWithEnvironmentEntry(entry) {
    return fs.readdirSync("/proc").flatMap(name => {
      if (!/^\d+$/.test(name)) return [];
      const identity = linux.processIdentity(Number(name));
      if (!identity) return [];
      try {
        return linux.processEnvironmentHas(identity.pid, entry) &&
          linux.processIdentity(identity.pid)?.starttime === identity.starttime ? [identity] : [];
      } catch { return []; }
    });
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
  async instanceLock(root, name, timeoutMs, { discardConnections, referenced = false }, endpoint) {
    const address = endpoint ?? "\0jaxon-agents:" + createHash("sha256").update(`${root}:${name}`).digest("hex");
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const server = discardConnections ? net.createServer(connection => connection.destroy()) : net.createServer();
      try {
        await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address, resolve));
        if (!referenced) server.unref();
        return server;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "EADDRINUSE" || Date.now() >= deadline) throw error;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
  },
  ipcEndpoint(dataRoot, state, release) {
    const localSock = path.join(state, "daemon.sock");
    if (Buffer.byteLength(localSock) <= 100) return localSock;
    const id = createHash("sha256").update(dataRoot).digest("hex").slice(0, 16);
    const runtimeDir = process.env.XDG_RUNTIME_DIR;
    if (!release) return runtimeDir ? path.join(runtimeDir, "jaxon-agents", `${id}.sock`) : localSock;
    if (runtimeDir && path.isAbsolute(runtimeDir)) {
      const socket = path.join(runtimeDir, "jaxon-agents", `${id}.sock`);
      const root = fs.lstatSync(runtimeDir, { throwIfNoEntry: false });
      const parent = fs.lstatSync(path.dirname(socket), { throwIfNoEntry: false });
      const isPrivate = (stat: fs.Stats | undefined) => stat?.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077);
      if (Buffer.byteLength(socket) <= 100 && isPrivate(root) && (!parent || isPrivate(parent))) return socket;
    }
    throw new Error("DATA_ROOT_INVALID: socket path too long; use a shorter JAXON_HOME or a private XDG_RUNTIME_DIR");
  },
  prepareIpc(endpoint, secureParent) {
    if (secureParent) {
      linux.createPrivateDirectory(path.dirname(endpoint));
      fs.chmodSync(path.dirname(endpoint), privateDirectoryMode);
    }
    fs.rmSync(endpoint, { force: true });
  },
  createIpcServer: onConnection => net.createServer(onConnection),
  connectIpc: endpoint => net.createConnection(endpoint),
  listenIpc(server, socketPath) {
    return new Promise((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      server.once("error", onError);
      server.listen(socketPath, () => {
        server.off("error", onError);
        resolve();
      });
    });
  },
  privateDirectoryMode,
  privateFileMode,
  isOwnedNonWritableFile: stat => stat.isFile() && stat.uid === process.getuid?.() && !(stat.mode & 0o022),
  copyPermissions: (dest, stat) => fs.chmodSync(dest, stat.mode & 0o777),
  makePrivateFile: file => fs.chmodSync(file, privateFileMode),
  makeExecutable: file => fs.chmodSync(file, 0o755),
  sealReadOnly: dir => setWritable(dir, false),
  unsealReadOnly: dir => setWritable(dir, true),
  publishSealedRelease(incoming, final) {
    setWritable(incoming, false);
    fs.renameSync(incoming, final);
  },
  createPrivateDirectory(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: privateDirectoryMode });
  },
  assertPrivateDirectory(dir) {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
      throw new Error("DATA_ROOT_INVALID: expected a private directory owned by the current user");
  },
  spawnDetached: (command, args, options) => spawn(command, args, { ...options, detached: true }),
  signalProcess: (pid, signal) => { process.kill(pid, signal); },
  async runForeground(command, args, env) {
    const child = spawn(command, args, { stdio: "inherit", env });
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const handlers = signals.map(signal => () => { child.kill(signal); });
    signals.forEach((signal, i) => process.on(signal, handlers[i]));
    try {
      return await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => resolve(code ?? (signal ? 128 + os.constants.signals[signal] : 1)));
      });
    } finally {
      signals.forEach((signal, i) => process.off(signal, handlers[i]));
    }
  },
  reexecSelf(entry, env) {
    if (process.execve) process.execve(process.execPath, [process.execPath, entry], env);
  },
  signalProcessGroup: (pid, signal) => { process.kill(-pid, signal); },
  releaseId: (version, content, abi) => `${version}-${content.slice(0, 12)}-linux-${process.arch}-abi${abi}`,
  isReleaseId: (id: unknown): id is string => typeof id === "string" && id.length < 200 && /^[0-9][0-9A-Za-z.+-]*-linux-[a-z0-9]+-abi[0-9]+$/.test(id),
};
