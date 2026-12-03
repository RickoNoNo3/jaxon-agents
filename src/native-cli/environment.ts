import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { platform } from "../platform/index.ts";
import type { NativeCliKind } from "./contract.ts";
import type { RouteContext, RouteIdentity } from "./driver.ts";

/**
 * The environment a native CLI is allowed to inherit (adapter contract §3.1 and
 * connections contract §2.1). Only ambient locations the CLI needs for its own
 * login and state are passed; nothing else reaches the child, so an inherited
 * API key, base URL, compatible gateway or vendor override cannot win over the
 * CLI's own login. The CLI's *files* are isolated separately by driver flags,
 * because a whitelisted `HOME` still lets it read its own settings files.
 */
const ambientNames = ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "WINDIR", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL"];

/**
 * Prefixes of variables that redirect a CLI away from its official login or
 * endpoint. They are never inherited; the check exists so a caller that builds
 * a child environment by another path cannot silently smuggle one in.
 */
const routeOverridePrefixes = [
  "ANTHROPIC_", "CLAUDE_CODE_", "OPENAI_", "GEMINI_", "GOOGLE_", "VERTEXAI_", "VERTEX_", "ANTIGRAVITY_", "AGY_",
] as const;

const binaryNames: Readonly<Record<NativeCliKind, string>> = Object.freeze({ claude_code: "claude", antigravity: "agy" });

export function nativeCliEnvironment(ambient: NodeJS.ProcessEnv = process.env): Readonly<Record<string, string>> {
  return Object.freeze(Object.fromEntries(ambientNames.flatMap(name => {
    const value = ambient[name];
    return value === undefined ? [] : [[name, value]];
  })));
}

export function routeOverrides(env: Readonly<Record<string, string | undefined>>): string[] {
  return Object.keys(env).filter(name => {
    const value = env[name];
    if (value === undefined || value === "") return false;
    const upper = name.toUpperCase();
    return routeOverridePrefixes.some(prefix => upper.startsWith(prefix));
  }).sort();
}

/** True only when nothing in this environment can reroute the CLI's own login. */
export function environmentIsolated(env: Readonly<Record<string, string | undefined>>): boolean {
  return routeOverrides(env).length === 0;
}

export function nativeBinaryName(kind: NativeCliKind): string {
  return binaryNames[kind];
}

function executableSuffixes(): string[] {
  return platform.tag === "win32" ? [".exe"] : [""];
}

function executableAt(file: string): string | null {
  try {
    const real = fs.realpathSync(file);
    if (!fs.statSync(real).isFile()) return null;
    fs.accessSync(real, fs.constants.X_OK);
    return real;
  } catch { return null; }
}

/** The single explicit path a user configured, or null when it is not usable. */
export function resolveExplicitExecutable(explicit: string, ambient: NodeJS.ProcessEnv): string | null {
  const value = explicit.trim();
  if (!value || !path.isAbsolute(value)) return null;
  const direct = executableAt(value);
  if (direct) return direct;
  return platform.tag === "win32" ? executableAt(`${value}.exe`) : null;
}

/**
 * Executables in PATH order (connections contract §3.2 rule 2). Relative or
 * non-absolute PATH entries are skipped: the daemon's own working directory must
 * never decide which binary runs.
 */
export function pathExecutables(binary: string, ambient: NodeJS.ProcessEnv): string[] {
  const suffixes = executableSuffixes();
  return (ambient.PATH ?? "").split(path.delimiter).filter(entry => path.isAbsolute(entry))
    .flatMap(entry => suffixes.map(suffix => `${path.join(entry, `${binary}${suffix}`)}`));
}

/**
 * Product-defined official install locations for a supported platform, checked
 * after PATH order. Only locations the vendor documents are listed; when there is
 * no stable documented location the set stays empty and PATH is the whole search
 * (connections contract §3.2 rule 2). Never a directory scan.
 */
export function standardLocations(kind: NativeCliKind, ambient: NodeJS.ProcessEnv): string[] {
  const home = ambient.HOME ?? ambient.USERPROFILE;
  if (!home) return [];
  if (kind !== "claude_code") return [];
  const suffix = platform.tag === "win32" ? ".exe" : "";
  return [path.join(home, ".claude", "local", `claude${suffix}`)];
}

/**
 * Ordered, de-duplicated candidate executables for automatic mode. Explicit
 * configurations never reach this function: they check exactly one path and do
 * not fall back (connections contract §3.2 rule 1).
 */
export function candidateExecutables(kind: NativeCliKind, ambient: NodeJS.ProcessEnv): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const file of [...pathExecutables(nativeBinaryName(kind), ambient), ...standardLocations(kind, ambient)]) {
    const resolved = executableAt(file);
    if (resolved === null || seen.has(resolved)) continue;
    seen.add(resolved);
    result.push(resolved);
  }
  return result;
}

export function findExecutable(name: string, env: NodeJS.ProcessEnv): string | null {
  if (path.isAbsolute(name)) return resolveExplicitExecutable(name, env);
  return pathExecutables(name, env).map(executableAt).find(file => file !== null) ?? null;
}

/**
 * The fingerprint of the controlled execution identity: which configured path
 * (or `null` for automatic mode) under which isolated environment. The
 * connection layer records it as `config_fingerprint`; a stale observation is one
 * whose fingerprint no longer matches.
 */
export function nativeConfigFingerprint(kind: NativeCliKind, configuredPath: string | null | undefined,
  ambient: NodeJS.ProcessEnv = process.env): string {
  const environment = nativeCliEnvironment(ambient);
  return createHash("sha256").update(JSON.stringify([kind, configuredPath?.trim() || null, configuredPath ? null : ambient.PATH ?? "",
    Object.keys(environment).sort().map(name => [name, environment[name]])])).digest("hex");
}

/** The identity an attempt resolved to; the delivery commit re-checks it. */
export function routeIdentity(route: RouteContext): RouteIdentity {
  return Object.freeze({
    executable: route.executable,
    cli_version: route.capabilities.cli_version,
    fingerprint: createHash("sha256").update(JSON.stringify([route.kind, route.executable,
      route.capabilities.cli_version ?? null, route.capabilities.flags,
      Object.keys(route.env).sort().map(name => [name, route.env[name]])])).digest("hex"),
  });
}
