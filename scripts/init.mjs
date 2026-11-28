import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { npmInvocation } from "../src/platform/commands.ts";
import { assertSupportedPlatform, platform } from "../src/platform/index.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

function run(command, args) {
  const child = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status ?? 1);
}

try {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 19)) throw new Error("Node.js 22.19.0 or newer is required.");
  assertSupportedPlatform();
  // The source manifest remains Linux-only while the Darwin build is experimental.
  run(...npmInvocation(["ci", "--include=dev", ...(platform.tag === "linux" ? [] : ["--force"])]));
  platform.prepareNativeRuntime?.(root);
  run(...npmInvocation(["run", "build"]));
  run(process.execPath, ["dist/index.js", "console"]);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
