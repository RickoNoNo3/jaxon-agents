import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { platform } from '../platform/index.ts';
import type { StationRef } from './station-store.ts';

const DAY = 86_400_000;
export type ObservationOp = 'session_read' | 'session_list';
type Member = { agent: string; session_id: string };
export type Observation = { at: number; op: ObservationOp; request_id: string; members: Member[] };

export const newObservationRequest = () => `${Math.floor(Date.now() / DAY)}-${randomUUID()}`;

function mergeObservation(rows: Map<string, Observation>, row: Observation) {
  const prior = rows.get(row.request_id);
  if (!prior) { rows.set(row.request_id, row); return; }
  const seen = new Set(prior.members.map(member => member.session_id));
  const added = row.members.filter(member => !seen.has(member.session_id));
  if (added.length) rows.set(row.request_id, { ...prior, members: [...prior.members, ...added] });
}

// A replay addresses the same durable shard even after its event has aged out of the graph.
export class ObservationStore {
  private cached = new Map<string, Map<string, Observation>>();
  private readonly root: string;
  constructor(root: string) { this.root = root; }

  private file(ref: StationRef, day: number) {
    return path.join(this.root, ref.station_id, 'observations', `${day}.jsonl`);
  }

  private load(ref: StationRef, day: number) {
    const file = this.file(ref, day);
    let rows = this.cached.get(file);
    if (rows) return rows;
    rows = new Map();
    let body = '';
    try { body = fs.readFileSync(file, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    for (const line of body.split('\n')) {
      try {
        const row = JSON.parse(line) as Observation;
        if (row?.request_id && Array.isArray(row.members)) mergeObservation(rows, row);
      } catch { /* Ignore incomplete journal records. */ }
    }
    if (this.cached.size >= 16) this.cached.delete(this.cached.keys().next().value!);
    this.cached.set(file, rows);
    return rows;
  }

  append(ref: StationRef, request_id: string, op: ObservationOp, members: Member[], at: number) {
    const day = Number(/^([0-9]+)-[\da-f-]{36}$/.exec(request_id)?.[1]);
    if (!members.length || !Number.isSafeInteger(day)) return false;
    const rows = this.load(ref, day);
    const prior = rows.get(request_id);
    const seen = new Set(prior?.members.map(member => member.session_id));
    const added = [...new Map(members.filter(member => !seen.has(member.session_id)).map(member => [member.session_id, member])).values()];
    if (!added.length || prior && prior.op !== op) return false;
    const row = { at, op, request_id, members: added };
    const file = this.file(ref, day);
    platform.createPrivateDirectory(path.dirname(file));
    fs.appendFileSync(file, `\n${JSON.stringify(row)}\n`, { mode: platform.privateFileMode, flush: true });
    mergeObservation(rows, row);
    return true;
  }

  *since(ref: StationRef, cutoff: number, now: number) {
    // Reads can outlive the UTC day on which they began.
    for (let day = Math.floor(cutoff / DAY) - 1; day <= Math.floor(now / DAY); day++) {
      for (const row of this.load(ref, day).values()) if (row.at > cutoff) yield row;
    }
  }
}
