import { platform } from "./index.ts";

export function npmInvocation(args: string[], env: NodeJS.ProcessEnv = process.env, executable = process.execPath): [string, string[]] {
  return platform.npmInvocation?.(executable, args, env) ?? [platform.npmCommand, args];
}
