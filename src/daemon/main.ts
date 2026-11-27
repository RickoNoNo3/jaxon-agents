import { fileURLToPath, pathToFileURL } from "node:url";
import { daemonEntry } from "./paths.ts";

async function start() {
  const entry = daemonEntry();
  if (fileURLToPath(import.meta.url) !== entry) {
    // A source daemon from before the dist split may still re-exec this entry.
    if (process.execve) process.execve(process.execPath, [process.execPath, entry], process.env);
    await import(pathToFileURL(entry).href);
    return;
  }
  const { main } = await import("./host.ts");
  await main();
}

start().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
