import * as fs from 'node:fs';
import { platform } from "../platform/index.ts";
import * as path from 'node:path';
import { atomic, type StationRef } from './station-store.ts';

export interface Interaction {
  at: string;
  kind: 'dispatch' | 'report';
  op: 'session_start' | 'session_duplicate' | 'session_send' | 'session_reply' | 'session_interrupt' | 'turn_finalized' | 'session_read';
  agent: string;
  session_id: string;
  turn_id?: string;
  event_id?: string;
  delivery?: 'started' | 'queued' | 'steered';
  source: 'master' | 'human';
}

export const isClosedActivity = (row: { op?: string; kind?: string; event?: string }) =>
  row.op === 'closed' || row.kind === 'closed' || row.event === 'closed';

/** Small append-only master/member signal journal used only by the activity view. */
export class InteractionStore {
  private root: string;
  private writes = new Map<string, number>();
  private reported = new Map<string, Set<string>>();
  onChange?: (stationId: string) => void;
  constructor(root: string) { this.root = root; }

  private file(ref: StationRef) { return path.join(this.root, ref.station_id, 'interactions.jsonl'); }
  private key(sessionId: string, turnId: string) { return `${sessionId}\0${turnId}`; }

  list(ref: StationRef): Interaction[] {
    const file = this.file(ref);
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').flatMap((line) => {
      if (!line) return [];
      try {
        const row = JSON.parse(line);
        return row && typeof row === 'object' && !isClosedActivity(row) && row.op !== 'session_close' &&
          (row.kind === 'dispatch' || row.kind === 'report') ? [row as Interaction] : [];
      } catch { return []; }
    });
  }

  compact(ref: StationRef) {
    if (!fs.existsSync(this.file(ref))) return;
    try {
      const cutoff = Date.now() - 7 * 86_400_000;
      const rows = this.list(ref).filter((row) => Date.parse(row.at) >= cutoff).slice(-20_000);
      const body = rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : '');
      platform.createPrivateDirectory(path.dirname(this.file(ref)));
      atomic(this.file(ref), body);
      this.reported.set(ref.station_id, new Set(rows.filter((row) => row.kind === 'report' && row.turn_id)
        .map((row) => this.key(row.session_id, row.turn_id!))));
    } catch (error) { console.error('Compacting activity interactions', ref.station_id, error); }
  }

  append(ref: StationRef, interaction: Interaction) {
    if (interaction.kind === 'report' && interaction.turn_id) {
      const key = this.key(interaction.session_id, interaction.turn_id);
      const seen = this.reported.get(ref.station_id) ?? new Set<string>();
      if (seen.has(key)) return;
      if (!this.reported.has(ref.station_id)) {
        for (const row of this.list(ref)) if (row.kind === 'report' && row.turn_id)
          seen.add(this.key(row.session_id, row.turn_id));
      }
      if (seen.has(key)) { this.reported.set(ref.station_id, seen); return; }
      this.reported.set(ref.station_id, seen);
    }
    try {
      platform.createPrivateDirectory(path.dirname(this.file(ref)));
      fs.appendFileSync(this.file(ref), JSON.stringify(interaction) + '\n', { mode: platform.privateFileMode });
      if (interaction.kind === 'report' && interaction.turn_id)
        this.reported.get(ref.station_id)!.add(this.key(interaction.session_id, interaction.turn_id));
      const count = (this.writes.get(ref.station_id) ?? 0) + 1;
      this.writes.set(ref.station_id, count);
      if (count % 1000 === 0) this.compact(ref);
      this.onChange?.(ref.station_id);
    } catch (error) { console.error('Writing activity interaction', ref.station_id, error); }
  }
}
