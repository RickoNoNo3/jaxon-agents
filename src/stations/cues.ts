import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomic, json, type StationRef } from './station-store.ts';

export interface Cue {
  cue_id: string;
  from: { agent: string; session_id: string; seat: boolean };
  at: number;
  message?: string;
  board: { owner: string; version: number };
}
export interface CueLog extends Cue { to: { target: string; session_id?: string } }
type Pending = { cues: Cue[]; dropped: number };
const MAX_PENDING = 20;

/** Station-scoped cue journal and the master's unread cue inbox. */
export class StationCueStore {
  private root: string;
  constructor(root: string) { this.root = root; }
  private directory(ref: StationRef) { return path.join(this.root, ref.station_id); }
  private logFile(ref: StationRef) { return path.join(this.directory(ref), 'cues.jsonl'); }
  private masterFile(ref: StationRef) { return path.join(this.directory(ref), 'cues.master.json'); }

  private readMaster(ref: StationRef): Pending {
    const file = this.masterFile(ref);
    if (!fs.existsSync(file)) return { cues: [], dropped: 0 };
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { cues: Array.isArray(value.cues) ? value.cues : [], dropped: Number.isSafeInteger(value.dropped) ? value.dropped : 0 };
  }

  private writeMaster(ref: StationRef, pending: Pending) {
    fs.mkdirSync(this.directory(ref), { recursive: true, mode: 0o700 });
    atomic(this.masterFile(ref), json(pending));
  }

  enqueueMaster(ref: StationRef, cue: Cue) {
    const pending = this.readMaster(ref);
    pending.cues = pending.cues.filter((item) => item.from.session_id !== cue.from.session_id);
    pending.cues.push(cue);
    if (pending.cues.length > MAX_PENDING) {
      const remove = pending.cues.length - MAX_PENDING;
      pending.cues.splice(0, remove);
      pending.dropped += remove;
    }
    this.writeMaster(ref, pending);
  }

  masterPending(ref: StationRef) {
    const pending = this.readMaster(ref);
    return { count: pending.cues.length, from: [...new Set(pending.cues.map((cue) => cue.from.agent))] };
  }

  consumeMaster(ref: StationRef) {
    const pending = this.readMaster(ref);
    if (pending.cues.length) this.writeMaster(ref, { cues: [], dropped: 0 });
    return pending;
  }

  append(ref: StationRef, cue: Cue, to: CueLog['to']) {
    fs.mkdirSync(this.directory(ref), { recursive: true, mode: 0o700 });
    fs.appendFileSync(this.logFile(ref), JSON.stringify({ ...cue, to } satisfies CueLog) + '\n', { mode: 0o600 });
  }

  list(ref: StationRef, limit = 100): CueLog[] {
    const file = this.logFile(ref);
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').flatMap((line) => {
      if (!line) return [];
      try { return [JSON.parse(line) as CueLog]; } catch { return []; }
    }).slice(-limit);
  }
}
