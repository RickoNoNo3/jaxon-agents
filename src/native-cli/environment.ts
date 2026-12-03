import * as fs from "node:fs";
import * as path from "node:path";
import { platform } from "../platform/index.ts";

/**
 * Variables that can silently replace the official login or the official
 * endpoint: API keys, access tokens, base URLs, compatible gateways and
 * vendor overrides (§1.3). They are removed from every child environment, so a
 * stray `GEMINI_API_KEY` or `GOOGLE_GENAI_BASE_URL` in the daemon's shell can
 * never win over the CLI's own login (§2 in the research notes for 0.6.0).
 *
 * `NODE_OPTIONS` is removed as well: it can load arbitrary code into a
 * Node-based CLI before it reads its own login.
 */
const ROUTE_OVERRIDES: readonly RegExp[] = [
  /^GOOGLE_/i,
  /^GEMINI_/i,
  /^ANTIGRAVITY_/i,
  /^VERTEX_/i,
  /^ANTHROPIC_/i,
  /^OPENAI_/i,
  /^CODEX_/i,
  /^CLAUDE_/i,
  /^NODE_OPTIONS$/,
  /_(?:API_KEY|API_BASE|BASE_URL|ENDPOINT|AUTH_TOKEN|ACCESS_TOKEN|SESSION_TOKEN|BEARER_TOKEN|OAUTH_TOKEN)$/i,
];

export interface ChildEnvironment {
  env: Record<string, string>;
  /** Names only: a removed value is never recorded (§6). */
  removed: string[];
}

/**
 * The environment a native CLI may see. Ambient names survive so the CLI finds
 * its own home, proxy and locale; anything that could redirect authentication
 * or the endpoint does not.
 */
export function nativeCliEnvironment(ambient: NodeJS.ProcessEnv = process.env): ChildEnvironment {
  const env: Record<string, string> = {};
  const removed: string[] = [];
  for (const [name, value] of Object.entries(ambient)) {
    if (value === undefined) continue;
    if (ROUTE_OVERRIDES.some((pattern) => pattern.test(name))) { removed.push(name); continue; }
    env[name] = value;
  }
  removed.sort();
  return { env, removed };
}

const executableSuffixes = () => platform.tag === "win32"
  ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)
  : [""];

/**
 * Locates the official CLI without a shell builtin. `extra` holds an explicit
 * absolute path; anything else is resolved against PATH only, so a project-local
 * binary cannot answer for the installed one.
 */
export function findExecutable(name: string, options: { env?: NodeJS.ProcessEnv; extra?: string[] } = {}): string | null {
  const candidates = [...(options.extra ?? [])];
  if (path.isAbsolute(name) || name.includes(path.sep) || name.includes("/")) candidates.push(name);
  else {
    const searchPath = (options.env ?? process.env).PATH ?? "";
    for (const entry of searchPath.split(path.delimiter)) {
      if (!entry) continue;
      for (const suffix of executableSuffixes()) candidates.push(path.join(entry, suffix && !name.toLowerCase().endsWith(suffix.toLowerCase()) ? name + suffix : name));
    }
  }
  for (const candidate of candidates) {
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch { /* not this one */ }
  }
  return null;
}
