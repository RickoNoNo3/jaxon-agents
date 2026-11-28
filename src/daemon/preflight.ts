import { execFile } from "node:child_process";
import { platform } from "../platform/index.ts";
import { trackCandidate } from "../platform/children.ts";
import { promisify } from "node:util";
import { runtimeBin } from "../environment/runtime-binaries.ts";
import { CODE_ROOT, PREFLIGHT, RELEASE, STATE } from "../root.ts";

export async function preflight() {
  if (!PREFLIGHT && !(RELEASE && process.env.JAXON_DAEMON_PREFLIGHT === "1")) throw new Error("Preflight requires a staged release or candidate");
  await import("./host.ts"); // Load the production daemon graph without starting it.
  runtimeBin("interactive-cli-mcp", "interactive-cli-mcp");
  await platform.probePty(CODE_ROOT);
  const version = promisify(execFile)(process.execPath, [runtimeBin("@earendil-works/pi-coding-agent", "pi"), "--version"],
    { cwd: CODE_ROOT, timeout: 15_000 });
  if (RELEASE) trackCandidate(STATE, version.child, process.env.JAXON_HANDOFF_ID);
  await version;
  console.log(JSON.stringify({ ok: true }));
}
