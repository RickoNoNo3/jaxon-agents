import * as path from "node:path";
import { platform } from "../platform/index.ts";
import { CODE_ROOT, DATA_ROOT, RELEASE, STATE } from "../root.ts";

export function daemonSocketPath() {
  return platform.ipcEndpoint(DATA_ROOT, STATE, Boolean(RELEASE));
}

export const daemonEntry = (root = CODE_ROOT) => path.join(root, "dist", "daemon", "main.js");
export const daemonLog = () => path.join(RELEASE ? STATE : path.join(DATA_ROOT, "runtime"), "logs", "daemon.log");
