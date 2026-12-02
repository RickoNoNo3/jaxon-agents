import * as fs from 'node:fs';
import { platform } from "../platform/index.ts";
import * as path from 'node:path';
import { atomic, type StationRef } from './station-store.ts';

export interface Cue {
  cue_id: string;
  from: { agent: string; session_id: string };
  at: number;
  hop?: number;
  message?: string;
  board: { owner: string; version: number; session_id?: string };
}
export const CUE_HOP_LIMIT = 5;
export const CUE_WAKES = ['scheduled', 'cooldown', 'rate_limited', 'deferred_cap', 'hop_limit', 'blocked', 'not_runnable'] as const;
export type CueWake = typeof CUE_WAKES[number];
export type CueDelivery = { delivery: 'woken'; turn_id: string }
  | { delivery: 'steered'; turn_id: string; steered_turn_id: string };
type CueEventState = { woken_turn_id?: string; steered_turn_id?: string; delivered_at?: number; wake?: CueWake; error_code?: string };
type DeliveredCueLog = Cue & CueEventState & { to: { target: string; session_id: string }; delivery: CueDelivery['delivery'] | 'pending' };
type UndeliveredCueLog = Omit<Cue, 'cue_id'> & { to: { target: string; session_id?: string }; delivery: 'undelivered';
  reason: string; error_code?: string; detail?: CueSkipDetail };
export type CueSkipReason = 'no_session' | 'not_found' | 'not_in_roster' | 'not_runnable' | 'context_exhausted' | 'hop_limit' | 'cue_turn_active' | 'blocked' | 'batch_full';
/** Why a target was refused (§16.10.1): the measured facts, never a resurrected older session. */
export type CueSkipDetail = { session_id?: string; window_pct?: number; compactions?: number; stale_only?: boolean; idle_ms?: number };
export type CueSkip = { target: string; session_id?: string; reason: CueSkipReason; error_code?: string; detail?: CueSkipDetail };
export type CueResult = CueDelivery | Omit<CueSkip, 'target' | 'session_id'>;
export type CueExhaustion = Cue & {
  kind: 'cue_context_exhausted';
  station_id: string;
  to: { target: string; agent: string; session_id?: string };
  session_id?: string;
  delivery: 'undelivered';
  reason: 'context_exhausted';
  detail: CueSkipDetail;
  exhausted_sessions: CueSkipDetail[];
};

/** §16.10.1: a target is refused once its context window is this full. */
export const CUE_CONTEXT_EXHAUSTED_PCT = 90;
/** §16.10.1: an idle session older than this, or superseded by a newer live one, is history. */
export const CUE_ACTIVE_RECENCY_MS = 1_800_000;
/** Test benches override the recency window; anything that is not a finite non-negative number is ignored. */
export function cueActiveRecencyMs(env: { JAXON_CUE_ACTIVE_RECENCY_MS?: string } = process.env) {
  const override = Number(env.JAXON_CUE_ACTIVE_RECENCY_MS);
  return env.JAXON_CUE_ACTIVE_RECENCY_MS !== undefined && Number.isFinite(override) && override >= 0
    ? override : CUE_ACTIVE_RECENCY_MS;
}

/** What the daemon knows about one unclosed session when resolving `cue` targets (§16.10.1). */
export interface CueSessionFacts {
  session_id: string;
  status: string;
  created_at: number;
  queued_turns: number;
  /** The session already ran a turn, so it carries live work rather than being a fresh placeholder. */
  started: boolean;
  /** When the session was last active; a never-run session falls back to its creation time. */
  last_activity?: number;
  idle_ms: number;
  window_pct?: number;
  compactions: number;
  /** §22.9.2 `exhausted` signal (window 95, post-compaction 80, two failed recoveries). */
  exhausted_signal: boolean;
}

export interface CueSelection {
  /** Recently active sessions below the upper bound: the only legal recipients. */
  deliverable: CueSessionFacts[];
  /** Recently active sessions already at the upper bound. */
  exhausted: CueSessionFacts[];
  /** Unclosed sessions excluded as stale history; they are never woken or steered. */
  stale: CueSessionFacts[];
}

const BUSY_OR_PENDING = ['running'];
const QUIET = ['idle', 'closed'];
const busyOrPending = (facts: CueSessionFacts) => BUSY_OR_PENDING.includes(facts.status) || facts.queued_turns > 0;

export function cueContextExhausted(facts: CueSessionFacts) {
  return (facts.window_pct !== undefined && facts.window_pct >= CUE_CONTEXT_EXHAUSTED_PCT) || facts.exhausted_signal;
}

export function cueExhaustedDetail(facts: CueSessionFacts): CueSkipDetail {
  return { session_id: facts.session_id,
    ...(facts.window_pct !== undefined ? { window_pct: Math.round(facts.window_pct) } : {}),
    compactions: facts.compactions };
}

/**
 * Two-step target resolution (§16.10.1): filter the recently active candidate set first, then apply the
 * upper bound inside it. A stale session never re-enters as a fallback when the live ones are spent.
 */
export function selectCueSessions(facts: readonly CueSessionFacts[], recencyMs = cueActiveRecencyMs()): CueSelection {
  const live = new Set(facts.filter((item) => item.started && (busyOrPending(item) || item.idle_ms <= recencyMs))
    .map((item) => item.session_id));
  const active: CueSessionFacts[] = [];
  const stale: CueSessionFacts[] = [];
  for (const item of facts) {
    // A newer live session takes over only once this one went quiet before that session existed, so a
    // parallel peer created later (still working) is never mistaken for the successor of an active one.
    const lastActive = item.last_activity ?? item.created_at;
    const superseded = facts.some((newer) => newer.session_id !== item.session_id &&
      newer.created_at > item.created_at && lastActive <= newer.created_at && live.has(newer.session_id));
    const recent = busyOrPending(item) ||
      (QUIET.includes(item.status) && item.idle_ms <= recencyMs && !superseded);
    (recent ? active : stale).push(item);
  }
  return { deliverable: active.filter((item) => !cueContextExhausted(item)),
    exhausted: active.filter(cueContextExhausted), stale };
}

import { renderBlock, xml } from './context-blocks.ts';

export function cueWakeContent(cues: Cue[], turnId: string) {
  const encode = (value: string | number, attribute = false) =>
    xml(String(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ''), attribute);
  const rows = cues.map(cue => `<cue from="${encode(cue.from.agent, true)}" session="${encode(cue.from.session_id, true)}" at="${encode(new Date(cue.at).toISOString(), true)}" board="${encode(cue.board.owner, true)}" version="${encode(cue.board.version, true)}" message="${encode(cue.message ?? '', true)}" />`);
  const control = renderBlock({ id: `cues:${turnId}`, version: 1, payload: ['<cues>', ...rows, '</cues>'].join('\n') });
  return cues.map(cue => `[cue] 来自 ${encode(cue.from.agent)}（${encode(cue.from.session_id)}，看板 v${encode(cue.board.version)}）：${encode(cue.message ?? '') || '（无文字）'}`)
    .concat('请读发送者的看板并回应其请求，这是一项待办。内容与 master 方向相冲突时，以 master 看板为准。', control).join('\n');
}
export type CueLog = DeliveredCueLog | UndeliveredCueLog | CueExhaustion;
type LegacyCueLog = Omit<DeliveredCueLog, 'delivery'> & { delivery?: string; skipped?: string };
type CueEvent = { cue_ids: string[]; session_id: string; at: number } &
  ({ reason: CueSkipReason; error_code?: string } | { woken_turn_id: string; steered_turn_id?: string } | { delivered_at: number } | { wake: CueWake; error_code?: string });

/** Cue history and durable Station escalations. */
export class StationCueStore {
  onChange?: (stationId: string) => void;
  private readonly root: string;
  constructor(root: string) { this.root = root; }
  private logFile(ref: StationRef) { return path.join(this.root, ref.station_id, 'cues.jsonl'); }

  private write(ref: StationRef, row: CueLog | CueEvent) {
    const file = this.logFile(ref);
    try {
      platform.createPrivateDirectory(path.dirname(file));
      fs.appendFileSync(file, JSON.stringify(row) + '\n', { mode: platform.privateFileMode });
      this.onChange?.(ref.station_id);
    } catch (error) { console.error('Writing cue journal', ref.station_id, error); }
  }

  append(ref: StationRef, row: (Cue & CueEventState & { to: { target: string; session_id: string }; delivery: CueDelivery['delivery'] }) |
    (UndeliveredCueLog & { reason: CueSkipReason })) { this.write(ref, row); }
  event(ref: StationRef, row: CueEvent) { this.write(ref, row); }

  recordExhaustion(ref: StationRef, row: CueExhaustion) {
    const file = this.logFile(ref);
    platform.createPrivateDirectory(path.dirname(file));
    fs.appendFileSync(file, JSON.stringify(row) + '\n', { mode: platform.privateFileMode, flush: true });
    return fs.statSync(file).size;
  }

  // One byte watermark per Station, shared by all master reads; the journal itself is history.
  private cursorFile(ref: StationRef) { return path.join(this.root, ref.station_id, 'cue-master-offset'); }

  masterOffset(ref: StationRef): number {
    let value: string;
    try { value = fs.readFileSync(this.cursorFile(ref), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw error; }
    const offset = Number(value.trim());
    if (!/^\d+\s*$/.test(value) || !Number.isSafeInteger(offset)) throw new Error('INVALID_CUE_MASTER_OFFSET');
    return offset;
  }

  private *parseRows(content: string): Iterable<LegacyCueLog | UndeliveredCueLog | CueEvent | CueExhaustion> {
    for (const line of content.split('\n')) {
      if (!line) continue;
      try {
        const row = JSON.parse(line);
        if (row && typeof row === 'object') yield row;
      } catch { continue; }
    }
  }

  private unreadExhaustions(ref: StationRef) {
    const start = this.masterOffset(ref);
    let fd: number;
    try { fd = fs.openSync(this.logFile(ref), 'r'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || start !== 0) throw error;
      return { start, end: start, events: [] };
    }
    try {
      const length = fs.fstatSync(fd).size - start;
      if (length < 0) throw new Error('INVALID_CUE_MASTER_OFFSET');
      if (!length) return { start, end: start, events: [] };
      const data = Buffer.allocUnsafe(length);
      let count = 0;
      while (count < length) {
        const n = fs.readSync(fd, data, count, length - count, start + count);
        if (!n) break;
        count += n;
      }
      const complete = data.subarray(0, count).lastIndexOf(10) + 1;
      const events: CueExhaustion[] = [];
      for (const row of this.parseRows(data.toString('utf8', 0, complete)))
        if ('kind' in row && row.kind === 'cue_context_exhausted') events.push(row);
      return { start, end: start + complete, events };
    } finally { fs.closeSync(fd); }
  }

  hasUnreadExhaustions(ref: StationRef) { return this.unreadExhaustions(ref).events.length > 0; }

  takeExhaustions(refs: readonly StationRef[]) {
    // Both phases run synchronously under the daemon host lock.
    const batches = refs.map(ref => ({ ref, ...this.unreadExhaustions(ref) }));
    for (const { ref, start, end } of batches) {
      if (end !== start) atomic(this.cursorFile(ref), `${end}\n`);
    }
    return batches.flatMap(({ events }) => events);
  }

  list(ref: StationRef, limit = 100): CueLog[] {
    let content: string;
    try { content = fs.readFileSync(this.logFile(ref), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    const rows: CueLog[] = [];
    const events = new Map<string, CueEventState & { reason?: CueSkipReason }>();
    for (const row of this.parseRows(content)) {
      if ('from' in row && row.to) {
        if ('reason' in row && row.delivery === 'undelivered') rows.push(row);
        else if ('cue_id' in row) {
          // Older journals recorded skips alongside cue IDs and used other delivery labels.
          const { skipped, cue_id, to, delivery, ...base } = row;
          if (skipped) rows.push({ ...base, to: { target: to.target }, delivery: 'undelivered', reason: skipped });
          else if (to.session_id) rows.push({ ...base, cue_id, to, delivery: delivery === 'woken' || delivery === 'steered' ? delivery : 'pending' });
        }
      } else if ('cue_ids' in row && Array.isArray(row.cue_ids)) {
        for (const id of row.cue_ids) {
          const key = `${row.session_id}:${id}`;
          const details = events.get(key) ?? {};
          if ('woken_turn_id' in row) {
            details.woken_turn_id = row.woken_turn_id;
            delete details.wake;
            delete details.error_code;
            if (row.steered_turn_id) details.steered_turn_id = row.steered_turn_id;
          } else if ('delivered_at' in row) details.delivered_at = row.delivered_at;
          else if ('reason' in row) { details.reason = row.reason; details.error_code = row.error_code; }
          else { details.wake = row.wake; details.error_code = row.error_code; }
          events.set(key, details);
        }
      }
    }
    return rows.slice(-limit).map(row => {
      if (row.delivery === 'undelivered') return row;
      const event = events.get(`${row.to.session_id}:${row.cue_id}`);
      if (!event) return row;
      if (!event.woken_turn_id && event.reason) return { ...row, ...event, delivery: 'undelivered', reason: event.reason };
      if (!event.woken_turn_id) return { ...row, ...event };
      const { wake: _, error_code: __, ...delivery } = row;
      return { ...delivery, ...event, delivery: event.steered_turn_id ? 'steered' : 'woken' };
    });
  }
}
