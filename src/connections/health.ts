import { spawn, type ChildProcess } from "node:child_process";
import { platform } from "../platform/index.ts";
import { scratchDirectory } from "../platform/temporary.ts";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import * as fs from "node:fs";
import * as path from "node:path";
import { piEnvironment } from "../environment/pi-launch-spec.ts";
import { piExec } from "../environment/runtime-binaries.ts";
const OUTPUT_LIMIT = 64 * 1024;

export interface PiRunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timed_out: boolean;
  error?: string;
}

export type HealthCheckResult = "ready" | "not_ready" | "invalid" | "inconclusive";
export interface ProviderHealth {
  result: HealthCheckResult;
  detail?: string;
}

const boundedAppend = (current: string, chunk: Buffer) => {
  if (current.length >= OUTPUT_LIMIT) return current;
  return (current + chunk.toString("utf8")).slice(0, OUTPUT_LIMIT);
};

/** Runs Pi without a shell and with the same scrubbed environment as managed sessions. */
export function runPi(
  args: string[],
  agentDir: string,
  home: string,
  cwd: string,
  timeout: number | null,
  extraEnv: Record<string, string> = {},
  onStdoutLine?: (line: string) => void,
  signal?: AbortSignal,
  deadline?: number,
  onSpawn?: (child: ChildProcess) => void,
): Promise<PiRunResult> {
  if (!args.length) throw new Error("runPi requires an executable");
  platform.createPrivateDirectory(home);
  platform.createPrivateDirectory(cwd);

  return new Promise((resolve) => {
    const expired = () => signal?.aborted || (deadline !== undefined && performance.now() >= deadline);
    if (expired()) {
      resolve({ code: null, signal: null, stdout: "", stderr: "", timed_out: true });
      return;
    }
    let child;
    try {
      const env = piEnvironment(agentDir, home, extraEnv);
      if (expired()) {
        resolve({ code: null, signal: null, stdout: "", stderr: "", timed_out: true });
        return;
      }
      child = spawn(args[0], args.slice(1), {
        cwd,
        env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      resolve({
        code: null,
        signal: null,
        stdout: "",
        stderr: "",
        timed_out: false,
        error: e instanceof Error ? e.message : String(e),
      });
      return;
    }

    try { onSpawn?.(child); } catch { /* registration is best effort */ }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let spawnError: string | undefined;
    child.stdout.on("data", (chunk: Buffer) => { stdout = boundedAppend(stdout, chunk); });
    if (onStdoutLine) createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", onStdoutLine);
    child.stderr.on("data", (chunk: Buffer) => { stderr = boundedAppend(stderr, chunk); });
    child.once("error", (e) => { spawnError = e.message; });

    const expire = () => {
      if (timedOut) return;
      timedOut = true;
      child.kill("SIGKILL");
      if (signal) {
        child.stdout.destroy();
        child.stderr.destroy();
      }
    };
    signal?.addEventListener("abort", expire, { once: true });
    const remaining = Math.min(timeout ?? Infinity, deadline === undefined ? Infinity : deadline - performance.now());
    const timer = Number.isFinite(remaining) ? setTimeout(expire, Math.max(1, remaining)) : undefined;
    if (expired()) expire();
    child.once("close", (code, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", expire);
      resolve({ code, signal: exitSignal, stdout, stderr, timed_out: timedOut, ...(spawnError ? { error: spawnError } : {}) });
    });
  });
}

function jsonOutput(text: string): any {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch {}
  for (const line of trimmed.split(/\r?\n/).reverse()) {
    try { return JSON.parse(line); } catch {}
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { return JSON.parse(trimmed.slice(start, end + 1)); } catch {}
  }
  return null;
}

function healthDetail(parsed: any, run: PiRunResult): string | undefined {
  const detail = parsed?.reason ?? parsed?.detail ?? parsed?.error ?? parsed?.message;
  const text = typeof detail === "string" ? detail
    : run.stderr.trim() || (parsed ? "" : run.stdout.trim()) || run.error
      || (run.timed_out ? "Pi auth check timed out" : "");
  return text ? text.slice(0, 4096) : undefined;
}

/** Checks one real credential through a temporary agent directory containing only an auth.json symlink. */
export async function healthCheckProvider(
  provider: string,
  authFile: string,
  workDir?: string,
  timeoutMs = 15_000,
): Promise<ProviderHealth> {
  // Custom providers are declared by an agent's models.json, not by this isolated directory.
  // Storage is validated here; the agent's real Pi readiness test validates the endpoint.
  const { builtinProviders } = await import("@earendil-works/pi-ai/providers/all");
  if (!builtinProviders().some((candidate) => candidate.id === provider)) {
    try {
      const auth = JSON.parse(fs.readFileSync(authFile, "utf8"));
      const credential = auth?.[provider];
      if (credential?.type === "api_key" && typeof credential.key === "string" && credential.key.length > 0)
        return { result: "ready" };
      return { result: "invalid", detail: `No usable custom credential for ${provider}` };
    } catch (e) {
      return { result: "invalid", detail: (e instanceof Error ? e.message : String(e)).slice(0, 4096) };
    }
  }
  let root: string | undefined;
  try {
    root = scratchDirectory("health-check");
    const agentDir = path.join(root, "agent");
    const home = workDir ?? path.join(root, "home");
    const cwd = path.join(root, "workspace");
    platform.createPrivateDirectory(agentDir);
    platform.createPrivateDirectory(home);
    platform.createPrivateDirectory(cwd);
    (platform.createCredentialLink ?? fs.symlinkSync)(path.resolve(authFile), path.join(agentDir, "auth.json"));
    const run = await runPi(
      [...piExec(), "auth", "check", "--provider", provider, "--json"],
      agentDir,
      home,
      cwd,
      timeoutMs,
    );
    const parsed = jsonOutput(run.stdout);
    const detail = healthDetail(parsed, run);
    if (!run.timed_out && (run.code === 0 || run.code === 1 || run.code === 2)) {
      const result = run.code === 0 ? "ready" : run.code === 1 ? "not_ready" : "invalid";
      return { result, ...(detail ? { detail } : {}) };
    }
    return { result: "inconclusive", ...(detail ? { detail } : {}) };
  } catch (e) {
    return { result: "inconclusive", detail: (e instanceof Error ? e.message : String(e)).slice(0, 4096) };
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
}
