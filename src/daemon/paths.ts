import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { CODE_ROOT, DATA_ROOT, RELEASE, STATE } from "../root.ts";

export function daemonSocketPath() {
  const localSock = path.join(STATE, "daemon.sock");
  if (Buffer.byteLength(localSock) <= 100) return localSock;
  const id = createHash("sha256").update(DATA_ROOT).digest("hex").slice(0, 16);
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  if (!RELEASE) return runtimeDir ? path.join(runtimeDir, "jaxon-agents", `${id}.sock`) : localSock;
  if (runtimeDir && path.isAbsolute(runtimeDir)) {
    const socket = path.join(runtimeDir, "jaxon-agents", `${id}.sock`);
    const root = fs.lstatSync(runtimeDir, { throwIfNoEntry: false });
    const parent = fs.lstatSync(path.dirname(socket), { throwIfNoEntry: false });
    const isPrivate = (stat: fs.Stats | undefined) => stat?.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077);
    if (Buffer.byteLength(socket) <= 100 && isPrivate(root) && (!parent || isPrivate(parent))) return socket;
  }
  throw new Error("DATA_ROOT_INVALID: socket path too long; use a shorter JAXON_HOME or a private XDG_RUNTIME_DIR");
}

export const daemonEntry = (root = CODE_ROOT) => path.join(root, "dist", "daemon", "main.js");
export const daemonLog = () => path.join(STATE, "logs", "daemon.log");
