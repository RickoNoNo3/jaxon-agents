import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { platform } from "./index.ts";

const POSIX_TEMP = "/tmp";

export function scratchDirectory(prefix: string) {
  const root = platform.tag === "win32"
    ? path.resolve(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Temp")
    : POSIX_TEMP;
  if (platform.tag === "win32") platform.createPrivateDirectory(root);
  return fs.mkdtempSync(path.join(root, `jaxon-${prefix}-`));
}

export function temporaryEnvironment(): Record<string, string> {
  return platform.tag === "win32" ? {} : { TMPDIR: POSIX_TEMP, TMP: POSIX_TEMP, TEMP: POSIX_TEMP };
}
