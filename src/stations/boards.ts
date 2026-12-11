import * as fs from 'node:fs';
import { platform } from "../platform/index.ts";
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import type { PromiseCommit } from '../ops/promise.ts';
import { fail } from '../ops/errors.ts';
import { atomic, json, TEXT_LIMIT, type StationRef } from './station-store.ts';
import { type MemberSession, type StationActivity } from './activity.ts';
import type { ContextAck } from './context-blocks.ts';

export type Writer = { kind: 'master' | 'human' | 'duplicate' } | { kind: 'member'; session_id: string };
interface Metadata { version: number; updated_at: number | null; updated_by: Writer | null; sha256: string }
type SessionWriter = Extract<Writer, { kind: 'member' }> | { kind: 'human' | 'master'; session_id: string };
export type SelfWrite = { baseline_epoch: number; tool_call_id: string };
type SessionEntry = { session_id: string; content: string; version: number; updated_at: number | null; updated_by: SessionWriter | null;
  context_baseline_ack?: ContextAck & SelfWrite };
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

  private entryDirectory(ref: StationRef, owner: string) {
    return path.join(this.directory(ref), 'sessions', owner);
  }

  private entryFile(ref: StationRef, owner: string, session_id: string) {
    if (!/^[A-Za-z0-9_-]+$/.test(owner) || !/^ses_[A-Za-z0-9_-]+$/.test(session_id))
      fail('BOARD_FORBIDDEN', owner, { owner });
    return path.join(this.entryDirectory(ref, owner), `${session_id}.json`);
  }

  sessionEntry(ref: StationRef, owner: string, session_id: string, legacy?: ReturnType<BoardStore['stored']>): SessionEntry {
    try { return JSON.parse(fs.readFileSync(this.entryFile(ref, owner, session_id), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    legacy ??= this.stored(ref, owner);
    if (legacy.updated_by?.kind === 'member' && legacy.updated_by.session_id === session_id)
      return { session_id, content: legacy.content, version: legacy.version, updated_at: legacy.updated_at, updated_by: legacy.updated_by };
    return { session_id, content: '', version: 0, updated_at: null, updated_by: null };
  }

  private roleView(ref: StationRef, owner: string, members: MemberSession[], repair = true) {
    const legacy = this.stored(ref, owner, repair);
    const sessions = members.map(({ session_id, status }) => {
      const { context_baseline_ack: _, ...entry } = this.sessionEntry(ref, owner, session_id, legacy);
      return { ...entry, status: status === 'running' ? 'running' as const : 'idle' as const };
    }).sort((a, b) => (a.updated_at ?? 0) - (b.updated_at ?? 0) || a.session_id.localeCompare(b.session_id));
    const content = owner === 'master' ? legacy.content :
      sessions.map(entry => `[${entry.session_id}]\n${entry.content}`).join('\n\n');
    const latest = sessions.at(-1);
    const metadata = owner === 'master' ? legacy :
      { owner, version: 0, updated_at: latest?.updated_at ?? null, updated_by: latest?.updated_by ?? null };
    return { ...metadata, content, sessions, is_empty: owner === 'master' ? !content : !sessions.length };
  }

  private entryHistory(ref: StationRef, owner: string, sessionId: string) {
    return this.entryFile(ref, owner, sessionId).slice(0, -'.json'.length);
  }

  activeEntry(ref: StationRef, sessionId: string, owner?: string) {
    const session = this.activity.activeMembers(ref.station_id).find(member => member.session_id === sessionId &&
      (owner === undefined || member.agent === owner));
    if (!session) return fail('BOARD_NOT_FOUND', sessionId, { session_id: sessionId, owner });
    const { context_baseline_ack: _, ...entry } = this.sessionEntry(ref, session.agent, sessionId);
    return { owner: session.agent, status: session.status === 'running' ? 'running' as const : 'idle' as const, ...entry };
  }

  writeSession(ref: StationRef, owner: string, content: string, writer: SessionWriter, expected?: number,
    record?: (result: { owner: string; version: number; session_id: string }) => void, self?: SelfWrite) {
    const { session_id } = writer;
    const bytes = this.checkSize(content);
    const current = this.sessionEntry(ref, owner, session_id);
    if (expected !== undefined && expected !== current.version)
      fail('BOARD_VERSION_CONFLICT', owner, { owner, session_id, current_version: current.version, current_content: current.content });
    const version = current.version + 1;
    const result = { owner, session_id, version, ...this.sizeWarning(bytes, 2048) };
    record?.(result);
    const file = this.entryFile(ref, owner, session_id);
    platform.createPrivateDirectory(path.dirname(file));
    if (current.version > 0) {
      const history = this.entryHistory(ref, owner, session_id);
      platform.createPrivateDirectory(history);
      atomic(path.join(history, `${current.version}.json`), json(current));
    }
    const context_baseline_ack = self && writer.kind === 'member' ? { ...self, id: `your_board:${session_id}`, version,
      state: content ? 'present' : 'deleted', self_write: true } : undefined;
    atomic(file, json({ session_id, version, content, updated_at: Date.now(), updated_by: writer, context_baseline_ack }));
    return result;
  }

  selfWriteAck(ref: StationRef, owner: string, sessionId: string, epoch: number, visible: ReadonlySet<string>) {
    const current = this.sessionEntry(ref, owner, sessionId);
    const eligible = (entry: SessionEntry) => {
      const ack = entry.context_baseline_ack;
      return ack?.baseline_epoch === epoch && visible.has(ack.tool_call_id) ? ack : undefined;
    };
    const latest = eligible(current);
    if (latest || !visible.size) return latest;
    const history = this.entryHistory(ref, owner, sessionId);
    if (!fs.existsSync(history)) return;
    for (const version of fs.readdirSync(history).flatMap(f => /^\d+\.json$/.test(f) ? [Number(f.split('.')[0])] : []).sort((a,b) => b-a)) {
      const ack = eligible(JSON.parse(fs.readFileSync(path.join(history, `${version}.json`), 'utf8')));
      if (ack) return ack;
    }
  }

  /** Pure source read for duplication: no repair, cleanup, metadata update, or .prev removal. */
  contentForDuplicate(ref: StationRef, owner: string) {
    const file = `${this.file(ref, owner)}.md`;
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  }

  read(ref: StationRef, owner?: string, sessionId?: string) {
    if (sessionId !== undefined) return { board: this.activeEntry(ref, sessionId, owner) };
    const roster = this.roster(ref);
    if (owner !== undefined) {
      this.check(ref, roster, owner);
      if (owner === 'master') return { board: this.stored(ref, owner) };
      return { board: this.roleView(ref, owner, this.activeOwners(ref.station_id).get(owner) ?? []) };
    }
    return { boards: this.snapshot(ref, roster).map(({ content, sessions, is_empty, ...meta }) => meta) };
  }

  /** Read indices and bodies together for the console's live projection. */
  snapshot(ref: StationRef, roster = this.roster(ref)) {
    const active = this.activeOwners(ref.station_id);
    return this.knownOwners(ref, roster).map((owner) => {
      const sessions = active.get(owner) ?? [];
      const board = this.roleView(ref, owner, sessions);
      return { ...board, bytes: Buffer.byteLength(board.content), in_roster: roster.has(owner), owner_active: sessions.length > 0,
        active_sessions: board.sessions.map(({ content, ...entry }) => entry),
        ...(board.sessions[0] ? { owner_session_id: board.sessions[0].session_id } : {}) };
    });
  }

  private versions(ref: StationRef, owner: string) { return path.join(this.directory(ref), 'versions', owner); }

  /** Independent references and relay checks must not repair or mutate boards on rejection. */
  dispatchBoard(ref: StationRef, owner: string, version?: number) {
    if (owner !== 'master') {
      const active = this.activeOwners(ref.station_id);
      if (owner.includes('/') || owner.startsWith('ses_')) {
        const [role, session] = owner.includes('/') ? owner.split('/') : [undefined, owner];
        const member = (role ? active.get(role) ?? [] : [...active.values()].flat()).find(item => item.session_id === session);
        if (!member) return;
        const entry = this.sessionEntry(ref, member.agent, member.session_id, this.stored(ref, member.agent, false));
        return version === undefined || entry.version === version ? entry : undefined;
      }
      const members = active.get(owner);
      return version === undefined && members?.length ? this.roleView(ref, owner, members, false) : undefined;
    }
    const live = this.stored(ref, owner, false);
    return version === undefined || live.version === version ? live : undefined;
  }

  private archived(ref: StationRef, owner: string, version: number): ReturnType<BoardStore['stored']> | undefined {
    try { return JSON.parse(fs.readFileSync(path.join(this.versions(ref, owner), `${version}.json`), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }

  dispatchBoardTexts(ref: StationRef, target: string | undefined, since: number) {
    const dir = this.directory(ref);
    const versions = path.join(dir, 'versions');
    const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    const owners = new Set([
      ...this.roster(ref), ...this.activeOwners(ref.station_id).keys(),
      ...names.flatMap(name => /^([A-Za-z0-9_-]+)\.meta\.json$/.exec(name)?.[1] ?? []),
    ]);
    const texts: string[] = [];
    const sessionRoot = path.join(dir, 'sessions');
    if (fs.existsSync(sessionRoot)) {
      for (const owner of fs.readdirSync(sessionRoot)) if (/^[A-Za-z0-9_-]+$/.test(owner)) owners.add(owner);
    }
    for (const owner of owners) {
      if (owner === 'master') continue;
      const current = this.stored(ref, owner, false);
      const directory = this.entryDirectory(ref, owner);
      const collect = (file: string) => {
        if ((fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? -Infinity) < since) return;
        const entry: SessionEntry = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (entry.session_id !== target && entry.content && (entry.updated_at ?? 0) >= since) texts.push(entry.content);
      };
      if (fs.existsSync(directory)) {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
          if (entry.isFile() && /^ses_[A-Za-z0-9_-]+\.json$/.test(entry.name)) collect(path.join(directory, entry.name));
          if (entry.isDirectory() && /^ses_[A-Za-z0-9_-]+$/.test(entry.name)) {
            const history = path.join(directory, entry.name);
            for (const name of fs.readdirSync(history)) if (/^\d+\.json$/.test(name)) collect(path.join(history, name));
          }
        }
      }
      if (!(current.updated_by?.kind === 'member' && current.updated_by.session_id === target) && current.content && (current.updated_at ?? 0) >= since) texts.push(current.content);
      if (!fs.existsSync(versions) || !fs.existsSync(this.versions(ref, owner))) continue;
      const candidates = fs.readdirSync(this.versions(ref, owner)).filter(name => /^\d+\.json$/.test(name));
      for (const name of candidates) {
        const filename = path.join(this.versions(ref, owner), name);
        if ((fs.statSync(filename, { throwIfNoEntry: false })?.mtimeMs ?? -Infinity) < since) continue;
        const prior = this.archived(ref, owner, Number.parseInt(name, 10));
        if (!(prior?.updated_by?.kind === 'member' && prior.updated_by.session_id === target) && prior?.content && (prior.updated_at ?? 0) >= since) texts.push(prior.content);
      }
    }
    return texts;
  }

  private checkSize(content: string) {
    const bytes = Buffer.byteLength(content);
    if (bytes > TEXT_LIMIT) fail('BOARD_TOO_LARGE', 'Board content exceeds 16 KiB', { bytes, limit: TEXT_LIMIT });
    return bytes;
  }

  private sizeWarning(bytes: number, limit = 4096) {
    return bytes > limit ? { warning: {
      code: 'BOARD_SOFT_LIMIT',
      bytes,
      soft_limit_bytes: limit,
      message: '请归档或瘦身',
    } } : {};
  }

  private replace(ref: StationRef, owner: string, content: string, writer: Writer, expected?: number,
    record?: (result: { owner: string; version: number }) => void, commit?: PromiseCommit) {
    const bytes = this.checkSize(content);
    const current = this.stored(ref, owner);
    if (expected !== undefined && expected !== current.version)
      fail('BOARD_VERSION_CONFLICT', owner, { owner, current_version: current.version, current_content: current.content });
    const version = current.version + 1;
    const result = { owner, version, ...this.sizeWarning(bytes) };
    if (!commit) record?.(result);
    const file = this.file(ref, owner);
    platform.createPrivateDirectory(path.dirname(file));
    const versions = this.versions(ref, owner);
    platform.createPrivateDirectory(versions);
    const archived = path.join(versions, `${current.version}.json`);
    const newArchive = !fs.existsSync(archived);
    if (newArchive) atomic(archived, json(current));
    atomic(`${file}.prev`, current.content);
    try {
      atomic(`${file}.md`, content);
      atomic(`${file}.meta.json`, json({ version, updated_at: Date.now(), updated_by: writer, sha256: hash(content) }), commit);
    } catch (error) {
      if (commit) {
        this.stored(ref, owner);
        if (newArchive) fs.rmSync(archived, { force: true });
      }
      throw error;
    }
    if (commit) record?.(result);
    fs.rmSync(`${file}.prev`);
    return result;
  }

  write(ref: StationRef, owner: string, content: string, writer: Exclude<Writer, { kind: 'member' }>, expected?: number,
    record?: (result: { owner: string; version: number }) => void, commit?: PromiseCommit) {
    this.check(ref, this.roster(ref), owner);
    return this.replace(ref, owner, content, writer, expected, record, commit);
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
      if (active.has(owner)) skipped.push({ owner, reason: 'owner_active' });
      else cleared.push(owner);
    }
    for (const owner of cleared) this.stored(ref, owner); // Validate all existing bodies before allocating the write.
    const result = { cleared, skipped };
    record?.(result);
    for (const owner of cleared) {
      this.replace(ref, owner, '', writer);
      const dir = this.entryDirectory(ref, owner);
      if (fs.existsSync(dir)) for (const file of fs.readdirSync(dir)) {
        const match = /^(ses_[A-Za-z0-9_-]+)\.json$/.exec(file);
        if (!match) continue;
        const session_id = match[1]!;
        const entry = this.sessionEntry(ref, owner, session_id);
        if (!entry.content) continue;
        atomic(path.join(dir, file), json({ session_id, content: '', version: entry.version + 1,
          updated_at: Date.now(), updated_by: { ...writer, session_id } }));
      }
    }
    return result;
  }
}
