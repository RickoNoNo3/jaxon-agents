import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { platform, type ProcessIdentity } from "./index.ts";

type ChildInfo =
  { kind: "pi" | "interactive-cli-mcp"; instance_id: string; handoff_id?: never } |
  // A readiness probe is registered only so a restart can make sure the old probe exits (§26.3).
  { kind: "readiness-probe"; instance_id: string; handoff_id?: never } |
  { kind: "candidate"; instance_id: string; handoff_id: string };
export type ChildRegistration = ProcessIdentity & ChildInfo;
const directory = (state: string) => path.join(state, "children");
const filename = (identity: ProcessIdentity) => `${identity.pid}-${identity.starttime}.json`;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

export function childIsAlive(child: ProcessIdentity) {
  return platform.processIdentity(child.pid)?.starttime === child.starttime;
}

function remove(state: string, child: ChildRegistration) {
  try { fs.rmSync(path.join(directory(state), filename(child)), { force: true }); }
  catch (error) { console.warn(`Could not remove child registration (${child.pid}):`, error); }
}

export function registerChild(state: string, pid: number | null | undefined, info: ChildInfo): ChildRegistration | undefined {
  if (!pid) return;
  const identity = platform.processIdentity(pid);
  if (!identity) return;
  const child: ChildRegistration = { ...identity, ...info };
  const dir = directory(state), dest = path.join(dir, filename(child)), temp = `${dest}.${randomUUID()}.tmp`;
  try {
    platform.createPrivateDirectory(dir);
    platform.assertPrivateDirectory(dir);
    try {
      fs.writeFileSync(temp, JSON.stringify(child) + "\n", { mode: platform.privateFileMode, flag: "wx" });
      fs.renameSync(temp, dest);
    } finally { fs.rmSync(temp, { force: true }); }
    return child;
  } catch (error) { console.warn(`Could not register child (${pid}):`, error); }
}

export function registeredChildren(state: string): ChildRegistration[] {
  const dir = directory(state);
  try {
    platform.assertPrivateDirectory(dir);
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      if (!entry.isFile() || !/^\d+-\d+\.json$/.test(entry.name)) return [];
      try {
        const row = JSON.parse(fs.readFileSync(path.join(dir, entry.name), "utf8"));
        if (Number.isSafeInteger(row?.pid) && row.pid > 1 && typeof row.starttime === "string" && /^\d+$/.test(row.starttime) &&
            filename(row) === entry.name && typeof row.instance_id === "string" && row.instance_id &&
            (row.kind === "candidate" ? row.handoff_id === row.instance_id :
              (row.kind === "pi" || row.kind === "interactive-cli-mcp" || row.kind === "readiness-probe") &&
                row.handoff_id === undefined)) return [row as ChildRegistration];
        console.warn(`Ignoring invalid child registration (${entry.name})`);
      } catch (error) { if (!missing(error)) console.warn(`Could not read child registration (${entry.name}):`, error); }
      return [];
    });
  } catch (error) {
    if (!missing(error)) console.warn("Could not read child registrations:", error);
    return [];
  }
}

export function forgetExitedChild(state: string, child: ChildRegistration | undefined) {
  if (child && !childIsAlive(child)) remove(state, child);
}

export function forgetSelfOnExit(state: string, child: ChildRegistration | undefined) {
  if (child?.pid === process.pid) process.once("exit", () => remove(state, child));
}

export function trackCandidate(state: string, child: ChildProcess, handoffId: string | undefined) {
  if (!handoffId) return;
  const registration = registerChild(state, child.pid, { kind: "candidate", instance_id: handoffId, handoff_id: handoffId });
  if (registration) child.once("exit", () => remove(state, registration));
}

/** A registration is necessary but not sufficient: check identity before and after reading the environment. */
export function childMismatch(child: ChildRegistration) {
  const live = platform.processIdentity(child.pid);
  if (!live) return "identity_unavailable";
  if (live.starttime !== child.starttime) return "starttime_mismatch";
  // A readiness probe carries no instance marker; its PID identity is the only claim it makes.
  const marker = child.kind === "candidate" ? handoffEnvironmentEntry(child.handoff_id)
    : child.kind === "readiness-probe" ? null : `MCP_INSTANCE_ID=${child.instance_id}`;
  let environmentMatches: boolean;
  try {
    environmentMatches = marker === null ? true : (platform.processEnvironmentHas?.(child.pid, marker) ?? true);
  } catch { return "environment_unreadable"; }
  const after = platform.processIdentity(child.pid);
  if (!after) return "identity_unavailable";
  if (after.starttime !== child.starttime) return "starttime_mismatch";
  if (!environmentMatches) return "environment_marker_missing_or_mismatched";
}

export const handoffEnvironmentEntry = (handoffId: string) => `JAXON_HANDOFF_ID=${handoffId}`;
