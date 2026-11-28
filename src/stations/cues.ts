import * as fs from 'node:fs';
import * as path from 'node:path';
import type { StationRef } from './station-store.ts';

export interface Cue {
  cue_id: string;
  from: { agent: string; session_id: string; seat: boolean };
  at: number;
  message?: string;
  hop?: number; // Old journals and pending inboxes predate hops.
  board: { owner: string; version: number };
}
export type CueWake = 'scheduled' | 'cooldown' | 'rate_limited' | 'deferred_cap' | 'hop_limit' | 'blocked' | 'not_runnable';
export type CueDelivery = { delivery: 'pending'; wake?: CueWake; error_code?: string } | { delivery: 'woken'; turn_id: string };
export interface PendingCues { count: number; senders: string[]; wake?: CueWake; error_code?: string }
export interface CueLog extends Cue {
  to: { target: string; session_id?: string };
  skipped?: string;
  delivery?: CueDelivery['delivery'] | 'spawned';
  wake?: CueWake;
  error_code?: string;
  woken_turn_id?: string;
  delivered_at?: number;
}
type CueEvent = { cue_ids: string[]; session_id: string; at: number } &
  ({ woken_turn_id: string } | { delivered_at: number } | { wake: CueWake; error_code?: string });
type CueEventState = Pick<CueLog, 'woken_turn_id' | 'delivered_at' | 'wake' | 'error_code'>;

/** The journal is a read-only history for humans; the live inbox is session metadata. */
export class StationCueStore {
  onChange?: (stationId: string) => void;
  private readonly root: string;
  constructor(root: string) { this.root = root; }
  private logFile(ref: StationRef) { return path.join(this.root, ref.station_id, 'cues.jsonl'); }

  private write(ref: StationRef, row: CueLog | CueEvent) {
    const file = this.logFile(ref);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.appendFileSync(file, JSON.stringify(row) + '\n', { mode: 0o600 });
      this.onChange?.(ref.station_id);
    } catch (error) { console.error('Writing cue journal', ref.station_id, error); }
  }

  append(ref: StationRef, row: CueLog) { this.write(ref, row); }
  event(ref: StationRef, row: CueEvent) { this.write(ref, row); }

  list(ref: StationRef, limit = 100): CueLog[] {
    let content: string;
    try { content = fs.readFileSync(this.logFile(ref), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    const rows: CueLog[] = [];
    const events = new Map<string, CueEventState>();
    for (const line of content.split('\n')) {
      if (!line) continue;
      let row: CueLog | CueEvent;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row || typeof row !== 'object') continue;
      if ('from' in row && row.to) rows.push(row);
      else if ('cue_ids' in row && Array.isArray(row.cue_ids)) {
        for (const id of row.cue_ids) {
          const key = `${row.session_id}:${id}`;
          const details = events.get(key) ?? {};
          if ('woken_turn_id' in row) details.woken_turn_id = row.woken_turn_id;
          else if ('delivered_at' in row) details.delivered_at = row.delivered_at;
          else { details.wake = row.wake; details.error_code = row.error_code; }
          events.set(key, details);
        }
      }
    }
    return rows.slice(-limit).map(row => {
      const event = events.get(`${row.to.session_id}:${row.cue_id}`);
      if (!event) return row;
      if (!event.woken_turn_id) return { ...row, ...event };
      const { wake: _, error_code: __, ...delivery } = row;
      return { ...delivery, ...event, delivery: 'woken' };
    });
  }
}
