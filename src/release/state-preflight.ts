import { businessDirectory } from "./opening-state.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { missing } from "../launcher.ts";

/** Read-only structural startup checks. Never construct a live OperationsCore before commit. */
export function readReleaseState(root: string, includeStations: boolean) {
  const state = path.join(root, "state");
  function directories(parent: string) {
    try { return fs.readdirSync(parent, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(parent, e.name)); }
    catch (error) { if (missing(error)) return []; throw error; }
  }
  function json(name: string, required: boolean) {
    try {
      if (!fs.lstatSync(name).isFile()) throw new Error("not a regular file");
      const parsed: unknown = JSON.parse(fs.readFileSync(name, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    } catch (error) {
      if (missing(error) && !required) return;
      throw new Error(`HANDOFF_STATE_UNREADABLE: ${path.relative(root, name)}`);
    }
  }
  for (const dir of directories(businessDirectory(root, "sessions"))) json(path.join(dir, "meta.json"), false);
  for (const dir of directories(path.join(state, "connections"))) json(path.join(dir, "meta.json"), false);
  for (const dir of directories(path.join(root, "agents"))) {
    let current: string;
    try { current = fs.readFileSync(path.join(dir, "CURRENT"), "utf8").trim(); }
    catch (error) { if (missing(error)) continue; throw error; }
    if (!/^rev_\d{4,}$/.test(current)) throw new Error("HANDOFF_STATE_UNREADABLE: invalid agent revision");
    const rev = path.join(dir, "revisions", current);
    json(path.join(rev, "settings.json"), false);
    json(path.join(rev, "harness.json"), false);
  }
  if (!includeStations) return;
  for (const dir of directories(businessDirectory(root, "stations"))) {
    let current: string;
    try { current = fs.readFileSync(path.join(dir, "CURRENT"), "utf8").trim(); }
    catch (error) { if (missing(error)) continue; throw error; }
    if (!/^rev_\d{4,}$/.test(current)) throw new Error("HANDOFF_STATE_UNREADABLE: invalid Station revision");
    json(path.join(dir, "revisions", current, "station.json"), true);
  }
}
