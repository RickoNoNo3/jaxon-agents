import * as fs from 'node:fs';
import { platform } from "../platform/index.ts";
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { fail } from '../ops/errors.ts';
import { atomic, json, TEXT_LIMIT, type StationRef } from './station-store.ts';
import { type MemberSession, type StationActivity } from './activity.ts';

export type Writer = { kind: 'master' | 'human' | 'duplicate' } | { kind: 'member'; session_id: string };
interface Metadata { version: number; updated_at: number | null; updated_by: Writer | null; sha256: string }
const BOARD_SOFT_LIMIT = 8 * 1024;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

/** All mutations are synchronous; no awaited work can interleave the version check and commit. */
export class BoardStore {
  private activity: StationActivity;
  constructor(activity: StationActivity) { this.activity = activity; }

  private roster(ref: StationRef) { return new Set(['master', ...this.activity.roster(ref)]); }
  private directory(ref: StationRef) { return path.join(this.activity.root, ref.station_id, 'boards'); }
  private file(ref: StationRef, owner: string) { return path.join(this.directory(ref), owner); }

  private historical(ref: StationRef, owner: string) {
    return /^[A-Za-z0-9_-]+$/.test(owner) && fs.existsSync(`${this.file(ref, owner)}.meta.json`) && this.stored(ref, owner).content.length > 0;
  }

  private activeOwners(id: string) {
    const active = new Map<string, MemberSession[]>();
    for (const member of this.activity.activeMembers(id)) {
      const sessions = active.get(member.agent) ?? [];
      sessions.push(member);
      active.set(member.agent, sessions);
    }
    return active;
  }

  private knownOwners(ref: StationRef, roster: Set<string>) {
    return [...new Set([...roster, ...this.activeOwners(ref.station_id).keys(), ...this.historicalOwners(ref, roster)])];
  }

  private historicalOwners(ref: StationRef, roster: Set<string>) {
    const dir = this.directory(ref);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).flatMap((file) => {
      const owner = /^([A-Za-z0-9_-]+)\.meta\.json$/.exec(file)?.[1];
      return owner && !roster.has(owner) && this.historical(ref, owner) ? [owner] : [];
    }).sort();
  }

  private check(ref: StationRef, roster: Set<string>, owner: string) {
    if (!roster.has(owner) && !this.activeOwners(ref.station_id).has(owner) && !this.historical(ref, owner)) fail('BOARD_NOT_FOUND', owner, { owner });
  }

  private stored(ref: StationRef, owner: string, repair = true) {
    const file = this.file(ref, owner);
    const metaFile = `${file}.meta.json`;
    const metadata: Metadata = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8'))
      : { version: 0, updated_at: null, updated_by: null, sha256: hash('') };
    const body = `${file}.md`;
    const prev = `${file}.prev`;
    let content = fs.existsSync(body) ? fs.readFileSync(body, 'utf8') : '';
    if (hash(content) !== metadata.sha256) {
      // A daemon may have died after publishing the body but before committing the version.
      const backup = fs.existsSync(prev) ? fs.readFileSync(prev, 'utf8') : '';
      if (hash(backup) !== metadata.sha256) fail('BOARD_CORRUPT', owner, { owner });
      if (repair) atomic(body, backup);
      content = backup;
    }
    if (repair && fs.existsSync(prev)) fs.rmSync(prev);
    return { owner, content, version: metadata.version, updated_at: metadata.updated_at, updated_by: metadata.updated_by };
  }

  ensure(ref: StationRef) {
    for (const owner of this.roster(ref)) {
      const file = this.file(ref, owner);
      if (fs.existsSync(`${file}.meta.json`)) continue;
      platform.createPrivateDirectory(path.dirname(file));
      atomic(`${file}.md`, '');
      atomic(`${file}.meta.json`, json({ version: 0, updated_at: null, updated_by: null, sha256: hash('') }));
    }
  }

  own(ref: StationRef, owner: string) { return this.stored(ref, owner); }

  /** Pure source read for duplication: no repair, cleanup, metadata update, or .prev removal. */
  contentForDuplicate(ref: StationRef, owner: string) {
    const file = `${this.file(ref, owner)}.md`;
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  }

  read(ref: StationRef, owner?: string) {
    const roster = this.roster(ref);
    if (owner !== undefined) {
      const versioned = /^([A-Za-z0-9_-]+)@(\d{1,15})$/.exec(owner);
      if (versioned) {
        const board = this.dispatchBoard(ref, versioned[1]!, Number(versioned[2]));
        return board ? { board } : fail('BOARD_NOT_FOUND', owner, { owner });
      }
      this.check(ref, roster, owner);
      return { board: this.stored(ref, owner) };
    }
    return { boards: this.snapshot(ref, roster).map(({ content, ...meta }) => meta) };
  }

  /** Read indices and bodies together for the console's live projection. */
  snapshot(ref: StationRef, roster = this.roster(ref)) {
    const active = this.activeOwners(ref.station_id);
    return this.knownOwners(ref, roster).map((owner) => {
      const board = this.stored(ref, owner);
      const sessions = active.get(owner) ?? [];
      return { ...board, bytes: Buffer.byteLength(board.content), in_roster: roster.has(owner), owner_active: sessions.length > 0,
        active_sessions: sessions.map((member) => ({ session_id: member.session_id })),
        ...(sessions[0] ? { owner_session_id: sessions[0].session_id } : {}) };
    });
  }

  private versions(ref: StationRef, owner: string) { return path.join(this.directory(ref), 'versions', owner); }

  /** Independent references and relay checks must not repair or mutate boards on rejection. */
  dispatchBoard(ref: StationRef, owner: string, version?: number) {
    if (!/^[A-Za-z0-9_-]+$/.test(owner)) return;
    const live = this.stored(ref, owner, false);
    if (version === undefined || live.version === version) {
      if (live.version || this.roster(ref).has(owner) || this.activeOwners(ref.station_id).has(owner)) return live;
      return;
    }
    return this.archived(ref, owner, version);
  }

  private archived(ref: StationRef, owner: string, version: number): ReturnType<BoardStore['stored']> | undefined {
    try { return JSON.parse(fs.readFileSync(path.join(this.versions(ref, owner), `${version}.json`), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }

  dispatchBoardTexts(ref: StationRef, target: string, since: number) {
    const dir = this.directory(ref);
    const versions = path.join(dir, 'versions');
    const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    const owners = new Set([
      ...this.roster(ref), ...this.activeOwners(ref.station_id).keys(),
      ...names.flatMap(name => /^([A-Za-z0-9_-]+)\.meta\.json$/.exec(name)?.[1] ?? []),
    ]);
    const texts: string[] = [];
    for (const owner of owners) {
      if (owner === 'master' || owner === target) continue;
      const current = this.stored(ref, owner, false);
      if (current.content && (current.updated_at ?? 0) >= since) texts.push(current.content);
      if (!fs.existsSync(versions) || !fs.existsSync(this.versions(ref, owner))) continue;
      const candidates = fs.readdirSync(this.versions(ref, owner)).filter(name => /^\d+\.json$/.test(name));
      for (const name of candidates) {
        const filename = path.join(this.versions(ref, owner), name);
        if ((fs.statSync(filename, { throwIfNoEntry: false })?.mtimeMs ?? -Infinity) < since) continue;
        const prior = this.archived(ref, owner, Number.parseInt(name, 10));
        if (prior?.content && (prior.updated_at ?? 0) >= since) texts.push(prior.content);
      }
    }
    return texts;
  }

  private replace(ref: StationRef, owner: string, content: string, writer: Writer, expected?: number,
    record?: (result: { owner: string; version: number }) => void) {
    const bytes = Buffer.byteLength(content);
    if (bytes > TEXT_LIMIT) fail('BOARD_TOO_LARGE', 'Board content exceeds 16 KiB', { bytes, limit: TEXT_LIMIT });
    const current = this.stored(ref, owner);
    if (expected !== undefined && expected !== current.version)
      fail('BOARD_VERSION_CONFLICT', owner, { owner, current_version: current.version, current_content: current.content });
    const version = current.version + 1;
    const warning = bytes > BOARD_SOFT_LIMIT ? {
      code: 'BOARD_SOFT_LIMIT',
      bytes,
      soft_limit_bytes: BOARD_SOFT_LIMIT,
      message: 'Board saved. It exceeds the 8 KiB recommended size; keep conclusions and links, and move lengthy detail elsewhere.',
    } : undefined;
    const result = { owner, version, ...(warning ? { warning } : {}) };
    record?.(result);
    const file = this.file(ref, owner);
    platform.createPrivateDirectory(path.dirname(file));
    const versions = this.versions(ref, owner);
    platform.createPrivateDirectory(versions);
    const archived = path.join(versions, `${current.version}.json`);
    if (!fs.existsSync(archived)) atomic(archived, json(current));
    atomic(`${file}.prev`, current.content);
    atomic(`${file}.md`, content);
    atomic(`${file}.meta.json`, json({ version, updated_at: Date.now(), updated_by: writer, sha256: hash(content) }));
    fs.rmSync(`${file}.prev`);
    return result;
  }

  write(ref: StationRef, owner: string, content: string, writer: Writer, expected?: number,
    record?: (result: { owner: string; version: number }) => void) {
    // Member identity and board ownership have already been bound in OperationsCore.
    // A legacy member may write its own board even if an empty one is not indexed.
    if (writer.kind !== 'member') this.check(ref, this.roster(ref), owner);
    return this.replace(ref, owner, content, writer, expected, record);
  }

  clear(ref: StationRef, owners: string[] | undefined, writer: { kind: 'master' | 'human' },
    record?: (result: { cleared: string[]; skipped: { owner: string; reason: 'owner_active' }[] }) => void) {
    const roster = this.roster(ref);
    const targets = [...new Set(owners ?? this.knownOwners(ref, roster))];
    if (owners) targets.forEach((owner) => this.check(ref, roster, owner));
    const active = new Set(this.activeOwners(ref.station_id).keys());
    const cleared: string[] = [];
    const skipped: { owner: string; reason: 'owner_active' }[] = [];
    for (const owner of targets) {
      if (writer.kind === 'master' && active.has(owner)) skipped.push({ owner, reason: 'owner_active' });
      else cleared.push(owner);
    }
    for (const owner of cleared) this.stored(ref, owner); // Validate all existing bodies before allocating the write.
    const result = { cleared, skipped };
    record?.(result);
    for (const owner of cleared) this.replace(ref, owner, '', writer);
    return result;
  }
}
