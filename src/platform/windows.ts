import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { linux } from "./linux.ts";
import type { Platform, ProcessIdentity } from "./index.ts";

const systemRoot = process.env.SystemRoot || "C:\\Windows";
const system32 = path.join(systemRoot, "System32");
const shell = path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe");
const systemPath = [system32, systemRoot, path.dirname(shell)].join(path.delimiter);
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
const encoded = (script: string) => Buffer.from(script, "utf16le").toString("base64");
const psQuote = (arg: string) => "'" + arg.replaceAll("'", "''") + "'";
const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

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
  // Bootstrap the cache with a protected DACL before compiling or executing any cached image.
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$dir = ${psQuote(dir)}
$file = ${psQuote(binary)}
if (![IO.Directory]::Exists($dir)) {
  $acl = New-Object Security.AccessControl.DirectorySecurity
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($who in @($sid.Value, 'S-1-5-18', 'S-1-5-32-544')) {
    $s = [Security.Principal.SecurityIdentifier]::new($who)
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($s, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
  }
  [IO.Directory]::CreateDirectory($dir, $acl) | Out-Null
}
function Check-Private($path) {
  if (([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse point in native helper cache' }
  $acl = if ([IO.Directory]::Exists($path)) { [IO.Directory]::GetAccessControl($path) } else { [IO.File]::GetAccessControl($path) }
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) { throw 'Unexpected native helper owner' }
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($sid.Value, 'S-1-5-18', 'S-1-5-32-544')) {
      throw 'Unexpected access to native helper cache'
    }
  }
}
Check-Private $dir
if (![IO.File]::Exists($file)) {
  $out = Join-Path $dir ([Guid]::NewGuid().ToString() + '.exe')
  try {
    $cc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    & $cc /nologo /optimize+ /r:System.Management.dll ('/out:' + $out) ${psQuote(source)}
    if ($LASTEXITCODE -ne 0) { throw 'Could not compile Windows native helper' }
    $binaryAcl = [IO.File]::GetAccessControl($out)
    $binaryAcl.SetOwner($sid)
    [IO.File]::SetAccessControl($out, $binaryAcl)
    try { [IO.File]::Move($out, $file) } catch { if (![IO.File]::Exists($file)) { throw } }
  } finally { if ([IO.File]::Exists($out)) { [IO.File]::Delete($out) } }
}
Check-Private $file`;
  const result = spawnSync(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded(script)], {
    windowsHide: true, encoding: "utf8", timeout: 30_000,
  });
  if (result.error || result.status !== 0) throw new Error("PLATFORM_PREREQUISITE: Windows native helper: " + (result.stdout + "\n" + result.stderr).trim(), { cause: result.error });
  return helper = binary;
}

function native(operation: string, ...args: string[]) {
  return invokeNative([operation, ...args]);
}
function invokeNative(args: string[], input?: string) {
  const operation = args[0];
  const timeout = ["seal", "unseal", "check-unlocked"].includes(operation) ? 120_000 : 15_000;
  const result = spawnSync(nativeHelper(), args, { input, windowsHide: true, encoding: "utf8", timeout });
  if (result.status === 0) return result.stdout;
  if (result.status === 1) return null;
  throw Object.assign(new Error(`Windows ${operation} failed: ${result.stderr?.trim() || result.error?.message || result.status}`), { code: result.status === 3 ? "EBUSY" : errorCode(result.error) });
}

const privateError = (message: string, cause?: unknown) => new Error(`DATA_ROOT_INVALID: ${message}`, { cause });
function inspect(filename: string, kind: "dir" | "file" | "secret" | "sealed") {
  return native("inspect", filename, kind) !== null;
}
function mkdir(dir: string) {
  if (!fs.existsSync(dir)) native("mkdir", dir);
}
function tokenFile(state: string) { return path.join(state, "ipc-token"); }
function validateState(state: string) {
  if (!fs.lstatSync(state).isDirectory() || !samePath(state, fs.realpathSync.native(state)) || !inspect(state, "dir"))
    throw privateError("unsafe IPC state directory");
}
function issueToken(state: string) {
  mkdir(state);
  validateState(state);
  const token = randomBytes(32).toString("hex");
  const filename = tokenFile(state);
  const temp = filename + "." + randomBytes(12).toString("hex");
  try {
    invokeNative(["secret", temp], token);
    fs.renameSync(temp, filename);
    return token;
  } finally { fs.rmSync(temp, { force: true }); }
}
function readToken(state: string) {
  validateState(state);
  const filename = tokenFile(state);
  if (!inspect(filename, "secret")) throw privateError("unsafe IPC token file");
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
  otherUserHomes: () => (native("homes") ?? "").split(/\r?\n/).filter(Boolean),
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
      if (!entry.isDirectory() || !inspect(dir, "dir")) throw new Error("Unsafe directory or ACL");
    } catch (error) {
      if (errorCode(error) === "ENOENT") throw error;
      throw privateError("expected an owned private directory", error);
    }
  },
  isOwnedNonWritableFile: (stat, filename) => stat.isFile() && !!filename && inspect(filename, "file"),
  copyPermissions() { /* Destination inherits its private directory ACL. */ },
  makePrivateFile: file => { native("protect-file", file); },
  makeExecutable() { /* Node reads its JavaScript entry points as data. */ },
  sealReadOnly: dir => { native("seal", dir); },
  unsealReadOnly: dir => { native("unseal", dir); },
  isSealedRelease: dir => inspect(dir, "sealed"),
  publishSealedRelease(incoming, final) {
    fs.renameSync(incoming, final);
    try { windows.sealReadOnly(final); }
    catch (error) {
      windows.unsealReadOnly(final);
      fs.renameSync(final, incoming);
      throw error;
    }
  },
  removeCollectedDirectory(dir) {
    try {
      if (!fs.existsSync(dir)) return;
      native("check-unlocked", dir);
      windows.unsealReadOnly(dir);
      fs.rmSync(dir, { recursive: true, force: true });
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
