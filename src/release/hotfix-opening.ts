import * as fs from "node:fs";
import * as path from "node:path";
import { StationStore } from "../stations/station-store.ts";
import { migrateMedia } from "./hotfix-media.ts";
import { cleanOpeningStaging, confirmOpening, fsyncPath, openingData, publishOpening } from "./opening-state.ts";
import { readCurrent } from "../launcher.ts";
import { storeLock } from "./store.ts";
import { openingGeneration } from "./opening-generation.ts";
import type { OpeningBinding } from "./opening-state.ts";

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

export async function openHotfixState(root: string, version: string, binding: OpeningBinding, checkDeadline: () => void, release?: string) {
  const generation = openingGeneration(root, version, release);
  checkDeadline();
  if (generation.kind === "selected") {
    const active = confirmOpening(root, generation.active);
    checkDeadline();
    cleanOpeningStaging(root, active);
    return;
  }
  if (generation.binding?.batch_id !== binding.batch_id) throw new Error("SERVICE_OPENING_INVALID");
  cleanOpeningStaging(root);
  const batch = binding.batch_id;
  const data = openingData(root, batch);
  fs.mkdirSync(path.dirname(data), { mode: 0o700, recursive: true });
  fs.mkdirSync(data, { mode: 0o700 });
  const stations = path.join(data, "stations");
  const sessions = path.join(data, "sessions");
  const objects = path.join(data, "objects");
  copy(path.join(root, "stations"), stations, () => true);
  copy(path.join(root, "state", "sessions"), sessions, name => /^ses_[a-f0-9]+(?:\.zst)?$/.test(name));
  copy(path.join(root, "objects"), objects, () => true);
  checkDeadline();
  new StationStore(stations).normalizeLiveCoordination();
  const diagnostics = await migrateMedia(root, sessions, objects);
  if (diagnostics.length) fs.writeFileSync(path.join(data, "attachment-isolation.json"), JSON.stringify(diagnostics) + "\n", { mode: 0o600, flag: "wx" });
  syncTree(data);
  const publish = () => {
    checkDeadline();
    const current = release ? readCurrent(root)?.current : null;
    if (release && current?.release !== release) throw new Error("SERVICE_OPENING_INVALID");
    publishOpening(root, batch, current ?? null);
    checkDeadline();
    cleanOpeningStaging(root, confirmOpening(root));
  };
  if (release) await storeLock(root, publish);
  else publish();
}
