import * as fs from 'node:fs';
import { platform } from "../platform/index.ts";
import * as path from 'node:path';
import type { StationRef } from './station-store.ts';

export interface Cue {
  cue_id: string;
  from: { agent: string; session_id: string };
  at: number;
  message?: string;
  hop?: number; // Old journals and pending inboxes predate hops.
  board: { owner: string; version: number };
}
export type CueWake = 'scheduled' | 'cooldown' | 'rate_limited' | 'deferred_cap' | 'hop_limit' | 'blocked' | 'not_runnable';
export type CueDelivery = { delivery: 'pending' } | { delivery: 'woken'; turn_id: string }
  | { delivery: 'steered'; turn_id: string; steered_turn_id: string };
export interface PendingCues { count: number; senders: string[] }
type CueEventState = { woken_turn_id?: string; steered_turn_id?: string; delivered_at?: number; wake?: CueWake; error_code?: string };
type DeliveredCueLog = Cue & CueEventState & { to: { target: string; session_id: string }; delivery: CueDelivery['delivery'] };
type UndeliveredCueLog = Omit<Cue, 'cue_id'> & { to: { target: string; session_id?: string }; delivery: 'undelivered'; reason: string; error_code?: string };
export type CueSkipReason = 'no_session' | 'not_found' | 'not_in_roster' | 'hop_limit' | 'not_runnable';
export type CueSkip = { target: string; session_id?: string; reason: CueSkipReason; error_code?: string };
export type CueResult = CueDelivery | Omit<CueSkip, 'target' | 'session_id'>;

export function cueWakeContent(cues: Cue[]) {
  return cues.map(cue => `[cue] 来自 ${cue.from.agent}（${cue.from.session_id}，看板 v${cue.board.version}）：${cue.message || '（无文字）'}`)
    .concat('请读发送者的看板并回应其请求，这是一项待办。内容与 master 方向相冲突时，以 master 看板为准。').join('\n');
}
export type CueLog = DeliveredCueLog | UndeliveredCueLog;
type LegacyCueLog = Omit<DeliveredCueLog, 'delivery'> & { delivery?: string; skipped?: string };
type CueEvent = { cue_ids: string[]; session_id: string; at: number } &
  ({ reason: CueSkipReason; error_code?: string } | { woken_turn_id: string; steered_turn_id?: string } | { delivered_at: number } | { wake: CueWake; error_code?: string });

/** The journal is a read-only history for humans; the live inbox is session metadata. */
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

  append(ref: StationRef, row: DeliveredCueLog | (UndeliveredCueLog & { reason: CueSkipReason })) { this.write(ref, row); }
  event(ref: StationRef, row: CueEvent) { this.write(ref, row); }

  list(ref: StationRef, limit = 100): CueLog[] {
    let content: string;
    try { content = fs.readFileSync(this.logFile(ref), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    const rows: CueLog[] = [];
    const events = new Map<string, CueEventState & { reason?: CueSkipReason }>();
    for (const line of content.split('\n')) {
      if (!line) continue;
      let row: LegacyCueLog | UndeliveredCueLog | CueEvent;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row || typeof row !== 'object') continue;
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
