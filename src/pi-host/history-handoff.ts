import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

export const handoffRequestName = "history-handoff.json";

export function pollHistoryHandoff(sessionDir: string, instanceId: string, handled: Set<string>) {
  const socket = process.env.MCP_DAEMON_SOCKET;
  if (!socket) return;
  const file = path.join(sessionDir, "inbox", handoffRequestName);
  let request: { nonce: string; instance: string };
  try { request = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return; }
  if (request?.instance !== instanceId || !/^[a-f0-9]{64}$/.test(request.nonce) || handled.has(request.nonce)) return;
  handled.clear();
  handled.add(request.nonce);
  const history = path.join(sessionDir, "session.jsonl");
  const digest = () => createHash("sha256").update(fs.readFileSync(history)).digest("hex");
  let before: string;
  try { before = digest(); } catch { return; }
  // Deliberately synchronous: the Pi event loop cannot append while the daemon owns this exchange.
  // No timeout after sending the request: timing out could let Pi resume during a publication.
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./history-handoff-client.js", import.meta.url)),
    socket, path.resolve(sessionDir, "../.."), request.nonce], { stdio: "ignore", windowsHide: true });
  if (result.status === 0) process.exit(0);
  // A lost acknowledgement must not let the old in-memory session manager write onto new history.
  try { if (digest() === before) return; } catch { /* do not continue with an unknown history */ }
  process.exit(0);
}
