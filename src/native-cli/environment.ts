import * as fs from "node:fs";
import * as path from "node:path";
import { platform } from "../platform/index.ts";

const ambientNames = ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "WINDIR", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL"];

export function nativeCliEnvironment(ambient: NodeJS.ProcessEnv = process.env): Readonly<Record<string, string>> {
  return Object.freeze(Object.fromEntries(ambientNames.flatMap(name => {
    const value = ambient[name];
    return value === undefined ? [] : [[name, value]];
  })));
}

export function findExecutable(name: string, env: NodeJS.ProcessEnv): string | null {
  const suffixes = platform.tag === "win32" ? [".exe"] : [""];
  const candidates = path.isAbsolute(name) ? [name] : path.basename(name) !== name ? []
    : (env.PATH ?? "").split(path.delimiter).filter(entry => path.isAbsolute(entry))
      .flatMap(entry => suffixes.map(suffix => path.join(entry, `${name}${suffix}`)));
  for (const candidate of candidates) {
    try {
      const file = fs.realpathSync(candidate);
      if (!fs.statSync(file).isFile()) continue;
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch { continue; }
  }
  return null;
}
