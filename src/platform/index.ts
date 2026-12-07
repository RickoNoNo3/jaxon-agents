import type { ChildProcess, SpawnOptions } from "node:child_process";
import { writeFileSync, chmodSync, unlinkSync, existsSync, type Stats } from "node:fs";
import type { Server, Socket } from "node:net";
import { linux } from "./linux.ts";
import { darwin } from "./darwin.ts";
import { windows } from "./windows.ts";

// The bootstrap launcher imports this before runtime dependencies exist.
export interface ProcessIdentity { pid: number; starttime: string }

export interface Platform {
  readonly daemonStartupTimeoutMs?: number;
  readonly runtimePreflightTimeoutMs?: number;
  readonly tag: NodeJS.Platform;
  readonly systemRoot: string;
  processIdentity(pid: number): ProcessIdentity | null;
  launcherStarttime(): string;
  processEnvironmentHas?(pid: number, entry: string): boolean;
  signalIdentifiedProcess?(identity: ProcessIdentity, signal: "SIGTERM" | "SIGKILL"): boolean;
  processesWithEnvironmentEntry?(entry: string): ProcessIdentity[];
  processArgs(pid: number): string[];
  dataRoot(): string;
  otherUserHomes(): Iterable<string>;
  instanceLock(root: string, name: string, timeoutMs: number, options: {
    discardConnections: boolean; referenced?: boolean;
  }, address?: string): Promise<Server>;
  ipcEndpoint(root: string, state: string, release: boolean): string;
  prepareIpc(endpoint: string, secureParent: boolean): void;
  createIpcServer(onConnection: (socket: Socket) => void): Server;
  connectIpc(endpoint: string): Socket;
  listenIpc(server: Server, endpoint: string): Promise<void>;
  createPrivateDirectory(dir: string): void;
  assertPrivateDirectory(dir: string): void;
  readonly privateDirectoryMode: number;
  readonly privateFileMode: number;
  isOwnedNonWritableFile(stat: Stats): boolean;
  copyPermissions(dest: string, stat: Stats): void;
  makePrivateFile(file: string): void;
  makeExecutable(file: string): void;
  sealReadOnly(dir: string): void;
  unsealReadOnly(dir: string): void;
  publishSealedRelease(incoming: string, final: string): void;
  isSealedRelease?(dir: string): boolean;
  spawnDetached(command: string, args: string[], options: Omit<SpawnOptions, "detached">): ChildProcess;
  signalProcess(pid: number, signal: NodeJS.Signals | 0): void;
  runForeground(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<number>;
  reexecSelf(entry: string, env: NodeJS.ProcessEnv): void;
  signalProcessGroup(pid: number, signal: NodeJS.Signals): void;
  readonly systemPath: string;
  readonly npmCommand: string;
  npmInvocation?(executable: string, args: string[], env: NodeJS.ProcessEnv): [string, string[]];
  runtimeEnv?(): Record<string, string>;
  issueIpcToken?(state: string): string;
  readIpcToken?(state: string): string;
  verifyIpcToken?(token: string, actual: unknown): boolean;
  removeCollectedDirectory?(dir: string, collected: string): void;
  samePath?(left: string, right: string): boolean;
  createCredentialLink?(source: string, destination: string): void;
  createDirectoryLink?(source: string, destination: string): void;
  readonly tarCommand: string;
  readonly tarListOptions: readonly string[];
  readonly tarExtractOptions: readonly string[];
  archiveEntryKey?(entry: string): string;
  readonly ptyPackage: string;
  probePty(root: string): Promise<void>;
  prepareNativeRuntime?(root: string): void;
  handoffPreflightEnv?(): Record<string, string>;
  runtimeLibc(): string | undefined;
  hasGui(): boolean;
  openUrl(url: string): void;
  piShellEnvironment(home: string): { PATH: string; SHELL: string };
  shellExec(args: string[]): string;
  releaseId(version: string, content: string, abi: string): string;
  isReleaseId(id: unknown): id is string;
}

function unsupportedError(tag: NodeJS.Platform, operation?: PropertyKey) {
  return new Error(`PLATFORM_UNSUPPORTED: ${tag}${operation === undefined ? "" : ` does not implement ${String(operation)}`}`);
}

function unsupported(tag: NodeJS.Platform): Platform {
  return new Proxy({ tag } as Platform, {
    get(target, key) {
      if (key === "tag") return target.tag;
      throw unsupportedError(target.tag, key);
    },
  });
}

export const platform = process.platform === "linux" ? linux :
  process.platform === "darwin" ? darwin : process.platform === "win32" ? windows : unsupported(process.platform);

export function assertSupportedPlatform() {
  if (platform !== linux && platform !== darwin && platform !== windows) throw unsupportedError(platform.tag);
}

export function restoreSessionMode(file: string, mode: number) {
  if (platform.tag !== "win32") chmodSync(file, mode & 0o777);
}

export function writePrivateReadOnlyFile(file: string, bytes: Buffer) {
  writeFileSync(file, bytes, { flag: "wx", mode: platform.tag === "win32" ? platform.privateFileMode : 0o400, flush: true });
  if (platform.tag === "win32") chmodSync(file, 0o400);
}

export function discardPrivateReadOnlyFile(file: string) {
  if (!existsSync(file)) return;
  if (platform.tag === "win32") chmodSync(file, platform.privateFileMode);
  unlinkSync(file);
}
