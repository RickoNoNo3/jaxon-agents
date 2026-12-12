import { ownerDataRoot } from "../release/opening-state.ts";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

export function pollHistoryHandoff(sessionDir: string, instanceId: string, handled: Set<string>) {
  const socket = process.env.MCP_DAEMON_SOCKET;
  if (!socket) return;
  const file = path.join(sessionDir, "inbox", "history-handoff.json");
  let request: { nonce: string; instance: string };
  try { request = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return; }
  if (request?.instance !== instanceId || !/^[a-f0-9]{64}$/.test(request.nonce) || handled.has(request.nonce)) return;
  handled.clear();
  handled.add(request.nonce);
  const history = path.join(sessionDir, "session.jsonl");
  const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const scratch = `${file}.${request.nonce}.previous.jsonl`;
  let before: string;
  try {
    const bytes = fs.readFileSync(history);
    before = digest(bytes);
    fs.writeFileSync(scratch, bytes, { mode: 0o600, flag: "wx" });
  } catch { return; }
  // Deliberately synchronous: the Pi event loop cannot append while the daemon owns this exchange.
  // No timeout after sending the request: timing out could let Pi resume during a publication.
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./history-handoff-client.js", import.meta.url)),
    socket, path.join(ownerDataRoot(sessionDir), "state"), request.nonce], { stdio: "ignore", windowsHide: true });
  const claimed = `${file}.${request.nonce}.claimed`;
  const cleanClaim = () => { try { fs.rmSync(claimed, { force: true }); } catch { /* cleanup is not authority to resume */ } };
  if (result.status === 0) {
    cleanClaim();
    return { history, scratch, ready: `${file}.${request.nonce}.ready` };
  }
  if (result.status !== 1) {
    // Compete with the daemon's atomic claim. If it won and transport failed, do not
    // resume: it may still be publishing. A missing claim means no writer owns it.
    try { fs.unlinkSync(file); } catch {
      if (fs.existsSync(claimed)) process.exit(0);
    }
  }
  cleanClaim();
  try { fs.rmSync(scratch, { force: true }); } catch { /* no effect on canonical history */ }
  // A lost acknowledgement must not let the old in-memory session manager write onto new history.
  try { if (digest(fs.readFileSync(history)) === before) return; } catch { /* do not continue with an unknown history */ }
  process.exit(0);
}
