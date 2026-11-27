import * as path from "node:path";
import { createHash } from "node:crypto";
import { ROOT, STATE } from "../agents/directory-store.ts";

export function daemonSocketPath() {
  const localSock = path.join(STATE, "daemon.sock");
  if (Buffer.byteLength(localSock) <= 100) return localSock;
  const id = createHash("sha256").update(ROOT).digest("hex").slice(0, 16);
  return process.env.XDG_RUNTIME_DIR
    ? path.join(process.env.XDG_RUNTIME_DIR, "jaxon-agents", `${id}.sock`)
    : localSock;
}

export const daemonEntry = () => path.join(ROOT, "dist", "daemon", "main.js");
export const daemonLog = () => path.join(STATE, "logs", "daemon.log");
