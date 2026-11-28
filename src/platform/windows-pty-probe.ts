import { probePosixPty } from "./linux.ts";

// ConPTY's worker/pipe may outlive a short-lived probe even after onExit.
// This disposable process owns those handles; none are kept by the daemon.
try {
  await probePosixPty(process.argv[2], process.execPath, ["-e", "0"], process.env.PATH ?? "", process.env as Record<string, string>);
  process.exit(0);
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n", () => process.exit(1));
}
