import * as fs from 'node:fs';
import { platform } from "../platform/index.ts";
import * as path from 'node:path';
import { atomic, type StationRef } from './station-store.ts';

export interface Interaction {
  at: string;
  kind: 'dispatch';
  op: 'session_start' | 'session_duplicate' | 'session_send' | 'session_reply' | 'session_interrupt' | 'session_read';
  agent: string;
  session_id: string;
  turn_id?: string;
  event_id?: string;
  delivery?: 'started' | 'queued' | 'steered';
  source: 'master' | 'human';
}

type JournalRow = Interaction | (Omit<Interaction, 'kind' | 'op'> & { kind: 'report'; op: 'turn_finalized' });

export const isClosedActivity = (row: { op?: string; kind?: string; event?: string }) =>
  row.op === 'closed' || row.kind === 'closed' || row.event === 'closed';

/** Small append-only master/member signal journal used only by the activity view. */
export class InteractionStore {
  private root: string;
  private writes = new Map<string, number>();
  onChange?: (stationId: string) => void;
  constructor(root: string) { this.root = root; }

  private file(ref: StationRef) { return path.join(this.root, ref.station_id, 'interactions.jsonl'); }

  private rows(ref: StationRef): JournalRow[] {
    const file = this.file(ref);
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').flatMap((line) => {
      if (!line) return [];
      try {
        const row = JSON.parse(line);
        return row && typeof row === 'object' && !isClosedActivity(row) && row.op !== 'session_close' &&
          (row.kind === 'dispatch' || row.kind === 'report') ? [row as JournalRow] : [];
      } catch { return []; }
    });
  }

  list(ref: StationRef): Interaction[] {
    return this.rows(ref).filter(row => row.kind === 'dispatch');
  }

  compact(ref: StationRef) {
    if (!fs.existsSync(this.file(ref))) return;
    try {
      const cutoff = Date.now() - 7 * 86_400_000;
      const capacity = { dispatch: 20_000, report: 20_000 };
      const rows = this.rows(ref).reverse().filter((row) => Date.parse(row.at) >= cutoff && capacity[row.kind]-- > 0).reverse();
      const body = rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : '');
      platform.createPrivateDirectory(path.dirname(this.file(ref)));
      atomic(this.file(ref), body);
    } catch (error) { console.error('Compacting activity interactions', ref.station_id, error); }
  }

  append(ref: StationRef, interaction: Interaction) {
    try {
      platform.createPrivateDirectory(path.dirname(this.file(ref)));
      fs.appendFileSync(this.file(ref), JSON.stringify(interaction) + '\n', { mode: platform.privateFileMode });
      const count = (this.writes.get(ref.station_id) ?? 0) + 1;
      this.writes.set(ref.station_id, count);
      if (count % 1000 === 0) this.compact(ref);
      this.onChange?.(ref.station_id);
    } catch (error) { console.error('Writing activity interaction', ref.station_id, error); }
  }
}
