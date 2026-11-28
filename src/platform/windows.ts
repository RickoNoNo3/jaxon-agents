import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { linux } from "./linux.ts";
import type { Platform } from "./index.ts";

const systemRoot = process.env.SystemRoot || "C:\\Windows";
const system32 = path.join(systemRoot, "System32");
const shell = path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe");
const systemPath = [system32, systemRoot, path.dirname(shell)].join(path.delimiter);
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
const encoded = (script: string) => Buffer.from(script, "utf16le").toString("base64");
const psQuote = (arg: string) => "'" + arg.replaceAll("'", "''") + "'";
const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const deleting = new Set<string>();

function runtimeEnv(): Record<string, string> {
  return Object.fromEntries(["SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA",
    "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "SystemDrive", "USERNAME", "JAXON_WINDOWS_NATIVE_HOME"]
    .flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]!]]));
}

let helper: string | undefined;
function nativeHelper() {
  if (helper) return helper;
  const source = fileURLToPath(new URL("./windows-native.cs", import.meta.url));
  const base = fs.realpathSync.native(process.env.JAXON_WINDOWS_NATIVE_HOME || process.env.LOCALAPPDATA || os.homedir());
  const dir = path.join(base, "JaXonNative");
  const binary = path.join(dir, `helper-${digest(fs.readFileSync(source)).slice(0, 24)}.exe`);
  if (fs.lstatSync(binary, { throwIfNoEntry: false })?.isFile()) return helper = binary;
  // Node does not expose process creation times or handle-based termination.
  // Keep that lifecycle support in a small helper cached under the user's profile.
  fs.mkdirSync(dir, { recursive: true });
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$dir = ${psQuote(dir)}
$file = ${psQuote(binary)}
if (![IO.File]::Exists($file)) {
  $out = Join-Path $dir ([Guid]::NewGuid().ToString() + '.exe')
  try {
    $cc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    & $cc /nologo /optimize+ /r:System.Management.dll ('/out:' + $out) ${psQuote(source)}
    if ($LASTEXITCODE -ne 0) { throw 'Could not compile Windows native helper' }
    try { [IO.File]::Move($out, $file) } catch { if (![IO.File]::Exists($file)) { throw } }
  } finally { if ([IO.File]::Exists($out)) { [IO.File]::Delete($out) } }
}`;
  const result = spawnSync(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded(script)], {
    windowsHide: true, encoding: "utf8", timeout: 30_000,
  });
  if (result.error || result.status !== 0) throw new Error("PLATFORM_PREREQUISITE: Windows native helper: " + (result.stdout + "\n" + result.stderr).trim(), { cause: result.error });
  return helper = binary;
}

function native(operation: string, ...args: string[]) {
  const result = spawnSync(nativeHelper(), [operation, ...args], { windowsHide: true, encoding: "utf8", timeout: 15_000 });
  if (result.status === 0) return result.stdout;
  if (result.status === 1) return null;
  throw Object.assign(new Error(`Windows ${operation} failed: ${result.stderr?.trim() || result.error?.message || result.status}`), { code: result.status === 3 ? "EBUSY" : errorCode(result.error) });
}

const privateError = (message: string, cause?: unknown) => new Error(`DATA_ROOT_INVALID: ${message}`, { cause });
function mkdir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}
function tokenFile(state: string) { return path.join(state, "ipc-token"); }
function validateState(state: string) {
  if (!fs.lstatSync(state).isDirectory() || !samePath(state, fs.realpathSync.native(state)))
    throw privateError("unsafe IPC state directory");
}
function issueToken(state: string) {
  mkdir(state);
  validateState(state);
  const token = randomBytes(32).toString("hex");
  const filename = tokenFile(state);
  const temp = filename + "." + randomBytes(12).toString("hex");
  try {
    fs.writeFileSync(temp, token, { flag: "wx" });
    fs.renameSync(temp, filename);
    return token;
  } finally { fs.rmSync(temp, { force: true }); }
}
function readToken(state: string) {
  validateState(state);
  const filename = tokenFile(state);
  if (!fs.lstatSync(filename).isFile()) throw privateError("unsafe IPC token file");
  const token = fs.readFileSync(filename, "utf8");
  if (!/^[a-f0-9]{64}$/.test(token)) throw privateError("invalid IPC token");
  return token;
}

function npmInvocation(executable: string, args: string[], env: NodeJS.ProcessEnv): [string, string[]] {
  const roots = [path.dirname(executable), path.dirname(process.execPath), ...(env.PATH || env.Path || "").split(path.delimiter).filter(path.isAbsolute)];
  for (const root of new Set(roots)) {
    const cli = path.join(root, "node_modules", "npm", "bin", "npm-cli.js");
    if (fs.statSync(cli, { throwIfNoEntry: false })?.isFile()) return [executable, [cli, ...args]];
  }
  throw new Error("PLATFORM_PREREQUISITE: install Node.js with npm-cli.js");
}

export const windows: Platform = {
  tag: "win32",
  daemonStartupTimeoutMs: 60_000,
  runtimePreflightTimeoutMs: 30_000,
  systemRoot: path.parse(systemRoot).root,
  systemPath,
  npmCommand: "npm.cmd",
  npmInvocation,
  runtimeEnv,
  tarCommand: path.join(system32, "tar.exe"),
  tarListOptions: [],
  tarExtractOptions: ["--no-same-owner", "--no-same-permissions"],
  archiveEntryKey(entry) {
    if (entry.split("/").some(part => /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) return "";
    return entry.toLowerCase();
  },
  ptyPackage: "node-pty",
  async probePty(root) {
    const probe = fileURLToPath(new URL("./windows-pty-probe.js", import.meta.url));
    await promisify(execFile)(process.execPath, [probe, root], { cwd: root, timeout: 12_000, windowsHide: true,
      env: { ...runtimeEnv(), PATH: systemPath } });
  },
  runtimeLibc: () => undefined,
  processIdentity(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid > 0x7fffffff) return null;
    const starttime = native("identity", String(pid))?.trim();
    return starttime && /^\d+$/.test(starttime) ? { pid, starttime } : null;
  },
  launcherStarttime() {
    const self = windows.processIdentity(process.pid);
    if (!self) throw new Error("Could not establish launcher release lease");
    return self.starttime;
  },
  processArgs: pid => native("args", String(pid))?.split("\0") ?? [],
  signalIdentifiedProcess: (identity, sig) => native("terminate", String(identity.pid), identity.starttime, sig) !== null,
  signalProcess(pid, sig) { process.kill(pid, sig); },
  signalProcessGroup(pid) {
    if (!windows.processIdentity(pid)) return;
    execFileSync(path.join(system32, "taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 5_000, stdio: "ignore" });
  },
  spawnDetached: (command, args, options) => spawn(command, args, { ...options, detached: true, windowsHide: true }),
  runForeground: linux.runForeground,
  reexecSelf() { /* The caller's new-process fallback is the Windows restart path. */ },
  dataRoot() {
    return path.resolve(process.env.JAXON_HOME || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "jaxon-agents"));
  },
  otherUserHomes() {
    return (native("homes") ?? "").split(/\r?\n/).filter(Boolean).flatMap(home => {
      try {
        fs.lstatSync(home);
        return [fs.realpathSync(home)];
      } catch (error) {
        // Windows lists protected service profiles alongside user profiles.
        // A data root is canonicalized before validation, so an inaccessible
        // ancestor already prevents selecting a root inside such a profile.
        if (["ENOENT", "EACCES", "EPERM"].includes(errorCode(error) ?? "")) return [];
        throw error;
      }
    });
  },
  ipcEndpoint: root => `\\\\.\\pipe\\jaxon-${digest(path.resolve(root).toLowerCase())}`,
  prepareIpc() { /* The kernel closes pipe instances with the last handle. */ },
  createIpcServer: linux.createIpcServer,
  connectIpc: linux.connectIpc,
  listenIpc: linux.listenIpc,
  instanceLock: (root, name, timeout, options) => linux.instanceLock(root, name, timeout, options,
    `\\\\.\\pipe\\jaxon-lock-${digest(path.resolve(root).toLowerCase() + ":" + name)}`),
  issueIpcToken: issueToken,
  readIpcToken: readToken,
  verifyIpcToken(token, actual) {
    return typeof actual === "string" && /^[a-f0-9]{64}$/.test(actual) && timingSafeEqual(Buffer.from(token), Buffer.from(actual));
  },
  privateDirectoryMode: 0o700,
  privateFileMode: 0o600,
  createPrivateDirectory: mkdir,
  assertPrivateDirectory(dir) {
    try {
      // Preserve ENOENT so optional callers (e.g. the first-boot child registry)
      // can distinguish absence from an unsafe directory.
      const entry = fs.lstatSync(dir);
      if (!entry.isDirectory()) throw new Error("Expected a regular directory");
    } catch (error) {
      if (errorCode(error) === "ENOENT") throw error;
      throw privateError("expected a regular directory", error);
    }
  },
  isOwnedNonWritableFile: stat => stat.isFile(),
  copyPermissions() { /* Files inherit access from the user-selected data directory. */ },
  makePrivateFile() { /* Windows uses the data directory's inherited access. */ },
  makeExecutable() { /* Node reads its JavaScript entry points as data. */ },
  // Windows publishes releases atomically without recursive permission changes.
  sealReadOnly() {},
  unsealReadOnly() {},
  publishSealedRelease(incoming, final) {
    fs.renameSync(incoming, final);
  },
  removeCollectedDirectory(dir, collected) {
    if (deleting.has(dir)) return;
    try {
      if (!fs.existsSync(dir)) return;
      // Isolate unleased data under the store lock; deletion must not block IPC.
      fs.renameSync(dir, collected);
      deleting.add(collected);
      void fs.promises.rm(collected, { recursive: true, force: true })
        .catch(error => console.warn("Release GC deferred until files are no longer in use:", collected, error.code))
        .finally(() => deleting.delete(collected));
    } catch (error) {
      if (!["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(errorCode(error) ?? "")) throw error;
      console.warn("Release GC deferred until files are no longer in use:", dir);
    }
  },
  samePath,
  createCredentialLink(source, destination) { fs.symlinkSync(source, destination, "file"); },
  createDirectoryLink(source, destination) { fs.symlinkSync(source, destination, "junction"); },
  piShellEnvironment() { return { PATH: [path.dirname(process.execPath), systemPath, process.env.PATH].filter(Boolean).join(path.delimiter), SHELL: shell }; },
  shellExec: args => "& " + args.map(psQuote).join(" "),
  hasGui: () => false,
  openUrl() { /* Do not infer an interactive desktop from a console session. */ },
  releaseId: (version, content, abi) => `${version}-${content.slice(0, 12)}-win32-${process.arch}-abi${abi}`,
  isReleaseId: (id: unknown): id is string => typeof id === "string" && id.length < 200 && /^[0-9][0-9A-Za-z.+-]*-win32-[a-z0-9]+-abi[0-9]+$/.test(id),
};
