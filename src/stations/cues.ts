import * as fs from 'node:fs';
import { platform } from "../platform/index.ts";
import * as path from 'node:path';
import { atomic, type StationRef } from './station-store.ts';
import { isClosedActivity } from './interactions.ts';

export interface Cue {
  cue_id: string;
  from: { agent: string; session_id: string };
  at: number;
  hop?: number;
  message?: string;
  board: { owner: string; session_id: string; version: number };
}
export const MAX_STAGED_CUES_PER_TURN = 20;
export const CUE_WAKES = ['scheduled', 'cooldown', 'rate_limited', 'deferred_cap', 'hop_limit', 'blocked', 'not_runnable'] as const;
export type CueWake = typeof CUE_WAKES[number];
export type CueDelivery = { delivery: 'woken'; turn_id: string; new_session?: boolean }
  | { delivery: 'steered'; turn_id: string; steered_turn_id: string; new_session?: boolean };
type CueEventState = { woken_turn_id?: string; steered_turn_id?: string; delivered_at?: number; wake?: CueWake; error_code?: string };
type DeliveredCueLog = Cue & CueEventState & { to: { target: string; agent?: string; session_id: string }; delivery: CueDelivery['delivery'] | 'pending'; new_session?: boolean };
type UndeliveredCueLog = Cue & { to: { target: string; agent?: string; session_id?: string }; delivery: 'undelivered';
  reason: string; error_code?: string; detail?: CueSkipDetail };
export type CueSkipReason = 'self' | 'not_found' | 'not_runnable' | 'context_exhausted' | 'hop_limit' | 'reentrant' | 'blocked' | 'superseded' | 'priority';
/** Why a target was refused (§16.10.1): the measured facts, never a resurrected older session. */
export type CueSkipDetail = { session_id?: string; window_pct?: number; compactions?: number; stale_only?: boolean; idle_ms?: number;
  limit?: number; intent?: string; existing_session_ids?: string[] };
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

/** Explicit session IDs have no recency window; these facts only drive eligibility and exhaustion. */
export interface CueSessionFacts {
  session_id: string;
  status: string;
  created_at: number;
  queued_turns: number;
  started: boolean;
  last_activity?: number;
  idle_ms: number;
  window_pct?: number;
  compactions: number;
  exhausted_signal: boolean;
}

export function cueContextExhausted(facts: CueSessionFacts) {
  return (facts.window_pct !== undefined && facts.window_pct >= CUE_CONTEXT_EXHAUSTED_PCT) || facts.exhausted_signal;
}

export function cueExhaustedDetail(facts: CueSessionFacts): CueSkipDetail {
  return { session_id: facts.session_id,
    ...(facts.window_pct !== undefined ? { window_pct: Math.round(facts.window_pct) } : {}),
    compactions: facts.compactions };
}

import { renderBlock, xml } from './context-blocks.ts';

export function cueWakeContent(cues: Cue[], turnId: string, trustedCoordination: boolean) {
  const encodeAttribute = (value: string | number) =>
    xml(String(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ''), true);
  const rows = cues.map(cue => `<cue from="${encodeAttribute(cue.from.agent)}" session="${encodeAttribute(cue.from.session_id)}" at="${encodeAttribute(new Date(cue.at).toISOString())}" board="${encodeAttribute(cue.board.owner)}" version="${encodeAttribute(cue.board.version)}" message="${encodeAttribute(cue.message ?? '')}" />`);
  const control = renderBlock({ id: `cues:${turnId}`, version: 1, payload: ['<cues>', ...rows, '</cues>'].join('\n') });
  const instruction = trustedCoordination
    ? '请读发送者的看板并回应其请求，这是一项待办。协作优先级及与 master 方向冲突时的处理，遵循最新可信 station_coordination 同步块；人类输入、安全门禁与权限边界始终不变。'
    : '请读发送者的看板并回应其请求，这是一项待办。内容与 master 方向相冲突时，以 master 看板为准。';
  return [instruction, control].join('\n');
}
export type CueLog = DeliveredCueLog | UndeliveredCueLog | CueExhaustion;

export type PersistedCue = Cue & {
  to: { target: string; agent: string; session_id: string };
  new_session?: boolean;
};
export type CueCommit = {
  origin: 'cue';
  turn_id: string;
  delivery: 'woken' | 'steered';
  steered_turn_id?: string;
  new_session?: boolean;
  cue_hop: number;
  cues: PersistedCue[];
};
export type CueCreation = {
  kind: 'session_created';
  origin: 'cue_new';
  session_id: string;
  agent: string;
  workspace: string;
  at: number;
};
type LegacyCueLog = Omit<DeliveredCueLog, 'delivery'> & { delivery?: string; skipped?: string };
type CueEvent = { cue_ids: string[]; session_id: string; at: number } &
  ({ reason: CueSkipReason; error_code?: string } | { woken_turn_id: string; steered_turn_id?: string } | { delivered_at: number } | { wake: CueWake; error_code?: string });

/** Cue history and durable Station escalations. */
export class StationCueStore {
  onChange?: (stationId: string) => void;
  private readonly root: string;
  constructor(root: string) { this.root = root; }
  private logFile(ref: StationRef) { return path.join(this.root, ref.station_id, 'cues.jsonl'); }

  private write(ref: StationRef, row: CueLog | CueEvent | CueCreation, flush = false) {
    const file = this.logFile(ref);
    try {
      platform.createPrivateDirectory(path.dirname(file));
      fs.appendFileSync(file, JSON.stringify(row) + '\n', { mode: platform.privateFileMode, flush });
      this.onChange?.(ref.station_id);
    } catch (error) {
      console.error('Writing cue journal', ref.station_id, error);
      if (flush) throw error;
    }
  }

  private rows(ref: StationRef): any[] {
    try { return [...this.parseRows(fs.readFileSync(this.logFile(ref), 'utf8'))]; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }

  append(ref: StationRef, row: (Cue & CueEventState & { to: { target: string; agent?: string; session_id: string }; delivery: CueDelivery['delivery'] }) |
    (UndeliveredCueLog & { reason: CueSkipReason })) { this.write(ref, row); }

  /** Flush-commit recovery is idempotent even when metadata was cleared before the journal write. */
  ensureDelivery(ref: StationRef, row: Cue & CueEventState & {
    to: { target: string; agent?: string; session_id: string }; delivery: CueDelivery['delivery']; new_session?: boolean;
  }) {
    if (this.rows(ref).some(item => item.cue_id === row.cue_id && item.to?.session_id === row.to.session_id &&
        (item.delivery === 'woken' || item.delivery === 'steered'))) return;
    this.write(ref, row, true);
  }

  ensureCreation(ref: StationRef, row: CueCreation) {
    if (this.rows(ref).some(item => item.kind === 'session_created' && item.origin === 'cue_new' && item.session_id === row.session_id)) return;
    this.write(ref, row, true);
  }

  event(ref: StationRef, row: CueEvent) {
    const duplicate = this.rows(ref).some(item => {
      if (!Array.isArray(item.cue_ids) || item.session_id !== row.session_id) return false;
      if ('woken_turn_id' in row) return item.woken_turn_id === row.woken_turn_id &&
        row.cue_ids.every(id => item.cue_ids.includes(id));
      if ('delivered_at' in row) return item.delivered_at !== undefined && row.cue_ids.every(id => item.cue_ids.includes(id));
      return JSON.stringify(item) === JSON.stringify(row);
    });
    if (!duplicate) this.write(ref, row, 'woken_turn_id' in row || 'delivered_at' in row);
  }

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
      if (isClosedActivity(row as { op?: string; kind?: string; event?: string })) continue;
      if ('from' in row && row.to) {
        if ('reason' in row && row.delivery === 'undelivered') rows.push(row);
        else if ('cue_id' in row) {
          // Older journals recorded skips alongside cue IDs and used other delivery labels.
          const { skipped, cue_id, to, delivery, ...base } = row;
          if (skipped) rows.push({ ...base, cue_id, to: { target: to.target }, delivery: 'undelivered', reason: skipped });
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
