import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { StationStore } from "../stations/station-store.ts";
import { migrateMedia } from "./hotfix-media.ts";
import { cleanOpeningStaging, confirmOpening, fsyncPath, openingData, publishOpening } from "./opening-state.ts";
import { readCurrent } from "../launcher.ts";
import { storeLock } from "./store.ts";

function syncTree(dir: string) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) syncTree(file);
    else if (entry.isFile()) fsyncPath(file);
  }
  fsyncPath(dir);
}

function copy(source: string, dest: string, keep: (name: string) => boolean) {
  fs.mkdirSync(dest, { mode: 0o700 });
  const stat = fs.lstatSync(source, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory()) throw new Error("SERVICE_OPENING_INVALID");
  for (const name of fs.readdirSync(source).filter(keep)) {
    fs.cpSync(path.join(source, name), path.join(dest, name), {
      recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false, preserveTimestamps: true,
    });
  }
}

export async function openHotfixState(root: string, release?: string) {
  const active = confirmOpening(root);
  if (active) { cleanOpeningStaging(root, active); return; }
  cleanOpeningStaging(root);
  const batch = randomUUID();
  const data = openingData(root, batch);
  fs.mkdirSync(path.dirname(data), { mode: 0o700, recursive: true });
  fs.mkdirSync(data, { mode: 0o700 });
  const stations = path.join(data, "stations");
  const sessions = path.join(data, "sessions");
  copy(path.join(root, "stations"), stations, () => true);
  copy(path.join(root, "state", "sessions"), sessions, name => /^ses_[a-f0-9]+(?:\.zst)?$/.test(name));
  new StationStore(stations).normalizeLiveCoordination();
  const diagnostics = await migrateMedia(root, sessions);
  if (diagnostics.length) fs.writeFileSync(path.join(data, "attachment-isolation.json"), JSON.stringify(diagnostics) + "\n", { mode: 0o600, flag: "wx" });
  syncTree(data);
  const publish = () => {
    const current = release ? readCurrent(root)?.current : null;
    if (release && current?.release !== release) throw new Error("SERVICE_OPENING_INVALID");
    publishOpening(root, batch, current ?? null);
    cleanOpeningStaging(root, confirmOpening(root));
  };
  if (release) await storeLock(root, publish);
  else publish();
}
