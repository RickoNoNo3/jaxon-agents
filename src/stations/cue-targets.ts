import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export type ParsedCueTarget =
  | { target: string; kind: "session"; agent?: string; session_id: string }
  | { target: string; kind: "new"; agent: string; workspace: string };

export type CueTargetParseError = {
  reason: "explicit_session_required" | "master_not_cue_target" | "invalid_new_target" | "invalid_target";
  target: string;
  agent?: string;
};

function realpathIfExists(file: string): string | undefined {
  try { return fs.realpathSync.native(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Resolve syntactically equivalent workspace spellings to one reservation key (§16.10.1). */
export function canonicalCueWorkspace(input: string, senderWorkspace: string, home = os.homedir(), resolveSymlinks = true): string {
  let value = input.trim();
  if (value === "~") value = home;
  else if (value.startsWith("~/") || value.startsWith("~\\")) value = path.join(home, value.slice(2));
  const resolved = path.resolve(path.isAbsolute(value) ? value : path.resolve(senderWorkspace, value));
  if (!resolveSymlinks) return resolved;
  const existing = realpathIfExists(resolved);
  if (existing) return path.resolve(existing);

  // A not-yet-existing tail still has a stable key: canonicalize its deepest existing ancestor,
  // then append the lexical remainder. The caller separately rejects a missing/non-writable target.
  let ancestor = resolved;
  const tail: string[] = [];
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    tail.unshift(path.basename(ancestor));
    ancestor = parent;
  }
  const canonicalAncestor = realpathIfExists(ancestor) ?? ancestor;
  return path.resolve(canonicalAncestor, ...tail);
}

export function usableCueWorkspace(workspace: string): boolean {
  try {
    if (!fs.statSync(workspace).isDirectory()) return false;
    fs.accessSync(workspace, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Parse only the two public target forms. No filesystem or session mutation happens here; in
 * particular, hop-limit adjudication can precede workspace validation without touching a directory.
 */
export function parseCueTarget(target: string, roster: ReadonlySet<string>, senderWorkspace: string,
  resolveSymlinks = true): ParsedCueTarget | CueTargetParseError {
  if (target === "master" || target === "JaXon") return { target, reason: "master_not_cue_target" };
  const match = /^\[NEW:([^\]]*)\]([\s\S]*)$/.exec(target);
  if (match) {
    const agent = match[1]!;
    const workspace = match[2]!.trim();
    if (agent === "master" || agent === "JaXon") return { target, reason: "master_not_cue_target", agent };
    if (!agent || !roster.has(agent) || !workspace) return { target, reason: "invalid_new_target", agent };
    return { target, kind: "new", agent, workspace: canonicalCueWorkspace(workspace, senderWorkspace, os.homedir(), resolveSymlinks) };
  }
  if (target.startsWith("[NEW")) return { target, reason: "invalid_new_target" };
  if (/^ses_[A-Za-z0-9_-]+$/.test(target)) return { target, kind: "session", session_id: target };
  if (roster.has(target) || (!target.startsWith("ses_") && !target.includes("/") && !target.includes("\\")))
    return { target, reason: "explicit_session_required" };
  return { target, reason: "invalid_target" };
}

export function cueNewKey(stationId: string, agent: string): string {
  return `${stationId}\0${agent}`;
}
