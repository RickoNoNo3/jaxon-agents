import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { STATE } from '../agents/directory-store.ts';
import { fail } from '../ops/errors.ts';
import type { ActivityRegistry } from '../daemon/activity.ts';
import { atomic, json, type Snapshot, type StationRef, type StationStore, type StationVersion } from './station-store.ts';

export const stationRef = ({ station_id, name, revision }: StationRef): StationRef => ({ station_id, name, revision });
export interface MemberSession {
  session_id: string;
  agent: string;
  status: string;
  station?: StationRef & { seat?: boolean };
  renewal?: boolean;
}
export type SeatMode = 'claim' | 'renew' | 'none';
export const MAX_INDEPENDENT = 4;
export const isSeatSession = (member: MemberSession) => member.station?.seat ?? true;
export type MemberCredentials = { session_id?: string; instance_id?: string; member_token?: string };
const busyStates = new Set(['starting', 'running', 'stopping', 'waiting_input']);
const activeStates = new Set([...busyStates, 'idle']);
export interface StationStatus {
  state: 'cold' | 'warm' | 'active' | 'queued';
  delivery_state: 'cold' | 'delivered' | 'revised';
}
type Delivery = { state: StationStatus['delivery_state']; snapshot?: Snapshot; claimed?: boolean };
export interface RevisedDelivery {
  consume: () => ReturnType<typeof stationContext>;
  release: () => void;
}
export const stationContext = (s: Snapshot, reason: 'cold_start' | 'requested' | 'revised') => ({ ...stationRef(s), reason, description: s.description });
export interface StationPending {
  current_revision: string;
  target_revision: string;
  join: string[];
  leave: string[];
  rules_changed: boolean;
  blocked_by: { session_id: string; agent: string; status: string; reason: 'busy_turn' | 'must_close_to_leave' }[];
}
interface ActiveMeta {
  revision: string;
  agents: string[];
  activated_at: number;
  switched_at?: number;
  sha256?: string;
}
interface Active { snapshot: Snapshot; meta: ActiveMeta; station_md: string; station_description: string }
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

/** All Station transitions, admissions and board writes run synchronously under the daemon host lock. */
export class StationActivity {
  private delivery = new Map<string, Delivery>();
  private snapshots = new Map<string, Active>();
  private admissions = new Set<MemberSession>();
  private store: StationStore;
  private metadata: () => MemberSession[];
  readonly root: string;
  onChange?: (id: string) => void;

  private readonly admission?: ActivityRegistry;

  constructor(store: StationStore, metadata: () => MemberSession[], root = path.join(STATE, 'stations'), admission?: ActivityRegistry) {
    this.admission = admission;
    this.store = store;
    this.metadata = metadata;
    this.root = root;
    const active = new Set(metadata().filter((m) => activeStates.has(m.status)).map((m) => m.station?.station_id));
    if (fs.existsSync(root)) for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && !active.has(entry.name)) fs.rmSync(this.activeDir(entry.name), { recursive: true, force: true });
    }
  }

  members(id: string) { return this.metadata().filter((m) => m.station?.station_id === id && m.status !== 'closed'); }
  activeMembers(id: string) { return this.members(id).filter((m) => activeStates.has(m.status)); }
  private admitting(id: string) { return [...this.admissions].filter((m) => m.station?.station_id === id); }
  private renewing(id: string) { return this.admitting(id).some((member) => member.renewal); }
  inUse(id: string) {
    const members = this.members(id);
    const seen = new Set(members.map((m) => m.session_id));
    for (const pending of this.admitting(id)) if (!seen.has(pending.session_id)) {
      seen.add(pending.session_id);
      members.push(pending);
    }
    return members;
  }

  admitStart(ref: StationRef, agent: string, session_id: string, options: { reportPending: boolean; seat: SeatMode }) {
    const pending = this.pending(ref);
    const agents = this.roster(ref).filter((a) => !pending?.leave.includes(a));
    if (!agents.includes(agent)) fail('AGENT_NOT_IN_STATION', agent, { station_id: ref.station_id, agent, agents,
      ...(options.reportPending && pending && (pending.join.includes(agent) || pending.leave.includes(agent)) ? { station_pending: pending } : {}) });
    const existing = this.inUse(ref.station_id).filter((m) => m.agent === agent);
    const currentSeat = existing.find(isSeatSession);
    if (options.seat === 'none') {
      const independent = existing.filter((m) => !isSeatSession(m));
      if (independent.length >= MAX_INDEPENDENT) fail('STATION_SESSION_LIMIT', `${agent} already has ${MAX_INDEPENDENT} independent sessions`, {
        limit: MAX_INDEPENDENT, sessions: independent.map((m) => m.session_id),
      });
    } else if (currentSeat && options.seat === 'claim') {
      fail('STATION_AGENT_TAKEN', agent, { station_id: ref.station_id, agent, session_id: currentSeat.session_id, status: currentSeat.status,
        options: ['session_send', 'seat:renew', 'seat:none'],
        advice: 'Use session_send to continue the seat, seat:renew to replace stale context, or seat:none for an independent session.' });
    } else if (currentSeat && options.seat === 'renew' && !['idle', 'dormant', 'failed'].includes(currentSeat.status)) {
      fail('STATION_SEAT_BUSY', 'The current seat session is busy', { session_id: currentSeat.session_id, status: currentSeat.status });
    }
    const seat = options.seat !== 'none';
    const admission: MemberSession = { session_id, agent, status: 'pending', renewal: options.seat === 'renew' && Boolean(currentSeat), station: { ...ref, seat } };
    this.admissions.add(admission);
    this.onChange?.(ref.station_id);
    return { release: () => this.release(ref, admission), renewed: options.seat === 'renew' ? currentSeat : undefined };
  }

  admit(ref: StationRef, agent: string, session_id: string, start?: { reportPending: boolean }) {
    if (start) return this.admitStart(ref, agent, session_id, { ...start, seat: 'claim' }).release;
    const admission = { session_id, agent, status: 'pending', station: ref };
    this.admissions.add(admission);
    this.onChange?.(ref.station_id);
    return () => this.release(ref, admission);
  }

  private release(ref: StationRef, admission: MemberSession) {
    if (!this.admissions.delete(admission)) return;
    // Always publish a blocker change, even if another member still blocks the switch.
    this.reconsider(ref);
  }

  /** If the previous activation ended during creation, the next activation uses CURRENT. */
  validateAdmittedStart(ref: StationRef, agent: string) {
    const agents = this.roster(ref);
    if (!agents.includes(agent)) fail('AGENT_NOT_IN_STATION', agent, { station_id: ref.station_id, agent, agents });
  }

  private currentVersion(ref: StationRef) {
    const current = this.store.resolve(ref.name);
    if (current.station_id !== ref.station_id) fail('STATION_NOT_FOUND', ref.station_id, { station: ref.station_id });
    return this.store.version(current);
  }

  private activeDir(id: string) { return path.join(this.root, id, 'active'); }
  private discard(file: string, recursive = false) {
    try { fs.rmSync(file, { recursive, force: true }); }
    catch (error) { console.error('Cleaning Station projection', file, error); }
  }

  private commit(version: StationVersion, previous?: Active) {
    const snapshot = this.store.snapshot(version);
    const now = Date.now();
    const meta: ActiveMeta = { revision: snapshot.revision, agents: snapshot.agents,
      activated_at: previous?.meta.activated_at ?? now, ...(previous ? { switched_at: now } : {}), sha256: hash(snapshot.description) };
    const dir = this.activeDir(version.station_id);
    const body = path.join(dir, 'description.md');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (previous) atomic(`${body}.prev`, previous.snapshot.description);
    atomic(body, snapshot.description);
    atomic(path.join(dir, 'meta.json'), json(meta));
    if (previous) this.discard(`${body}.prev`);
    const active: Active = { snapshot, meta, station_md: version.station_md, station_description: version.description };
    this.snapshots.set(version.station_id, active);
    return active;
  }

  private activeSnapshot(ref: StationRef) {
    const existing = this.snapshots.get(ref.station_id);
    if (existing) return existing;
    const dir = this.activeDir(ref.station_id);
    const file = path.join(dir, 'meta.json');
    if (!fs.existsSync(file)) return this.commit(this.currentVersion(ref));
    // Meta is the commit point. A crash between the two renames must not
    // accidentally use the uncommitted rules or roster during turn recovery.
    const meta: ActiveMeta = JSON.parse(fs.readFileSync(file, 'utf8'));
    const version = this.store.version(ref, meta.revision);
    const body = path.join(dir, 'description.md');
    const read = (p: string) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined;
    const matches = (text: string | undefined): text is string => text !== undefined && (meta.sha256 !== undefined
      ? hash(text) === meta.sha256 : text.startsWith(`<station id="${ref.station_id}" name="${ref.name}" revision="${meta.revision}">\n`));
    const written = read(body);
    const backup = matches(written) ? undefined : read(`${body}.prev`);
    const description = matches(written) ? written : matches(backup) ? backup : this.store.snapshot({ ...version, agents: meta.agents }).description;
    if (description !== written) {
      atomic(body, description);
      meta.sha256 = hash(description);
      atomic(file, json(meta));
    }
    this.discard(`${body}.prev`);
    const snapshot = { ...stationRef(version), agents: meta.agents, description };
    const active: Active = { snapshot, meta, station_md: version.station_md, station_description: description.split('\n', 2)[1]! };
    this.snapshots.set(ref.station_id, active);
    return active;
  }

  /** The supervisor calls this just before launch exposes the new instance and token. */
  launching(ref: StationRef) {
    const active = this.frozenState(ref) ?? this.commit(this.currentVersion(ref));
    return stationRef(active.snapshot);
  }

  statusChanged(ref: StationRef, before: string, after: string) {
    if (activeStates.has(before) && !activeStates.has(after) && !this.activeMembers(ref.station_id).length && !this.renewing(ref.station_id)) {
      this.snapshots.delete(ref.station_id);
      this.delivery.delete(ref.station_id);
      this.discard(this.activeDir(ref.station_id), true);
    }
    if (after === 'closed' || (busyStates.has(before) && !busyStates.has(after))) this.reconsider(ref);
    else this.onChange?.(ref.station_id);
  }

  private reconsider(ref: StationRef) {
    // A projection I/O error must not prevent the supervisor from notifying waiters
    // of a persisted session status or mask a failed admission's original error.
    const done = this.admission?.tryEnter(`station_switch:${ref.station_id}`);
    try { if (!this.admission || done) this.trySwitch(ref); }
    catch (error) { console.error('Switching Station', ref.station_id, error); }
    finally { done?.(); }
    this.onChange?.(ref.station_id);
  }

  private frozenState(ref: StationRef) {
    return this.activeMembers(ref.station_id).length || this.renewing(ref.station_id) ? this.activeSnapshot(ref) : undefined;
  }
  frozen(ref: StationRef) { return this.frozenState(ref)?.snapshot; }
  effective(ref: StationRef) { return this.frozen(ref) ?? this.store.snapshot(this.currentVersion(ref)); }
  roster(ref: StationRef) { return this.frozen(ref)?.agents ?? this.currentVersion(ref).agents; }

  private diff(active: Active, target: StationVersion): StationPending | undefined {
    const s = active.snapshot;
    const old = new Set(s.agents), next = new Set(target.agents);
    const join = target.agents.filter((agent) => !old.has(agent));
    const leave = s.agents.filter((agent) => !next.has(agent));
    const rules_changed = target.description !== active.station_description || target.station_md !== active.station_md;
    if (!join.length && !leave.length && !rules_changed) return;

    const blockers = new Map<string, StationPending['blocked_by'][number]>();
    for (const { session_id, agent, status, renewal } of this.admitting(s.station_id))
      if (!renewal || join.length > 0 || leave.length > 0) blockers.set(session_id, { session_id, agent, status, reason: 'busy_turn' });
    for (const { session_id, agent, status } of this.members(s.station_id)) {
      if (busyStates.has(status)) blockers.set(session_id, { session_id, agent, status, reason: 'busy_turn' });
      else if (!blockers.has(session_id) && !next.has(agent) && old.has(agent))
        blockers.set(session_id, { session_id, agent, status, reason: 'must_close_to_leave' });
    }
    return { current_revision: s.revision, target_revision: target.revision, join, leave, rules_changed, blocked_by: [...blockers.values()] };
  }

  pending(ref: StationRef) {
    const active = this.frozenState(ref);
    if (active) return this.diff(active, this.currentVersion(ref));
  }

  projection(ref: StationRef, current?: StationVersion) {
    const frozen = this.frozenState(ref);
    const station_pending = frozen ? this.diff(frozen, current ?? this.currentVersion(ref)) : undefined;
    return { active: Boolean(frozen),
      ...(frozen ? { active_revision: frozen.snapshot.revision } : {}),
      ...(station_pending ? { station_pending } : {}) };
  }

  status(ref: StationRef, { active, station_pending }: ReturnType<StationActivity['projection']>): StationStatus {
    const delivery_state = this.delivery.get(ref.station_id)?.state ?? 'cold';
    return { delivery_state, state: active ? (station_pending ? 'queued' : 'active')
      : (delivery_state === 'delivered' ? 'warm' : 'cold') };
  }

  trySwitch(ref: StationRef): 'now' | 'switched' | 'queued' | 'no_change' {
    const active = this.frozenState(ref);
    if (!active) return 'now';
    const target = this.currentVersion(ref);
    const pending = this.diff(active, target);
    if (!pending) return 'no_change';
    if (pending.blocked_by.length) return 'queued';
    const { snapshot } = this.commit(target, active);
    this.delivery.set(ref.station_id, { state: 'revised', snapshot });
    return 'switched';
  }

  private deliveryState(id: string) {
    if (!this.delivery.has(id)) this.delivery.set(id, { state: 'cold' });
    return this.delivery.get(id)!;
  }
  private markDelivered(id: string, mark: Delivery) {
    mark.state = 'delivered';
    mark.snapshot = undefined;
    if (this.delivery.get(id) === mark) this.onChange?.(id);
  }

  delivered(ref: StationRef) {
    const mark = this.deliveryState(ref.station_id);
    if (mark.state === 'cold') this.markDelivered(ref.station_id, mark);
  }

  /** A switching call can claim this before its async result or idempotency write resolves. */
  claimRevised(ref: StationRef): RevisedDelivery | undefined {
    const mark = this.delivery.get(ref.station_id);
    const snapshot = mark?.snapshot;
    if (mark?.state !== 'revised' || mark.claimed || !snapshot) return;
    mark.claimed = true;
    return {
      consume: () => {
        this.markDelivered(ref.station_id, mark);
        return stationContext(snapshot, 'revised');
      },
      release: () => { mark.claimed = false; },
    };
  }

  cold(ref: StationRef) {
    if (this.activeMembers(ref.station_id).length) return;
    const mark = this.deliveryState(ref.station_id);
    if (mark.state !== 'cold') return;
    return () => {
      if (mark.state !== 'cold' || this.delivery.get(ref.station_id) !== mark) return;
      const snapshot = this.effective(ref);
      this.markDelivered(ref.station_id, mark);
      return stationContext(snapshot, 'cold_start');
    };
  }

  remove(ref: StationRef) {
    this.delivery.delete(ref.station_id);
    this.snapshots.delete(ref.station_id);
    fs.rmSync(path.join(this.root, ref.station_id), { recursive: true, force: true });
  }
}
