import * as os from "node:os";
import { platform } from "../../platform/index.ts";
import { findExecutable, nativeCliEnvironment, type ChildEnvironment } from "../environment.ts";

/** The official Antigravity CLI. JaXon never ships, shims or aliases it. */
export const AGY_EXECUTABLE = "agy";

/**
 * The invocation surface this adapter declares. It follows the official
 * documented entry points: `agy acp` is the stdio JSON-RPC server, `agy -p`
 * is headless with JSON output, `--conversation` continues a conversation.
 *
 * Nothing is discovered or guessed per call: when the installed CLI does not
 * answer this surface, probing fails closed (§9.2) instead of trying variants
 * that would silently change what the CLI is asked to do.
 */
export const AGY_SURFACE = {
  version: ["--version"],
  acp: ["acp"],
  prompt: "-p",
  outputFormat: ["--output-format", "json"],
  conversation: "--conversation",
} as const;

export interface ResolvedAgy {
  path: string;
  environment: ChildEnvironment;
}

/** Resolves the CLI and the environment it is allowed to see. Reads no file of its own. */
export function resolveAgy(options: { binary?: string; ambientEnv?: NodeJS.ProcessEnv } = {}): ResolvedAgy | null {
  const environment = nativeCliEnvironment(options.ambientEnv);
  const path = findExecutable(options.binary ?? AGY_EXECUTABLE, { env: options.ambientEnv ?? process.env });
  return path ? { path, environment } : null;
}

export interface VersionProbe {
  raw: string;
  version?: string;
}

const versionPattern = /\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.]+)?)\b/;

/** Runs `--version` only: no login is touched and no model is called (§3.1). */
export function readAgyVersion(command: string, environment: ChildEnvironment, timeoutMs: number): Promise<VersionProbe | null> {
  return new Promise((resolve) => {
    let output = "";
    let child: ReturnType<typeof platform.spawnDetached>;
    try {
      child = platform.spawnDetached(command, [...AGY_SURFACE.version], {
        cwd: os.tmpdir(), env: environment.env, stdio: ["ignore", "pipe", "pipe"],
      });
    } catch { resolve(null); return; }
    let settled = false;
    const finish = (probe: VersionProbe | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(probe);
    };
    const timer = setTimeout(() => {
      try { platform.signalProcessGroup(child.pid ?? 0, "SIGKILL"); } catch { /* already gone */ }
      finish(null);
    }, timeoutMs);
    const collect = (chunk: string) => { if (output.length < 8_192) output += chunk; };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("error", () => finish(null));
    child.once("exit", () => {
      const raw = output.trim();
      if (!raw) { finish(null); return; }
      const version = versionPattern.exec(raw)?.[1];
      finish({ raw, ...(version === undefined ? {} : { version }) });
    });
  });
}

/**
 * Whether a version/`initialize` answer identifies the official Antigravity
 * CLI. A CLI that cannot be identified this way yields zero model calls (§1.3).
 */
export function identifiesAntigravity(text: string | undefined): boolean {
  return typeof text === "string" && /antigravity/i.test(text);
}

/**
 * The official headless mode reports "not authenticated" and exits without
 * touching a model. Only these fixed phrases are classified as an explicit
 * login demand; nothing else is read as an authentication signal (§3.1).
 */
const AUTH_REQUIRED_PATTERNS: readonly RegExp[] = [
  /\bnot (?:logged|signed) in\b/i,
  /\blog ?in required\b/i,
  /\bplease (?:log|sign) ?in\b/i,
  /\bauthenticat(?:e|ion) (?:required|needed)\b/i,
  /\bno (?:cached )?(?:credentials|auth)\b/i,
  /\bcredentials? (?:expired|missing)\b/i,
];

export function looksLikeAuthRequired(text: string | undefined): boolean {
  if (!text) return false;
  return AUTH_REQUIRED_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * A narrow, documented signal that a backend conversation no longer exists, used
 * only on the headless continuation path where the CLI has no structured error
 * for it. It must never be read as a reason to start a new session (§2).
 */
const SESSION_UNAVAILABLE_PATTERNS: readonly RegExp[] = [
  /\bno such (?:session|conversation)\b/i,
  /\b(?:session|conversation) (?:not found|does not exist|expired)\b/i,
  /\bunknown (?:session|conversation)\b/i,
];

export function looksLikeSessionUnavailable(text: string | undefined): boolean {
  if (!text) return false;
  return SESSION_UNAVAILABLE_PATTERNS.some((pattern) => pattern.test(text));
}
