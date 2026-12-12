import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { compareVersions, diskSchema, readCurrent } from "../launcher.ts";
import { legacyGeneration, readOpening, readOpeningBinding, writeOpeningBinding, type OpeningBinding } from "./opening-state.ts";
import { containsConvertedMedia } from "./hotfix-media.ts";
import { file, readBoots, readOptional, releaseFor, upgradeWindowError } from "./store.ts";

const present = (file: string) => Boolean(fs.lstatSync(file, { throwIfNoEntry: false }));
export const restoreOpeningBackup = (cause?: unknown) => Object.assign(upgradeWindowError("SERVICE_OPENING_RESTORE_BACKUP"), { cause });

type Generation =
  | { kind: "selected"; active: NonNullable<ReturnType<typeof readOpening>>; binding: OpeningBinding }
  | { kind: "legacy" | "clean"; legacy: string; binding?: OpeningBinding };

export function previousSourceVersion(version: string) {
  const match = /^(\d+\.\d+\.\d+-hotfix\.)(\d+)$/.exec(version);
  return match && Number(match[2]) > 1 ? match[1] + (Number(match[2]) - 1) : undefined;
}

export function openingGeneration(root: string, version: string, release?: string): Generation {
  try {
    const active = readOpening(root);
    const binding = readOpeningBinding(root);
    if (active) {
      if (active.opening.release !== (release ?? null) || binding?.batch_id !== active.opening.batch_id ||
          binding.mode !== (release ? "npm" : "source")) throw restoreOpeningBackup();
      return { kind: "selected", active, binding };
    }
    const legacy = legacyGeneration(root);
    const legacyState = () => {
      if (containsConvertedMedia(root)) throw restoreOpeningBackup();
      return { kind: "legacy" as const, legacy, binding };
    };
    const state = path.join(root, "state");
    const stations = path.join(root, "stations");
    const daemon = path.join(state, "daemon.json");
    const schema = path.join(state, "schema.json");
    const legacyObjects = path.join(state, "attachment-objects");
    if (release) {
      const selected = readCurrent(root);
      if (selected?.marker.id !== release) throw restoreOpeningBackup();
      const all = readBoots(root);
      const current = selected.current;
      if (all.some(b => b.release === release && (b.handoff_id && b.handoff_id === current.handoff_id ||
            b.spawned_at >= Date.parse(current.committed_at)) && (b.state === "healthy" || b.state === "stable" || b.stable_at !== undefined)))
        throw restoreOpeningBackup();
      if (binding) {
        if (binding.pre_switch_generation !== legacy || binding.mode !== "npm" || binding.target_version !== version || binding.stabilized_at !== undefined ||
            (!binding.clean && !current.previous)) throw restoreOpeningBackup();
        return binding.clean ? { kind: "clean", legacy, binding } : legacyState();
      }
      if (current.previous && compareVersions(releaseFor(root, current.previous).version, version) < 0 &&
          present(file(root, "boots.json"))) return legacyState();
      if (!current.previous && all.every(b => b.release === release) &&
          ![stations, daemon, schema, legacyObjects, path.join(state, "sessions")].some(present)) return { kind: "clean", legacy };
    } else {
      const old = readOptional<{ mode?: string; version?: string }>(daemon);
      if (binding) {
        if (binding.pre_switch_generation !== legacy || binding.mode !== "source" || binding.target_version !== version || binding.stabilized_at !== undefined ||
            (old && (old.mode !== "source" || old.version !== previousSourceVersion(version))))
          throw restoreOpeningBackup();
        return binding.clean ? { kind: "clean", legacy, binding } : legacyState();
      }
      if (![stations, state, path.join(root, "objects")].some(present)) return { kind: "clean", legacy };
      if (old?.mode === "source" && old.version !== undefined && old.version === previousSourceVersion(version) &&
          present(schema) && diskSchema(root) === 1) return legacyState();
    }
  } catch (error) {
    if ((error as Error).message === restoreOpeningBackup().message) throw error;
    throw restoreOpeningBackup(error);
  }
  throw restoreOpeningBackup();
}

export function prepareOpening(root: string, generation: Extract<Generation, { legacy: string }>, version: string, release?: string) {
  if (generation.binding) return generation.binding;
  const batch_id = randomUUID();
  const binding: OpeningBinding = {
    pre_switch_generation: generation.legacy,
    target_generation: `.opening-selected-${batch_id}`,
    batch_id,
    target_version: version,
    mode: release ? "npm" : "source",
    clean: generation.kind === "clean",
    ...(!release ? { first_attempt_at: Date.now() } : {}),
  };
  writeOpeningBinding(root, binding);
  return binding;
}

export function sourceFirstAttempt(binding: OpeningBinding) {
  if (binding.stabilized_at !== undefined) {
    if (!Number.isSafeInteger(binding.stabilized_at) || binding.stabilized_at <= 0 || binding.stabilized_at > Date.now())
      throw upgradeWindowError("FIRST_ATTEMPT_UNAVAILABLE");
    return null;
  }
  const first = binding.first_attempt_at;
  if (first === undefined || !Number.isSafeInteger(first) || first <= 0 || first > Date.now())
    throw upgradeWindowError("FIRST_ATTEMPT_UNAVAILABLE");
  return binding.clean ? null : first;
}
