import { promptReviewPolicy, type PromptReviewSettings } from "./prompt-review-policy.ts";
import * as fs from 'node:fs';
import { platform } from "../platform/index.ts";
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { JAXON, current, listPresets } from '../agents/directory-store.ts';
import { DATA_ROOT } from '../root.ts';
import { isDeepStrictEqual } from 'node:util';
import type { PromiseCommit } from '../ops/promise.ts';
import { syncDirectory } from '../sessions/objects.ts';
import { fail, OpError } from '../ops/errors.ts';
import { normalizeBlockedTerms, readBlockedTerms } from '../dispatch/blocked-terms.ts';

import { coordinationFields, modeDefaults, type Coordination, type CoordinationSettings, type StationMode } from './coordination.ts';

const namePattern = /^[A-Za-z0-9_-]+$/;
const idPattern = /^stn_[a-f0-9]{32}$/;
const revisionPattern = /^rev_\d{4,}$/;
export const TEXT_LIMIT = 16 * 1024;
// station.json also carries blocked_terms; unknown or malformed extras must not
// make a published revision unreadable, so only the roster is validated here.
const roster = z.object({ agents: z.array(z.string().regex(namePattern)).min(1) })
  .refine(({ agents }) => new Set(agents).size === agents.length, 'Agent names must be unique')
  .refine(({ agents }) => !agents.includes('master'), 'master is reserved for the caller board');
const sections = ['角色编制与职责边界', '预期正向流转', '异常处理与回环准则', '放行与停手条件', '看板约定'];
const englishSections = [/roles?\b/i, /forward|happy path/i, /exception|loop/i, /release|stop/i, /boards?/i];
export const lint = (md: string) => {
  const headings = [...md.matchAll(/^\s{0,3}#{1,6}\s+(.+)$/gm)].map((m) => m[1]!);
  return { missing_sections: sections.filter((section, i) => !headings.some((h) => h.includes(section) || englishSections[i]!.test(h))) };
};
export const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
export function atomic(file: string, value: string, commit?: PromiseCommit) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, value, { mode: platform.privateFileMode, flush: true });
    publishRename(temp, file, commit);
  } finally { fs.rmSync(temp, { force: true }); }
}
function publishRename(from: string, to: string, commit?: PromiseCommit) {
  if (commit) commit(() => fs.renameSync(from, to));
  else fs.renameSync(from, to);
}
const read = (file: string) => fs.readFileSync(file, 'utf8');
export interface StationRef { station_id: string; name: string; revision: string }
export interface DuplicatedFromStation { station_id: string; revision: string }
export type LocalPrompts = Record<string, { content: string; revision: string }>;
const localPromptSchema = z.record(z.string(), z.object({ content: z.string(), revision: z.string().regex(revisionPattern) }));
function updateLocalPrompts(agents: readonly string[], revision: string, base: LocalPrompts, edits?: Record<string, string | null>): LocalPrompts {
  const members = new Set(agents);
  const prompts = new Map(Object.entries(base).filter(([agent]) => members.has(agent)));
  for (const [agent, content] of Object.entries(edits ?? {})) {
    if (agent.toLowerCase() === JAXON.toLowerCase())
      fail('INVALID_ARGUMENT', 'jaxon_station_membership_forbidden', { reason: 'jaxon_station_membership_forbidden', agent });
    if (!members.has(agent)) fail('INVALID_ARGUMENT', '', { field: 'local_prompts', agent });
    if (content === null) prompts.delete(agent);
    else prompts.set(agent, { content, revision });
  }
  return Object.fromEntries(prompts);
}
export interface StationVersion extends StationRef, CoordinationSettings { prompt_review: PromptReviewSettings; context_revision?: string; promise_revision: string; local_prompts: LocalPrompts; description: string; station_md: string; agents: string[]; blocked_terms: string[]; duplicated_from?: DuplicatedFromStation }
export interface StationCreate { mode?: StationMode; coordination?: Partial<Coordination>; name: string; description: string; station_md: string; agents: string[]; local_prompts?: Record<string, string>; blocked_terms?: string[]; duplicated_from?: DuplicatedFromStation }
export interface Snapshot extends StationRef { agents: string[]; description: string }

function parseRoster(value: unknown, publishing = false) {
  const result = roster.safeParse(value);
  if (!result.success) return fail('STATION_INVALID', 'Invalid station.json', { issues: result.error.issues });
  for (const agent of result.data.agents) {
    if (agent.toLowerCase() === JAXON.toLowerCase())
      fail("INVALID_ARGUMENT", "jaxon_station_membership_forbidden", { reason: "jaxon_station_membership_forbidden", agent });
    if (!publishing) continue;
    try { current(agent); }
    catch (e) {
      if (!(e instanceof OpError) || e.code !== 'PRESET_NOT_FOUND') throw e;
      fail('STATION_AGENT_NOT_FOUND', agent, { agent });
    }
  }
  return result.data.agents;
}

function invalid(message: string): never { return fail('STATION_INVALID', message, { issues: [message] }); }
function validate(description: string, md: string, config: unknown) {
  if (!description.trim() || /[\r\n]/.test(description)) invalid('DESCRIPTION must be one nonempty line');
  if (Buffer.byteLength(md) > TEXT_LIMIT) invalid('STATION.md exceeds 16 KiB');
  return parseRoster(config, true);
}
function parseConfig(text: string): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return invalid('station.json is not valid JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('station.json is not valid JSON');
  return value as Record<string, unknown>;
}

/** Called only under the daemon host lock. Publication is synchronous (no interleaving writers). */
const coordinationSettings = z.object(coordinationFields);
const activeCoordinationSettings = coordinationSettings.extend({ coordination_source: z.literal('explicit') });

export class StationStore {
  readonly root: string;
  constructor(root = path.join(DATA_ROOT, 'stations')) { this.root = root; }

  private dir(name: string) { return path.join(this.root, name); }
  private names() {
    if (!fs.existsSync(this.root)) return [];
    return fs.readdirSync(this.root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && namePattern.test(entry.name) && fs.existsSync(path.join(this.dir(entry.name), 'CURRENT')))
      .map((entry) => entry.name).sort();
  }

  resolve(station: string): StationRef {
    const name = idPattern.test(station)
      ? this.names().find((n) => read(path.join(this.dir(n), 'STATION_ID')).trim() === station)
      : namePattern.test(station) && fs.existsSync(path.join(this.dir(station), 'CURRENT')) ? station : undefined;
    if (!name) return fail('STATION_NOT_FOUND', station, { station });
    const dir = this.dir(name);
    const station_id = read(path.join(dir, 'STATION_ID')).trim();
    const revision = read(path.join(dir, 'CURRENT')).trim();
    if (!idPattern.test(station_id) || !revisionPattern.test(revision)) invalid('Invalid Station ID or revision pointer');
    return { station_id, name, revision };
  }

  private configFile(ref: StationRef, revision: string) {
    return path.join(this.dir(ref.name), 'revisions', revision, 'station.json');
  }

  normalizeLiveCoordination() {
    const names = this.names();
    for (const name of names) {
      const ref = this.resolve(name);
      const file = this.configFile(ref, ref.revision);
      if (!fs.lstatSync(file).isFile()) invalid('Station configuration is not a regular file');
      const config = parseConfig(read(file));
      parseRoster(config);
      if (activeCoordinationSettings.safeParse(config).success) continue;
      // Only legacy omissions are migratable. Malformed supplied values fail startup.
      const partial = coordinationSettings.partial().extend({ coordination: coordinationFields.coordination.partial().optional() });
      partial.parse(config);
      const normalized = {
        ...config,
        coordination: modeDefaults.supervision,
        creation_mode: 'supervision',
        coordination_version: typeof config.coordination_version === 'number' ? config.coordination_version : 1,
        coordination_source: 'explicit',
      };
      activeCoordinationSettings.parse(normalized);
      atomic(file, json(normalized));
      syncDirectory(path.dirname(file));
    }
    for (const name of names) {
      const ref = this.resolve(name);
      activeCoordinationSettings.parse(parseConfig(read(this.configFile(ref, ref.revision))));
    }
  }

  version(ref: StationRef, revision = ref.revision): StationVersion {
    if (!revisionPattern.test(revision)) fail('INVALID_REVISION', revision);
    const dir = this.dir(ref.name);
    const rev = path.join(dir, 'revisions', revision);
    if (!fs.existsSync(rev)) fail('REVISION_NOT_FOUND', revision);
    const station_md = read(path.join(rev, 'STATION.md'));
    if (Buffer.byteLength(station_md) > TEXT_LIMIT) invalid('STATION.md exceeds 16 KiB');
    const description = path.join(rev, 'DESCRIPTION');
    const originFile = path.join(dir, 'DUPLICATED_FROM');
    const duplicated_from = fs.existsSync(originFile) ? JSON.parse(read(originFile)) as DuplicatedFromStation : undefined;
    const config = parseConfig(read(this.configFile(ref, revision)));
    const current = read(path.join(dir, 'CURRENT')).trim();
    if (!revisionPattern.test(current)) invalid('Invalid Station revision pointer');
    const settings = revision === current ? activeCoordinationSettings.parse(config) :
      (activeCoordinationSettings.safeParse(config).data ??
        activeCoordinationSettings.parse(parseConfig(read(this.configFile(ref, current)))));
    const context_revision = typeof config.context_revision === 'string' && revisionPattern.test(config.context_revision)
      ? config.context_revision : undefined;
    const promise_revision = typeof config.promise_revision === 'string' && revisionPattern.test(config.promise_revision)
      ? config.promise_revision : revision;
    return { ...ref, revision, promise_revision, ...settings, prompt_review: promptReviewPolicy(config.creation_mode, config.prompt_review), ...(context_revision ? { context_revision } : {}), station_md, description: read(fs.existsSync(description) ? description : path.join(dir, 'DESCRIPTION')).trim(),
      agents: parseRoster(config), local_prompts: localPromptSchema.parse(config.local_prompts ?? {}), blocked_terms: readBlockedTerms(config.blocked_terms),
      ...(duplicated_from ? { duplicated_from } : {}) };
  }

  all() { return this.names().map((name) => this.version(this.resolve(name))); }
  revisions(ref: StationRef) {
    return fs.readdirSync(path.join(this.dir(ref.name), 'revisions')).filter((name) => revisionPattern.test(name))
      .sort((a, b) => Number(b.slice(4)) - Number(a.slice(4)));
  }

  snapshot(version: StationVersion): Snapshot {
    const { station_id, name, revision, agents } = version;
    const descriptions = new Map(listPresets().map((agent) => [agent.name, agent.description]));
    return { station_id, name, revision, agents, description: [
      `<station id="${station_id}" name="${name}" revision="${revision}">`, version.description,
      version.station_md, '## Members', ...agents.map((agent) => `- ${agent} — ${descriptions.get(agent) || '(no description available)'}`),
      '- master — 主控 Agent（看板 master 为公共任务说明区）', '## Boards',
      'Read boards with board_read. Members may update only their own boards with board_write.',
      'Keep conclusions and file references on boards, not transcripts or thinking. Boards never trigger actions.', '</station>',
    ].join('\n') };
  }

  private publish(dir: string, revision: string, description: string, md: string, agents: string[], blocked_terms: string[], settings: CoordinationSettings, local_prompts: LocalPrompts, promise_revision: string, prompt_review: PromptReviewSettings, context_revision?: string) {
    const revisions = path.join(dir, 'revisions');
    const temp = path.join(revisions, `.tmp-${randomUUID()}`);
    fs.mkdirSync(temp, { recursive: true });
    try {
      fs.writeFileSync(path.join(temp, 'DESCRIPTION'), description + '\n');
      fs.writeFileSync(path.join(temp, 'STATION.md'), md);
      fs.writeFileSync(path.join(temp, 'station.json'), json({ agents, blocked_terms, ...settings, local_prompts, promise_revision, prompt_review, context_revision }), { flush: true });
      fs.renameSync(temp, path.join(revisions, revision));
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }

  private createVersion({ station_id, name, revision, description, station_md: md, agents, blocked_terms, settings,
    local_prompts: prompts, prompt_review, duplicated_from }: ReturnType<StationStore['prepareCreate']>, record?: (value: StationRef) => void, commit?: PromiseCommit) {
    if (!commit) record?.({ station_id, name, revision });
    const temp = this.dir(`.tmp-${station_id}`);
    try {
      this.publish(temp, revision, description, md, agents, blocked_terms, settings, prompts, revision, prompt_review);
      atomic(path.join(temp, 'STATION_ID'), station_id + '\n');
      atomic(path.join(temp, 'DESCRIPTION'), description + '\n');
      if (duplicated_from) atomic(path.join(temp, 'DUPLICATED_FROM'), json(duplicated_from));
      atomic(path.join(temp, 'CURRENT'), revision + '\n');
      publishRename(temp, this.dir(name), commit);
      if (commit) record?.({ station_id, name, revision });
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
    return { station_id, name, revision, blocked_terms, ...settings, prompt_review, lint: lint(md) };
  }

  prepareCreate(p: StationCreate, source?: CoordinationSettings & { prompt_review?: PromptReviewSettings }, station_id = `stn_${randomUUID().replaceAll('-', '')}`) {
    if (!namePattern.test(p.name) || idPattern.test(p.name)) invalid('Invalid Station name');
    if (fs.existsSync(this.dir(p.name))) fail('STATION_EXISTS', p.name);
    if (p.mode === 'command' && p.coordination?.cue_permission !== undefined && p.coordination.cue_permission !== 'active_only')
      fail('INVALID_ARGUMENT', 'Change cue_permission after creating the command Station.', { reason: 'command_create_cue_permission_locked' });
    const mode = p.mode ?? 'supervision';
    const inherited = p.mode === undefined ? source : undefined;
    const customized = Object.keys(p.coordination ?? {}).length !== 0;
    const settings: CoordinationSettings = {
      coordination: { ...(inherited?.coordination ?? modeDefaults[mode]), ...p.coordination },
      creation_mode: customized ? 'custom' : inherited?.creation_mode ?? mode,
      coordination_version: 1,
      coordination_source: 'explicit',
    };
    const revision = 'rev_0001';
    const agents = validate(p.description, p.station_md, { agents: p.agents });
    return { station_id, name: p.name, revision, description: p.description, station_md: p.station_md, agents, settings,
      blocked_terms: normalizeBlockedTerms(p.blocked_terms ?? []), local_prompts: updateLocalPrompts(agents, revision, {}, p.local_prompts),
      prompt_review: promptReviewPolicy(settings.creation_mode, source?.prompt_review), duplicated_from: p.duplicated_from };
  }

  create(p: StationCreate, record?: (value: StationRef) => void, source?: CoordinationSettings & { prompt_review?: PromptReviewSettings }, commit?: PromiseCommit, id?: string) {
    return this.createVersion(this.prepareCreate(p, source, id), record, commit);
  }

  checkRevision(ref: StationRef, expected?: string) {
    if (expected !== undefined && expected !== ref.revision) fail('REVISION_CONFLICT', `current is ${ref.revision}`, { current_revision: ref.revision });
  }

  prepareUpdate(ref: StationRef, p: { from_revision?: string; expected_rev?: string; station_md?: string; agents?: string[]; local_prompts?: Record<string, string | null>; description?: string; blocked_terms?: string[]; coordination?: Partial<Coordination>; prompt_review?: { enabled: boolean } }) {
    this.checkRevision(ref, p.expected_rev);
    const base = this.version(ref, p.from_revision);
    const current = p.from_revision === undefined ? base : this.version(ref);
    const settings: CoordinationSettings = {
      coordination: { ...current.coordination, ...p.coordination },
      creation_mode: 'custom',
      coordination_version: current.coordination_version + Number(p.coordination !== undefined),
      coordination_source: p.coordination === undefined ? current.coordination_source : 'explicit',
    };
    const contextRevision = (p.coordination !== undefined || p.prompt_review !== undefined) && p.from_revision === undefined && p.description === undefined &&
      p.station_md === undefined && p.agents === undefined && p.local_prompts === undefined && p.blocked_terms === undefined
      ? current.context_revision ?? current.revision : undefined;
    const md = p.station_md ?? base.station_md;
    const description = p.description ?? base.description;
    const agents = contextRevision ? base.agents : validate(description, md, { agents: p.agents ?? base.agents });
    // Omitted blocked_terms inherit the base revision of this update (from_revision, else CURRENT).
    const blocked_terms = p.blocked_terms === undefined ? base.blocked_terms : normalizeBlockedTerms(p.blocked_terms);
    const revisions = this.revisions(ref);
    const revision = 'rev_' + String(Number(revisions[0]!.slice(4)) + 1).padStart(4, '0');
    const prompts = updateLocalPrompts(agents, revision, base.local_prompts, p.local_prompts);
    const prompt_review = promptReviewPolicy(settings.creation_mode, p.prompt_review ? { ...p.prompt_review, source: 'explicit' } : current.prompt_review);
    return { current, revision, revisions, settings, contextRevision, station_md: md, description, agents, blocked_terms,
      local_prompts: prompts, prompt_review };
  }

  update(ref: StationRef, p: Parameters<StationStore['prepareUpdate']>[1], record?: (value: StationRef) => void, commit?: PromiseCommit) {
    const { current, revision, revisions, settings, contextRevision, station_md: md, description, agents, blocked_terms,
      local_prompts: prompts, prompt_review } = this.prepareUpdate(ref, p);
    const dir = this.dir(ref.name);
    const promptChanged = p.station_md !== undefined || p.local_prompts !== undefined ||
      md !== current.station_md || description !== current.description ||
      !isDeepStrictEqual(agents, current.agents) || !isDeepStrictEqual(prompts, current.local_prompts);
    if (!commit) record?.({ ...ref, revision });
    // Legacy Station revisions share the root DESCRIPTION. Pin those values
    // before updating that compatibility projection; CURRENT selects the actual tuple.
    const legacy = read(path.join(dir, 'DESCRIPTION'));
    for (const old of revisions) {
      const file = path.join(dir, 'revisions', old, 'DESCRIPTION');
      if (!fs.existsSync(file)) atomic(file, legacy);
    }
    this.publish(dir, revision, description, md, agents, blocked_terms, settings, prompts,
      promptChanged ? revision : current.promise_revision, prompt_review, contextRevision);
    try { atomic(path.join(dir, 'CURRENT'), revision + '\n', commit); }
    catch (error) {
      fs.rmSync(path.join(dir, 'revisions', revision), { recursive: true, force: true });
      throw error;
    }
    if (commit) record?.({ ...ref, revision });
    if (legacy.trim() !== description) atomic(path.join(dir, 'DESCRIPTION'), description + '\n');
    return { station_id: ref.station_id, revision, blocked_terms, ...settings, prompt_review, lint: lint(md) };
  }

  delete(ref: StationRef, commit?: PromiseCommit) {
    const tomb = this.dir(`.deleted-${ref.station_id}`);
    publishRename(this.dir(ref.name), tomb, commit);
    fs.rmSync(tomb, { recursive: true, force: true });
  }
}
