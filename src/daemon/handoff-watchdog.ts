import { codeContext } from "../launcher.ts";
import { watchdog } from "../release/handoff.ts";

try {
  const context = codeContext(import.meta.url);
  if (context.mode !== "release" || !/^[a-f\d-]{36}$/.test(process.argv[2] ?? "")) throw new Error("Invalid watchdog invocation");
  await watchdog(context.dataRoot, process.argv[2]);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
