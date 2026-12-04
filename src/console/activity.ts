import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { branch } from '../pi-host/history-reader.ts';
import type { OperationsCore } from '../ops/core.ts';
import { DATA_ROOT, STATE } from '../root.ts';
import { fail } from '../ops/errors.ts';
import { InteractionStore, type Interaction } from '../stations/interactions.ts';
import { exhaustedCueTargets } from './cue-state.ts';
import type { StationRef } from '../stations/station-store.ts';
import { ActivityTopicGenerator, activityLanguage, topicInput, type TopicCandidate, type TopicTense } from './activity-topics.ts';

const WINDOWS: Record<string, number> = { '1m': 60_000, '10m': 600_000, '1h': 3_600_000, '1d': 86_400_000 };
const isRunning = (meta: { status: string }) => meta.status === 'running';
const time = (value: unknown) => typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) || 0 : 0;
const iso = (value: number) => value ? new Date(value).toISOString() : null;
const intervalFor = (window: string) => window === '1m' || window === '10m' ? 5_000 : 30_000;
const boundedWait = (ms: number) => Number.isFinite(ms) ? Math.max(0, Math.min(55_000, ms)) : 0;
function delay(ms: number, signal?: AbortSignal) {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    timer.unref();
    signal?.addEventListener('abort', done, { once: true });
  });
}

interface Built { [key: string]: any; _fp: string; _expiry: number }

function recentSessionEntries(sessionId: string) {
  const file = path.join(STATE, 'sessions', sessionId, 'session.jsonl');
  try {
    const stat = fs.statSync(file);
    const start = Math.max(0, stat.size - 512 * 1024);
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(stat.size - start);
      fs.readSync(fd, buffer, 0, buffer.length, start);
      const text = buffer.toString('utf8');
      const newline = text.indexOf('\n');
      const usable = start > 0 && newline >= 0 ? text.slice(newline + 1) : text;
      const entries = usable.split('\n').flatMap((line) => {
        if (!line) return [];
        try { const entry = JSON.parse(line); return entry.id && entry.type !== 'session' ? [{ ...entry, _sid: sessionId }] : []; }
        catch { return []; }
      });
      return branch(entries, entries.at(-1)?.id ?? null);
    } finally { fs.closeSync(fd); }
  } catch { return []; }
}

/** Activity projections are read-only. Cursor changes never imply a visual change without a new content fingerprint. */
export class StationActivityGraph {
  private ops: OperationsCore;
  private interactions: InteractionStore;
  private topics: ActivityTopicGenerator;
  private revisions = new Map<string, number>();
  private listeners = new Map<string, Set<() => void>>();
  private overviewListeners = new Set<() => void>();
  private instance = randomUUID();
  private backgroundStarted = false;
  constructor(ops: OperationsCore) {
    this.ops = ops;
    this.interactions = new InteractionStore(ops.activity.root);
    this.interactions.onChange = (id) => this.notify(id);
    this.topics = new ActivityTopicGenerator(ops, (id) => this.notify(id));
    this.ops.onStationChange((id) => this.notify(id));
    for (const station of this.ops.stations.all()) this.interactions.compact(station);
  }

  startBackground() {
    if (this.backgroundStarted || process.env.JAXON_PREFLIGHT || process.env.JAXON_DAEMON_PREFLIGHT) return;
    this.backgroundStarted = true;
    this.scheduleBackground(60_000 + Math.floor(Math.random() * 120_000));
  }

  private scheduleBackground(after: number) {
    const override = Number(process.env.JAXON_ACTIVITY_BACKGROUND_INTERVAL_MS);
    const interval = Number.isFinite(override) && override > 0 ? Math.min(override, 3_600_000) : after;
    const timer = setTimeout(() => {
      void this.runBackground().catch(error => console.error('Background activity sweep', error))
        .finally(() => this.scheduleBackground(3_600_000));
    }, interval);
    timer.unref();
  }

  private async runBackground() {
    if (!this.topics.backgroundEnabled() || process.env.JAXON_PREFLIGHT || process.env.JAXON_DAEMON_PREFLIGHT) return;
    const blocked = () => !this.topics.backgroundEnabled() ||
      ['waiting_quiet', 'handing_off', 'maintenance'].includes(this.ops.serviceInfo?.()?.runtime?.update?.state);
    if (blocked() || this.ops.admission.closed) return;
    const latest = new Map<string, number>();
    for (const meta of this.ops.supervisor.allMetadata()) {
      if (meta.station) latest.set(meta.station.station_id, Math.max(latest.get(meta.station.station_id) ?? 0, time(meta.updated_at)));
    }
    const stations = this.ops.stations.all().map(station => ({
      station, last: Math.max(latest.get(station.station_id) ?? 0, time(this.interactions.list(station).at(-1)?.at),
        time(this.ops.cues.list(station, 1).at(-1)?.at)),
    })).sort((a, b) => b.last - a.last || a.station.name.localeCompare(b.station.name));
    for (const { station } of stations) {
      if (blocked()) break;
      const done = this.ops.admission.tryEnter('activity_topic_sweep');
      if (!done) break;
      try { this.build(station, '1d', Date.now(), 'background'); }
      catch (error) { console.error('Background activity topics', station.station_id, error); }
      finally { done(); }
      await this.topics.settled(station);
    }
  }

  private notify(stationId: string) {
    this.revisions.set(stationId, (this.revisions.get(stationId) ?? 0) + 1);
    for (const listener of this.listeners.get(stationId) ?? []) listener();
    for (const listener of this.overviewListeners) listener();
  }

  recordDispatch(ref: StationRef, event: Omit<Interaction, 'at' | 'kind'>) {
    this.interactions.append(ref, { ...event, kind: 'dispatch', at: new Date().toISOString() });
  }

  recordReports(ref: StationRef, sessionId: string, read: any) {
    const outcomes = Array.isArray(read.turn_outcomes) ? read.turn_outcomes : [];
    const session = this.ops.supervisor.sessions.get(sessionId)?.meta;
    if (!session?.station || session.station.station_id !== ref.station_id) return;
    for (const outcome of outcomes) {
      if (!outcome.turn_id || !outcome.outcome || outcome.origin === 'cue') continue;
      this.interactions.append(ref, { at: new Date().toISOString(), kind: 'report', op: 'session_read', agent: session.agent,
        session_id: sessionId, turn_id: outcome.turn_id, source: 'master' });
    }
  }

  private cursor(id: string, window: string, fp: string, issuedAt: number) {
    return Buffer.from(JSON.stringify({ station: id, rev: this.revisions.get(id) ?? 0, fp, window,
      issued_at: issuedAt, daemon: this.instance })).toString('base64url');
  }
  private parseCursor(value: string): any {
    if (value.length > 1024) return {};
    try { return JSON.parse(Buffer.from(value, 'base64url').toString()) ?? {}; } catch { return {}; }
  }

  private async throttle(previous: any, window: string, started: number, signal?: AbortSignal) {
    const issued = previous?.issued_at;
    if (previous?.daemon !== this.instance || previous?.window !== window || !Number.isFinite(issued)) return;
    const notBefore = Math.min(started, issued) + intervalFor(window);
    // The wait budget bounds waiting for changes, not the earliest allowed response.
    while (!signal?.aborted && Date.now() < notBefore) await delay(notBefore - Date.now(), signal);
  }
  private changed(built: Built, previous: any, window: string) {
    return previous.daemon !== this.instance || previous.window !== window || previous.station !== built.station_id || previous.fp !== built._fp;
  }

  private async wait(id: string | null, ms: number, expiry: number, signal?: AbortSignal) {
    const duration = Math.min(ms, expiry - Date.now());
    if (duration <= 0 || signal?.aborted) return;
    const listeners = id === null ? this.overviewListeners : this.listeners.get(id) ?? new Set<() => void>();
    if (id !== null) this.listeners.set(id, listeners);
    await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        listeners.delete(done);
        if (id !== null && !listeners.size) this.listeners.delete(id);
        resolve();
      };
      const timer = setTimeout(done, duration);
      timer.unref();
      listeners.add(done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  async snapshot(station: string, window = '10m', since?: string, waitMs = 0, signal?: AbortSignal) {
    if (!Object.hasOwn(WINDOWS, window)) fail('INVALID_WINDOW', window, { window });
    const ref = this.ops.stations.resolve(station);
    const started = Date.now();
    const previous = since ? this.parseCursor(since) : null;
    const deadline = started + boundedWait(waitMs);
    if (previous?.station === ref.station_id) await this.throttle(previous, window, started, signal);
    let built = this.build(ref, window, Date.now(), signal?.aborted ? undefined : 'on_demand', started);
    while (previous && !signal?.aborted && !this.changed(built, previous, window) && Date.now() < deadline) {
      await this.wait(ref.station_id, deadline - Date.now(), built._expiry, signal);
      built = this.build(ref, window, Date.now(), undefined, started);
    }
    return this.publicSnapshot(built, previous ? this.changed(built, previous, window) : true);
  }

  private publicSnapshot(built: Built, changed: boolean) {
    const { _fp, _expiry, ...snapshot } = built;
    return { ...snapshot, changed };
  }

  private build(ref: StationRef, window: string, now: number, trigger?: 'on_demand' | 'background', issuedAt = now): Built {
    const windowMs = WINDOWS[window]!;
    const interactions = this.interactions.list(ref);
    const cues = this.ops.cues.list(ref, 20_000);
    const exhausted = exhaustedCueTargets(cues);
    const latestSignals = new Map<string, number>();
    for (const row of interactions) latestSignals.set(row.session_id, Math.max(latestSignals.get(row.session_id) ?? 0, time(row.at)));
    for (const row of cues) {
      if (row.delivery === 'undelivered' || row.to.target === 'master' || row.from.agent === 'master') continue;
      latestSignals.set(row.from.session_id, Math.max(latestSignals.get(row.from.session_id) ?? 0, time(row.at)));
      if (row.to.session_id) latestSignals.set(row.to.session_id, Math.max(latestSignals.get(row.to.session_id) ?? 0, time(row.at)));
    }

    const language = activityLanguage();
    const roster = new Set(this.ops.activity.roster(ref));
    const rows: any[] = [];
    const sessionsForStation = this.ops.supervisor.allMetadata().filter(meta => meta.station?.station_id === ref.station_id);
    let expiry = now + windowMs;
    for (const meta of sessionsForStation) {
      const active = isRunning(meta) || (meta.queue?.length ?? 0) > 0;
      const closedAt = meta.status === 'closed' ? time(meta.closed_at ?? meta.updated_at) : 0;
      if (closedAt && now - closedAt >= windowMs) continue;
      const outcomes = Object.values(meta.turn_outcomes ?? {}).map((value: any) => time(value.at));
      const startedAt = time(meta.turn_started_at) || time(meta.turn_progress?.started_at);
      const lastAt = Math.max(time(meta.updated_at), startedAt, time(meta.turn_event_at), ...outcomes, latestSignals.get(meta.session_id) ?? 0);
      if (!active && now - lastAt >= windowMs) continue;
      if (!active) expiry = Math.min(expiry, (closedAt || lastAt) + windowMs);
      const entries = recentSessionEntries(meta.session_id);
      const tense: TopicTense = active ? 'progressive' : 'past';
      const board = this.ops.boards.sessionEntry(ref, meta.agent, meta.session_id);
      const input = topicInput(meta, entries, language, tense, board, this.ops.supervisor.topicInputInFlight(meta.session_id));
      rows.push({ meta, active, closedAt, startedAt, lastAt, language, tense, ...input });
    }
    rows.sort((a, b) => Number(isRunning(b.meta)) - Number(isRunning(a.meta)) ||
      b.lastAt - a.lastAt || a.meta.session_id.localeCompare(b.meta.session_id));
    const candidates: TopicCandidate[] = rows.map((row) => ({ session_id: row.meta.session_id, input: row.input, fp: row.fp,
      fallback: row.fallback, active: row.active, status: row.meta.status, language: row.language, tense: row.tense, last_activity_at: row.lastAt, empty: row.empty }));
    const topics = this.topics.present(ref, candidates, trigger);

    const agents = new Set([...roster, ...rows.map((row) => row.meta.agent)]);
    const nodes: any[] = [{ id: 'master', kind: 'master', url: `/stations/${encodeURIComponent(ref.station_id)}` }];
    for (const agent of [...agents].sort()) {
      const sessions = rows.filter((row) => row.meta.agent === agent);
      nodes.push({ id: agent, kind: 'agent', in_roster: roster.has(agent), url: `/agents/${encodeURIComponent(agent)}`,
        active_sessions: sessions.filter((row) => row.active).length, window_sessions: sessions.length, last_activity_at: iso(Math.max(0, ...sessions.map(row => row.lastAt))),
        sessions: sessions.slice(0, 12).map((row) => {
          const meta = row.meta;
          return { session_id: meta.session_id, status: meta.status, waiting_input: meta.waiting_input,
            failed: meta.status === 'closed' && ['failed', 'not_delivered'].includes(meta.last_turn_outcome) && !!(meta.error_code || meta.last_error), queued_turns: meta.queue?.length ?? 0,
            turn_started_at: iso(row.startedAt), last_activity_at: iso(row.lastAt), closed_at: iso(row.closedAt),
            ...(exhausted.has(meta.session_id) && !row.closedAt ? { cue_context_exhausted: true } : {}),
            ...(row.active && isRunning(meta) && !meta.last_turn_outcome && meta.turn_origin === 'cue' ? { origin: 'cue' } : {}),
            topic: topics[meta.session_id], url: `/sessions/${encodeURIComponent(meta.session_id)}` };
        }) });
    }

    const sessionAgents = new Map(sessionsForStation.map(meta => [meta.session_id, meta.agent]));
    const edgeMap = new Map<string, any>();
    const addEdge = (from: string, to: string, kind: string, at: number, last: any, unique?: string) => {
      if (!at || now - at >= windowMs) return;
      expiry = Math.min(expiry, at + windowMs);
      const key = `${from}\0${to}\0${kind}`;
      const edge = edgeMap.get(key) ?? { from, to, kind, last_at: 0, count: 0, _ids: new Set(), last: null };
      if (!unique || !edge._ids.has(unique)) { edge.count++; if (unique) edge._ids.add(unique); }
      if (at >= edge.last_at) { edge.last_at = at; edge.last = last; }
      edgeMap.set(key, edge);
    };
    for (const row of interactions) {
      const at = time(row.at);
      if (row.kind === 'dispatch' && row.source === 'master') addEdge('master', row.agent, 'dispatch', at,
        { op: row.op, session_id: row.session_id, delivery: row.delivery ?? null });
      else if (row.kind === 'report') addEdge(row.agent, 'master', 'report', at,
        { op: row.op, session_id: row.session_id, turn_id: row.turn_id ?? null });
    }
    for (const row of cues) {
      if (row.delivery === 'undelivered' || row.to.target === 'master' || row.from.agent === 'master') continue;
      const to = row.to.agent || (row.to.session_id && sessionAgents.get(row.to.session_id)) || row.to.target;
      addEdge(row.from.agent, to, 'cue', time(row.at), { cue_id: row.cue_id, from_session: row.from.session_id,
        to_session: row.to.session_id, delivery: row.delivery ?? 'pending', wake: row.wake ?? null,
        woken_turn_id: row.woken_turn_id ?? null, message: row.message ?? null, board: row.board }, row.cue_id ? `${row.cue_id}:${row.from.agent}:${to}:cue` : undefined);
    }
    const edges = [...edgeMap.values()].sort((a, b) => b.last_at - a.last_at).map(({ _ids, ...edge }) => ({ ...edge, last_at: iso(edge.last_at) }));
    const topicsBatch = this.topics.batchStatus(ref);
    const stationPending = this.ops.activity.pending(ref);
    const fp = createHash('sha256').update(JSON.stringify({ name: ref.name, nodes, edges, stationPending, topics: { state: topicsBatch.state, pending: topicsBatch.pending }, language })).digest('hex');
    return { station_id: ref.station_id, name: ref.name, now: new Date(now).toISOString(), window, window_ms: windowMs,
      min_interval_ms: intervalFor(window), not_before: new Date(issuedAt + intervalFor(window)).toISOString(), topic_language: language,
      cursor: this.cursor(ref.station_id, window, fp, issuedAt), station_pending: stationPending, topics_batch: topicsBatch, nodes, edges, _fp: fp, _expiry: expiry };
  }

  async overview(window = '10m', since?: string, waitMs = 0, signal?: AbortSignal) {
    if (!Object.hasOwn(WINDOWS, window)) fail('INVALID_WINDOW', window, { window });
    const previous = since ? this.parseCursor(since) : null;
    const started = Date.now();
    const deadline = started + boundedWait(waitMs);
    if (previous) await this.throttle(previous, window, started, signal);
    let result = this.buildOverview(window, started, previous?.station, true, signal);
    while (previous && !signal?.aborted && !this.changed(result.projection, previous, window) && Date.now() < deadline) {
      await this.wait(null, deadline - Date.now(), result.projection._expiry, signal);
      result = this.buildOverview(window, started, result.selected?.station_id,
        !result.selected, signal);
    }
    const { projection, snapshot, ...overview } = result;
    const changed = previous ? this.changed(projection, previous, window) : true;
    return { ...overview, cursor: projection.cursor, changed, snapshot: snapshot ? this.publicSnapshot(projection, changed) : null };
  }

  private buildOverview(window: string, issuedAt: number, holdStation: string | undefined, demand: boolean, signal?: AbortSignal) {
    const stations = this.ops.stations.all();
    const count = stations.length;
    if (!count) {
      const topic_language = activityLanguage();
      const projection = { station_id: '', _fp: topic_language, _expiry: Number.POSITIVE_INFINITY, cursor: this.cursor('', window, topic_language, issuedAt) };
      return { selected: null, stations_count: 0, list_url: '/stations', diagnostics: { pinned_missing: false }, snapshot: null, topic_language, projection };
    }
    let pinned = '';
    try { pinned = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, 'config.json'), 'utf8'))?.activity?.overview_station ?? ''; } catch {}
    const pinnedRef = pinned ? stations.find((station) => station.station_id === pinned || station.name === pinned) : undefined;
    const metrics = stations.map((station) => {
      const sessions = this.ops.supervisor.allMetadata().filter((meta) => meta.station?.station_id === station.station_id);
      const interactions = this.interactions.list(station);
      const cues = this.ops.cues.list(station, 1);
      const last = Math.max(0, ...sessions.map((meta) => Math.max(time(meta.updated_at), time(meta.turn_started_at),
        ...Object.values(meta.turn_outcomes ?? {}).map((outcome: any) => time(outcome.at)))), time(interactions.at(-1)?.at), time(cues.at(-1)?.at));
      const active = sessions.some((meta) => isRunning(meta) || (meta.queue?.length ?? 0) > 0);
      let updated = 0;
      try { updated = fs.statSync(path.join(this.ops.stations.root, station.name, 'CURRENT')).mtimeMs; } catch {}
      return { station, last, active, updated };
    });
    const active = metrics.filter((metric) => metric.active).sort((a, b) => b.last - a.last || b.updated - a.updated || a.station.name.localeCompare(b.station.name));
    const recent = metrics.slice().sort((a, b) => b.last - a.last || b.updated - a.updated || a.station.name.localeCompare(b.station.name));
    const updated = metrics.slice().sort((a, b) => b.updated - a.updated || a.station.name.localeCompare(b.station.name));
    let selected = pinnedRef ?? active[0]?.station ?? recent[0]?.station ?? updated[0]!.station;
    const reason = pinnedRef ? 'pinned' : active.length ? 'active' : recent[0]?.last ? 'recent' : 'updated';
    if (!pinnedRef && holdStation) {
      const current = metrics.find((metric) => metric.station.station_id === holdStation);
      if (current?.active) { selected = current.station; }
    }
    const snapshot = this.build(selected, window, Date.now(), !signal?.aborted && (demand || selected.station_id !== holdStation) ? 'on_demand' : undefined, issuedAt);
    snapshot._fp = createHash('sha256').update(JSON.stringify([snapshot._fp, count, pinned, !!pinnedRef])).digest('hex');
    snapshot.cursor = this.cursor(selected.station_id, window, snapshot._fp, issuedAt);
    return { selected: { station_id: selected.station_id, name: selected.name, reason, url: `/stations/${encodeURIComponent(selected.station_id)}` },
      stations_count: count, list_url: '/stations', diagnostics: { pinned_missing: Boolean(pinned && !pinnedRef) }, snapshot, projection: snapshot };
  }

  onBoardActivity(id: string, listener: () => void) {
    const listeners = this.listeners.get(id) ?? new Set<() => void>();
    this.listeners.set(id, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.listeners.get(id) === listeners) this.listeners.delete(id);
    };
  }

  boardTopic(id: string) { return this.topics.boardTopic(id); }

  topicUsage() { return this.topics.usage(); }
}
