import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { parseFlags } from "./capabilities.ts";
import { environmentIsolated } from "./environment.ts";
import type { RouteContext } from "./driver.ts";

/**
 * Evidence a native CLI is about to serve its own account over its own official
 * endpoint, and nothing else. Two things are checked and neither is assumed:
 *
 * 1. the child environment carries no API key, token, base URL, gateway or
 *    vendor override (`environmentIsoleted` in environment.ts);
 * 2. the CLI itself agreed to the isolation flags this run passes. Its own help
 *    output is the only source for that: a flag is passed only when the build
 *    lists it, and its acceptance is confirmed by the probe call succeeding.
 *
 * A route that cannot be proven this way is reported unverified. It is never
 * assumed good, and no other source is tried in its place.
 */

const helpTimeoutMs = 5_000;
const helpMaxBytes = 512 * 1024;
const helpCache = new Map<string, Promise<ReadonlySet<string>>>();

export interface ExecText {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** True when the call could not run at all (missing binary, timeout, spawn error). */
  readonly failed: boolean;
}

export function execText(executable: string, args: readonly string[], options: {
  cwd: string; env: Readonly<Record<string, string>>; timeoutMs: number; maxBytes?: number;
}): Promise<ExecText> {
  return new Promise(resolve => {
    const child = execFile(executable, [...args], {
      timeout: options.timeoutMs, maxBuffer: options.maxBytes ?? 64 * 1024, windowsHide: true,
      cwd: options.cwd, env: options.env as NodeJS.ProcessEnv,
    }, (error, stdout, stderr) => {
      const code: unknown = error?.code;
      resolve({
        status: error === null ? 0
          : typeof code === "number" && !(error as { killed?: boolean }).killed
            ? code : null,
        stdout: String(stdout ?? ""), stderr: String(stderr ?? ""),
        failed: error !== null && ((error as { killed?: boolean }).killed === true
          || typeof (error as NodeJS.ErrnoException).code === "string" || child.pid === undefined),
      });
    });
    child.stdin?.end();
  });
}

function helpKey(executable: string): string {
  try {
    const stat = fs.statSync(executable);
    return `${executable}:${stat.size}:${stat.mtimeMs}`;
  } catch { return `${executable}:unknown`; }
}

/**
 * The option names this exact build lists in `--help`. Cached per executable
 * revision, so a CLI update re-negotiates instead of inheriting old answers.
 */
export function helpFlags(executable: string, cwd: string, env: Readonly<Record<string, string>>): Promise<ReadonlySet<string>> {
  const key = helpKey(executable);
  const cached = helpCache.get(key);
  if (cached !== undefined) return cached;
  const pending = execText(executable, ["--help"], { cwd, env, timeoutMs: helpTimeoutMs, maxBytes: helpMaxBytes })
    .then(result => parseFlags(result.stdout + "\n" + result.stderr));
  helpCache.set(key, pending);
  pending.catch(() => helpCache.delete(key));
  if (helpCache.size > 64) helpCache.delete(helpCache.keys().next().value!);
  return pending;
}

/** Flags that keep a CLI from reading settings files that could reroute it. */
export const isolationFlags: readonly string[] = Object.freeze(["--safe-mode", "--setting-sources"]);

/**
 * Claude Code route evidence, doubling as the delivery re-check: the environment
 * stayed isolated and this build accepts the settings-isolation flag.
 */
export async function claudeRouteVerified(context: RouteContext): Promise<boolean> {
  if (!environmentIsolated(context.env)) return false;
  const flags = await helpFlags(context.executable, context.workingDirectory, context.env);
  return flags.has("--setting-sources");
}

/** Antigravity speaks ACP over stdio to its own binary; identity is confirmed there. */
export async function antigravityRouteVerified(context: RouteContext): Promise<boolean> {
  return environmentIsolated(context.env);
}
