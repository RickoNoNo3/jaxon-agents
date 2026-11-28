import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { linux, probePosixPty } from "./linux.ts";
import type { Platform } from "./index.ts";

const code = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
const digest = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const systemPath = "/usr/bin:/bin:/usr/sbin:/sbin";

function privateCache(homeDirectory = os.homedir()) {
  const home = fs.realpathSync(homeDirectory);
  const base = path.join(home, "Library", "Caches", "jaxon-agents");
  const runtime = path.join(base, "r");
  for (const dir of [base, runtime]) {
    linux.createPrivateDirectory(dir);
    linux.assertPrivateDirectory(dir);
    if (fs.realpathSync(dir) !== dir) throw new Error("DATA_ROOT_INVALID: runtime cache path must not contain symlinks");
  }
  return runtime;
}

function endpoint(name: string) {
  const socket = path.join(privateCache(), name + ".sock");
  // Leave one byte for the terminating NUL in sockaddr_un.sun_path.
  if (Buffer.byteLength(socket) >= 104) throw new Error("DATA_ROOT_INVALID: macOS runtime socket path is too long");
  return socket;
}

let helper: string | undefined;
function nativeHelper() {
  if (helper) return helper;
  const source = fileURLToPath(new URL("./darwin-process.c", import.meta.url));
  const data = fs.readFileSync(source);
  // Handoff probes intentionally use the sealed release as HOME. Only the
  // helper cache uses the parent daemon's home; the probe's HOME stays isolated.
  const preflightHome = process.env.JAXON_DAEMON_PREFLIGHT === "1" && process.env.JAXON_HANDOFF_ID
    ? process.env.JAXON_PREFLIGHT_CACHE_HOME : undefined;
  const runtime = privateCache(preflightHome);
  const binary = path.join(runtime, `proc-${process.arch}-${digest(data).slice(0, 16)}`);
  const installed = fs.lstatSync(binary, { throwIfNoEntry: false });
  if (!installed) {
    const stage = fs.mkdtempSync(path.join(runtime, "cc-"));
    try {
      const output = path.join(stage, "proc");
      execFileSync("/usr/bin/cc", ["-O2", "-o", output, source], { timeout: 20_000, stdio: "pipe" });
      fs.chmodSync(output, 0o500);
      fs.renameSync(output, binary);
    } catch (error) {
      throw new Error("PLATFORM_PREREQUISITE: macOS process identity requires Xcode Command Line Tools (xcode-select --install)", { cause: error });
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }
  const stat = fs.lstatSync(binary);
  if (!linux.isOwnedNonWritableFile(stat) || (stat.mode & 0o777) !== 0o500)
    throw new Error("DATA_ROOT_INVALID: unsafe macOS process helper");
  return helper = binary;
}

function query(args: string[]) {
  try { return execFileSync(nativeHelper(), args, { encoding: "utf8", timeout: 2_000, stdio: ["ignore", "pipe", "pipe"] }); }
  catch (error) {
    if ((error as { status?: number }).status === 1) return null;
    throw error;
  }
}

function connectStatus(socketPath: string) {
  return new Promise<string>(resolve => {
    const socket = net.createConnection(socketPath);
    const done = (result: string) => { socket.destroy(); resolve(result); };
    socket.once("connect", () => done("live"));
    socket.once("error", error => done(code(error) ?? "unknown"));
    socket.setTimeout(300, () => done("timeout"));
  });
}

async function clearStale(socketPath: string) {
  const guard = socketPath + ".reclaim";
  try { fs.mkdirSync(guard, { mode: linux.privateDirectoryMode }); }
  catch (error) { if (code(error) === "EEXIST") return false; throw error; }
  try {
    const before = fs.lstatSync(socketPath, { throwIfNoEntry: false });
    if (!before) return true;
    if (!before.isSocket() || before.uid !== process.getuid?.()) return false;
    if (await connectStatus(socketPath) !== "ECONNREFUSED") return false;
    const after = fs.lstatSync(socketPath, { throwIfNoEntry: false });
    if (!after) return true;
    if (before.dev !== after.dev || before.ino !== after.ino) return false;
    fs.unlinkSync(socketPath);
    return true;
  } finally { fs.rmdirSync(guard); }
}

// Only these operations share POSIX semantics with Linux. Native identity,
// lock names, paths and the OS tag are provided independently below.
export const darwin: Platform = {
  tag: "darwin",
  systemRoot: path.parse(path.resolve(path.sep)).root,
  systemPath,
  npmCommand: "npm",
  tarCommand: "/usr/bin/tar",
  tarListOptions: [], // bsdtar escapes nonprinting bytes by default.
  tarExtractOptions: ["--no-same-owner", "--no-same-permissions"],
  ptyPackage: linux.ptyPackage,
  privateDirectoryMode: linux.privateDirectoryMode,
  privateFileMode: linux.privateFileMode,
  createPrivateDirectory: linux.createPrivateDirectory,
  assertPrivateDirectory: linux.assertPrivateDirectory,
  isOwnedNonWritableFile: linux.isOwnedNonWritableFile,
  copyPermissions: linux.copyPermissions,
  makePrivateFile: linux.makePrivateFile,
  makeExecutable: linux.makeExecutable,
  sealReadOnly: linux.sealReadOnly,
  unsealReadOnly: linux.unsealReadOnly,
  isSealedRelease: dir => !(fs.lstatSync(dir).mode & 0o222),
  publishSealedRelease(incoming, final) {
    // Some Darwin filesystems reject rename of a read-only directory.
    // Seal its contents first and seal the moved directory before committing current.json.
    for (const child of fs.readdirSync(incoming)) linux.sealReadOnly(path.join(incoming, child));
    const mode = fs.lstatSync(incoming).mode;
    fs.renameSync(incoming, final);
    try { fs.chmodSync(final, mode & ~0o222); }
    catch (error) {
      fs.renameSync(final, incoming);
      throw error;
    }
  },
  spawnDetached: linux.spawnDetached,
  signalProcess: linux.signalProcess,
  signalProcessGroup: linux.signalProcessGroup,
  runForeground: linux.runForeground,
  reexecSelf: linux.reexecSelf,
  createIpcServer: linux.createIpcServer,
  connectIpc: linux.connectIpc,
  listenIpc: linux.listenIpc,
  prepareIpc: linux.prepareIpc,
  shellExec: linux.shellExec,
  runtimeLibc: () => undefined,
  piShellEnvironment(home) {
    const paths = [path.dirname(process.execPath), path.join(home, ".local", "bin"), "/usr/local/bin", systemPath, process.env.PATH];
    return { PATH: paths.filter(Boolean).join(path.delimiter), SHELL: "/bin/bash" };
  },
  processIdentity(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 1) return null;
    const starttime = query(["identity", String(pid)])?.trim();
    return starttime && /^\d+$/.test(starttime) ? { pid, starttime } : null;
  },
  launcherStarttime() {
    const identity = darwin.processIdentity(process.pid);
    if (!identity) throw new Error("Could not establish launcher release lease");
    return identity.starttime;
  },
  processArgs(pid) { return query(["args", String(pid)])?.split("\0") ?? []; },
  signalIdentifiedProcess(identity, signal) {
    return query(["signal", String(identity.pid), identity.starttime, signal]) !== null;
  },
  dataRoot() {
    return path.resolve(process.env.JAXON_HOME || path.join(os.homedir(), "Library", "Application Support", "jaxon-agents"));
  },
  *otherUserHomes() {
    const username = os.userInfo().username;
    const listing = execFileSync("/usr/bin/dscl", [".", "-list", "/Users", "NFSHomeDirectory"], { encoding: "utf8", timeout: 5_000 });
    for (const line of listing.split("\n")) {
      const match = /^(\S+)\s+(.+)$/.exec(line);
      if (match && match[1] !== username && path.isAbsolute(match[2]) && match[2] !== path.sep) yield match[2];
    }
  },
  ipcEndpoint(root) { return endpoint(digest(root).slice(0, 16)); },
  async instanceLock(root, name, timeoutMs, { discardConnections, referenced }) {
    const socket = endpoint("l-" + digest(`${root}:${name}`).slice(0, 16));
    const deadline = Date.now() + timeoutMs;
    const listen = async () => {
      const server = discardConnections ? net.createServer(wire => wire.destroy()) : net.createServer();
      try { await linux.listenIpc(server, socket); }
      catch (error) {
        // Darwin can report a concurrent Unix socket bind as EEXIST.
        if (code(error) === "EEXIST") (error as NodeJS.ErrnoException).code = "EADDRINUSE";
        throw error;
      }
      if (!referenced) server.unref();
      return server;
    };
    for (;;) {
      try { return await listen(); }
      catch (error) {
        if (code(error) !== "EADDRINUSE") throw error;
        const status = await connectStatus(socket);
        if (status === "ENOENT" || (status === "ECONNREFUSED" && await clearStale(socket))) {
          try { return await listen(); }
          catch (retry) { if (code(retry) !== "EADDRINUSE") throw retry; }
        }
        if (Date.now() >= deadline) throw error;
        await sleep(50);
      }
    }
  },
  handoffPreflightEnv: () => ({ JAXON_PREFLIGHT_CACHE_HOME: os.homedir() }),
  prepareNativeRuntime(root) {
    // The pinned npm prebuilds ship spawn-helper without execute bits.
    const pkg = path.join(root, "node_modules", darwin.ptyPackage);
    for (const dir of [path.join("prebuilds", "darwin-" + process.arch), path.join("build", "Release"), path.join("build", "Debug")]) {
      const file = path.join(pkg, dir, "spawn-helper");
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!darwin.isOwnedNonWritableFile(stat) || fs.realpathSync(file) !== file)
        throw new Error("RELEASE_VERIFY_FAILED: unsafe node-pty spawn-helper");
      fs.chmodSync(file, (stat.mode & 0o777) | 0o100);
    }
  },
  probePty: root => probePosixPty(root, process.execPath, ["-e", "0"], systemPath),
  hasGui: () => Boolean(process.env.TERM_PROGRAM || process.env.DISPLAY),
  openUrl(url) {
    try {
      const child = darwin.spawnDetached("/usr/bin/open", [url], { stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
    } catch { /* browser launch is best effort */ }
  },
  releaseId: (version, content, abi) => `${version}-${content.slice(0, 12)}-darwin-${process.arch}-abi${abi}`,
  isReleaseId: (id: unknown): id is string => typeof id === "string" && id.length < 200 && /^[0-9][0-9A-Za-z.+-]*-darwin-[a-z0-9]+-abi[0-9]+$/.test(id),
};
