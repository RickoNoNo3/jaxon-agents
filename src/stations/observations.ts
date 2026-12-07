import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { platform } from '../platform/index.ts';
import { atomic } from './station-store.ts';
import { OBSERVATION_DAY_MS as DAY, observationRequestDay } from '../ops/observation-request.ts';

export type ObservationOp = 'session_read' | 'session_list';
type Member = { agent: string; session_id: string };
export type Observation = Member & {
  event_id: string;
  kind: 'observe_return';
  station_id: string;
  request_id: string;
  committed_at: string;
  op: ObservationOp;
};

type LegacyObservation = { at: number; op: ObservationOp; request_id: string; members: Member[] };
const hash = (key: unknown[]) => createHash('sha256').update(JSON.stringify(key)).digest('hex');
function event(station_id: string, request_id: string, op: ObservationOp, member: Member, at: number): Observation {
  return { ...member, event_id: `observe_return:${hash([station_id, request_id, member.session_id])}`,
    kind: 'observe_return', station_id, request_id, op, committed_at: new Date(at).toISOString() };
}

function readOptional(file: string) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export class ObservationStore {
  private cached = new Map<string, Map<string, Observation>>();
  private readonly root: string;
  constructor(root: string) { this.root = root; }

  private directory(stationId: string, day: number) {
    return path.join(this.root, stationId, 'observations', String(day));
  }

  private load(stationId: string, day: number) {
    const dir = this.directory(stationId, day);
    const cached = this.cached.get(dir);
    if (cached) return cached;
    const rows = new Map<string, Observation>();
    const legacy = readOptional(`${dir}.jsonl`);
    for (const line of legacy?.split('\n') ?? []) {
      if (!line) continue;
      try {
        const { request_id, op, members, at } = JSON.parse(line) as LegacyObservation;
        if (!request_id || !Array.isArray(members) || !Number.isFinite(at)) continue;
        for (const member of members) {
          if (!member?.session_id || !member.agent || member.agent === 'master') continue;
          const row = event(stationId, request_id, op, member, at);
          if (!rows.has(row.event_id)) rows.set(row.event_id, row);
        }
      } catch { /* A partial legacy line is not a committed record. */ }
    }
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    for (const entry of entries) {
      const { name } = entry;
      if (!entry.isFile() || !/^[\da-f]{64}\.json$/.test(name)) continue;
      try {
        const row: Observation = JSON.parse(readOptional(path.join(dir, name)) ?? 'null');
        if (row?.kind === 'observe_return' && row.station_id === stationId && row.agent && row.agent !== 'master' &&
            row.session_id && row.request_id && row.event_id === `observe_return:${name.slice(0, -5)}` &&
            Number.isFinite(Date.parse(row.committed_at))) rows.set(row.event_id, row);
      } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    }
    if (this.cached.size >= 16) this.cached.delete(this.cached.keys().next().value!);
    this.cached.set(dir, rows);
    return rows;
  }

  append(stationId: string, requestId: string, op: ObservationOp, member: Member) {
    const issuedDay = observationRequestDay(requestId);
    const now = Date.now();
    const day = Math.floor(now / DAY);
    if (!Number.isSafeInteger(issuedDay) || issuedDay < 0 || issuedDay > day)
      throw Object.assign(new Error(), { code: 'INVALID_OBSERVATION_REQUEST' });
    const row = event(stationId, requestId, op, member, now);
    const dir = this.directory(stationId, day);
    const rows = this.load(stationId, day);
    if (rows.has(row.event_id)) return false;
    for (let prior = day - 1; prior >= issuedDay; prior--) {
      if (this.load(stationId, prior).has(row.event_id)) return false;
    }
    platform.createPrivateDirectory(dir);
    atomic(path.join(dir, `${row.event_id.slice('observe_return:'.length)}.json`), `${JSON.stringify(row)}\n`);
    rows.set(row.event_id, row);
    return true;
  }

  *since(stationId: string, cutoff: number, now: number) {
    // Legacy records were sharded by issue day, so include an extra day for reads crossing midnight.
    for (let day = Math.floor(cutoff / DAY) - 1; day <= Math.floor(now / DAY); day++) {
      try {
        for (const row of this.load(stationId, day).values()) {
          const at = Date.parse(row.committed_at);
          if (at > cutoff && at <= now) yield row;
        }
      } catch (error) {
        console.error(JSON.stringify({ op: 'observation_read', station_id: stationId,
          error_code: (error as NodeJS.ErrnoException)?.code ?? 'OBSERVATION_READ_FAILED' }));
      }
    }
  }
}
