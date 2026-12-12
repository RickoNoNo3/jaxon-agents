import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";

const id = /^[a-f0-9-]{36}$/;
const viewName = ".opening-view";
const guardName = "recovery-blocked.json";
const markerName = "service_opening";
const currentName = "current.json";
const guardReason = "SERVICE_OPENING";
const runtime = (root: string) => path.join(root, "runtime");
const view = (root: string) => path.join(runtime(root), viewName);

export function fsyncPath(filename: string) {
  const fd = fs.openSync(filename, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function readLink(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isSymbolicLink()) throw new Error("SERVICE_OPENING_INVALID");
  return stat ? fs.readlinkSync(file) : undefined;
}

export type Opening = { batch_id: string; generation: string; release: string | null; reason: typeof guardReason; sha256: string };

function seal(record: Omit<Opening, "sha256">): Opening {
  const text = JSON.stringify([record.batch_id, record.generation, record.release, record.reason]);
  return { ...record, sha256: createHash("sha256").update(text).digest("hex") };
}

export function openingData(root: string, batch: string) {
  if (!id.test(batch)) throw new Error("SERVICE_OPENING_INVALID");
  return path.join(runtime(root), `.opening-data-${batch}`);
}

function dir(file: string) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory()) throw new Error("SERVICE_OPENING_INVALID");
}

export function readOpening(root: string): { opening: Opening; target: string; data: string } | undefined {
  const selected = readLink(view(root));
  if (!selected) {
    for (const name of [guardName, currentName]) {
      const file = path.join(runtime(root), name);
      if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() && fs.readlinkSync(file).startsWith(`${viewName}/`))
        throw new Error("SERVICE_OPENING_INVALID");
    }
    return undefined;
  }
  if (!/^\.opening-(?:prepared|selected)-[a-f0-9-]{36}$/.test(selected)) throw new Error("SERVICE_OPENING_INVALID");
  const target = path.join(runtime(root), selected);
  dir(target);
  if (selected.startsWith(".opening-prepared-")) return undefined;
  const marker = path.join(target, markerName);
  if (!fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile()) throw new Error("SERVICE_OPENING_INVALID");
  const opening = JSON.parse(fs.readFileSync(marker, "utf8")) as Opening;
  if (!opening || opening.reason !== guardReason || typeof opening.batch_id !== "string" || !id.test(opening.batch_id) ||
      opening.generation !== selected || opening.sha256 !== seal(opening).sha256 ||
      (opening.release !== null && typeof opening.release !== "string")) throw new Error("SERVICE_OPENING_INVALID");
  const data = openingData(root, opening.batch_id);
  dir(data);
  dir(path.join(data, "stations"));
  dir(path.join(data, "sessions"));
  if (opening.release !== null) {
    const current = path.join(target, currentName);
    if (!fs.lstatSync(current, { throwIfNoEntry: false })?.isFile() ||
        readLink(path.join(runtime(root), currentName)) !== `${viewName}/${currentName}`) throw new Error("SERVICE_OPENING_INVALID");
    const selected = JSON.parse(fs.readFileSync(current, "utf8"));
    if (selected?.release !== opening.release || selected.previous !== null) throw new Error("SERVICE_OPENING_INVALID");
  }
  if (readLink(path.join(runtime(root), guardName)) !== `${viewName}/${markerName}`) throw new Error("SERVICE_OPENING_INVALID");
  return { opening, data, target };
}

export function confirmOpening(root: string, selected = readOpening(root)) {
  if (!selected) return undefined;
  fsyncPath(path.join(selected.target, markerName));
  if (selected.opening.release !== null) fsyncPath(path.join(selected.target, currentName));
  fsyncPath(selected.target);
  for (const kind of ["stations", "sessions"]) fsyncPath(path.join(selected.data, kind));
  const isolation = path.join(selected.data, "attachment-isolation.json");
  const stat = fs.lstatSync(isolation, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error("SERVICE_OPENING_INVALID");
  if (stat) fsyncPath(isolation);
  fsyncPath(selected.data);
  fsyncPath(runtime(root));
  fsyncPath(root);
  return selected;
}

export function businessDirectory(root: string, kind: "sessions" | "stations") {
  const active = readOpening(root);
  return active ? path.join(active.data, kind) : kind === "sessions" ? path.join(root, "state", kind) : path.join(root, kind);
}

export function ownerDataRoot(session: string) {
  const up = path.dirname(path.dirname(path.dirname(session)));
  if (/^\.opening-data-[a-f0-9-]{36}$/.test(path.basename(path.dirname(path.dirname(session)))) && path.basename(up) === "runtime")
    return path.dirname(up);
  return up;
}

function replaceLink(file: string, value: string) {
  const temp = path.join(path.dirname(file), `.opening-link-${randomUUID()}`);
  fs.symlinkSync(value, temp);
  try { fs.renameSync(temp, file); } finally { fs.rmSync(temp, { force: true }); }
}

function durableJson(file: string, value: unknown) {
  fs.writeFileSync(file, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600, flush: true });
}

type ReleaseSelection = { release: string; previous: string | null; opening_previous?: string };

export function publishOpening(root: string, batch: string, current: ReleaseSelection | null) {
  if (readOpening(root)) throw new Error("SERVICE_OPENING_INVALID");
  const parent = runtime(root);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const fallback = `.opening-prepared-${randomUUID()}`;
  const prior = path.join(parent, fallback);
  fs.mkdirSync(prior, { mode: 0o700 });
  if (current) durableJson(path.join(prior, currentName), current.opening_previous ? { ...current, previous: null } : current);
  fsyncPath(prior);
  // The aliases still resolve to the old selection and an absent guard until the last rename.
  replaceLink(view(root), fallback);
  fsyncPath(parent);
  if (current) replaceLink(path.join(parent, currentName), `${viewName}/${currentName}`);
  replaceLink(path.join(parent, guardName), `${viewName}/${markerName}`);
  fsyncPath(parent);
  select(root, batch, current);
}

function select(root: string, batch: string, current: ReleaseSelection | null) {
  const parent = runtime(root);
  const generation = `.opening-selected-${randomUUID()}`;
  const target = path.join(parent, generation);
  fs.mkdirSync(target, { mode: 0o700 });
  if (current) {
    const { opening_previous: _, ...visible } = current;
    durableJson(path.join(target, currentName), { ...visible, previous: null });
  }
  durableJson(path.join(target, markerName), seal({ batch_id: batch, generation, release: current?.release ?? null, reason: guardReason }));
  fsyncPath(target);
  fsyncPath(parent);
  replaceLink(view(root), generation);
  confirmOpening(root);
}

export function writeOpenedSelection(root: string, current: ReleaseSelection) {
  const selected = confirmOpening(root);
  if (!selected) return false;
  if (selected.opening.release === null) {
    replaceLink(path.join(runtime(root), currentName), `${viewName}/${currentName}`);
    fsyncPath(runtime(root));
  }
  select(root, selected.opening.batch_id, current);
  return true;
}

export function cleanOpeningStaging(root: string, active?: ReturnType<typeof readOpening>) {
  const parent = runtime(root);
  const selected = readLink(view(root));
  if (!fs.lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of fs.readdirSync(parent)) {
    if (!/^\.opening-(?:prepared|selected|data|link)-[a-f0-9-]{36}$/.test(name) ||
        name === selected || name === (active && path.basename(active.data))) continue;
    fs.rmSync(path.join(parent, name), { recursive: true, force: true });
  }
}

export function discardOpeningStaging(root: string) {
  if (readOpening(root)) throw new Error("SERVICE_OPENING_INVALID");
  const parent = runtime(root);
  const selected = readLink(view(root));
  if (selected) {
    if (fs.lstatSync(path.join(parent, currentName), { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error("SERVICE_OPENING_INVALID");
    const guard = path.join(parent, guardName);
    if (fs.lstatSync(guard, { throwIfNoEntry: false })?.isSymbolicLink() && fs.readlinkSync(guard) === `${viewName}/${markerName}`)
      fs.unlinkSync(guard);
    fsyncPath(parent);
    fs.unlinkSync(view(root));
    fsyncPath(parent);
  }
  cleanOpeningStaging(root);
}
