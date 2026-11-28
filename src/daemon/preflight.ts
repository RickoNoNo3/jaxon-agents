import { execFile } from "node:child_process";
import { platform } from "../platform/index.ts";
import { trackCandidate } from "../platform/children.ts";
import { createRequire } from "node:module";
import * as path from "node:path";
import { promisify } from "node:util";
import { runtimeBin } from "../environment/runtime-binaries.ts";
import { CODE_ROOT, PREFLIGHT, RELEASE, STATE } from "../root.ts";

export async function preflight() {
  if (!PREFLIGHT && !(RELEASE && process.env.JAXON_DAEMON_PREFLIGHT === "1")) throw new Error("Preflight requires a staged release or candidate");
  await import("./host.ts"); // Load the production daemon graph without starting it.
  runtimeBin("interactive-cli-mcp", "interactive-cli-mcp");
  const require = createRequire(path.join(CODE_ROOT, "package.json"));
  if (!require.resolve(platform.ptyPackage).startsWith(path.join(CODE_ROOT, "node_modules") + path.sep))
    throw new Error("PTY native binding is outside the staged release");
  const pty = require(platform.ptyPackage);
  await new Promise<void>((resolve, reject) => {
    const terminal = pty.spawn(platform.ptyProbe.command, platform.ptyProbe.args, { cwd: CODE_ROOT, env: { PATH: platform.systemPath, TERM: "xterm" } });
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
  const version = promisify(execFile)(process.execPath, [runtimeBin("@earendil-works/pi-coding-agent", "pi"), "--version"],
    { cwd: CODE_ROOT, timeout: 15_000 });
  if (RELEASE) trackCandidate(STATE, version.child, process.env.JAXON_HANDOFF_ID);
  await version;
  console.log(JSON.stringify({ ok: true }));
}
