import { statSync } from "node:fs";
import { cueOriginEntries, readEntries } from "../pi-host/history-reader.ts";

export const usageParts = ["input", "cacheWrite", "cacheRead", "output"] as const;
export type UsagePart = typeof usageParts[number];
export type UsageAmounts = Record<UsagePart | "total", number>;
export const emptyAmounts = (): UsageAmounts => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0, total: 0 });
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;
const timestamp = (value: unknown) => {
  const ms = typeof value === "number" || typeof value === "string" ? new Date(value).getTime() : NaN;
  return Number.isFinite(ms) ? ms : null;
};

interface UsageEntry {
  origin?: "cue";
  ts: number | null;
  tokens: UsageAmounts;
  cost: UsageAmounts;
}

export interface UsageSession {
  session_id: string;
  agent: string;
  task_id?: string;
  station?: { station_id: string; name: string };
  status: string;
}
export interface UsageRecord extends UsageEntry { session: UsageSession }
export interface UsageBounds { start: number; end: number }

/** Keep only the numeric projection of the log, never message content or current rates. */
export class AssistantUsageLog {
  private cached?: { identity: string; entries: UsageEntry[] };

  read(file: string, start = 0): readonly UsageEntry[] {
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat) {
      this.cached = undefined;
      return [];
    }
    const identity = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${start}`;
    if (this.cached?.identity === identity) return this.cached.entries;
    const entries: UsageEntry[] = [];
    const history = readEntries(file).slice(start);
    const cue = new Set(cueOriginEntries(history));
    for (const entry of history) {
      const usage = entry.type === "message" && entry.message?.role === "assistant" ? entry.message.usage : null;
      if (!usage || typeof usage !== "object" || Array.isArray(usage)) continue;
      const tokens = {
        input: number(usage.input), output: number(usage.output),
        cacheRead: number(usage.cacheRead ?? usage.cache_read), cacheWrite: number(usage.cacheWrite ?? usage.cache_write),
        total: 0,
      };
      const totalTokens = usage.totalTokens ?? usage.total_tokens;
      tokens.total = typeof totalTokens === "number" && Number.isFinite(totalTokens)
        ? totalTokens : usageParts.reduce((total, key) => total + tokens[key], 0);
      const cost = emptyAmounts();
      for (const key of usageParts) cost[key] = number(usage.cost?.[key]);
      cost.total = number(usage.cost?.total);
      entries.push({ ts: timestamp(entry.timestamp), tokens, cost, ...(cue.has(entry) ? { origin: "cue" as const } : {}) });
    }
    this.cached = { identity, entries };
    return entries;
  }
}

export const usageTabs = ["tasks", "sessions", "agents", "stations"] as const;
export type UsageTab = typeof usageTabs[number];
export const NO_STATION = "(No Station)";

export interface UsageTotals {
  tokens: UsageAmounts;
  cost: UsageAmounts;
  calls: number;
}

export interface UsageRow extends UsageTotals {
  id: string;
  name: string;
  sessions: Set<string>;
  session?: UsageSession;
}

export const emptyUsage = (): UsageTotals => ({ tokens: emptyAmounts(), cost: emptyAmounts(), calls: 0 });
function addUsage(to: UsageTotals, from: UsageEntry) {
  for (const key of usageParts) {
    to.tokens[key] += from.tokens[key];
    to.cost[key] += from.cost[key];
  }
  to.tokens.total += from.tokens.total;
  to.cost.total += from.cost.total;
  to.calls++;
}

export const cacheInput = (tokens: UsageAmounts) => tokens.input + tokens.cacheRead + tokens.cacheWrite;
export const cacheHit = (tokens: UsageAmounts) => cacheInput(tokens) > 0 ? tokens.cacheRead / cacheInput(tokens) : 0;
const compareRows = (a: UsageRow, b: UsageRow) => b.cost.total - a.cost.total || b.tokens.total - a.tokens.total
  || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function summarizeDashboardUsage(records: readonly UsageRecord[]) {
  const totals = emptyUsage();
  const dated = emptyUsage();
  let earliest = Infinity;
  let latest = -Infinity;
  const groups: Record<UsageTab, Map<string, UsageRow>> = {
    tasks: new Map(), sessions: new Map(), agents: new Map(), stations: new Map(),
  };
  const days = new Map<number, { usage: UsageTotals; sessions: Set<string> }>();
  const accumulate = (tab: UsageTab, id: string, name: string, entry: UsageRecord) => {
    let row = groups[tab].get(id);
    if (!row) {
      row = { id, name, ...emptyUsage(), sessions: new Set(), ...(tab === "sessions" ? { session: entry.session } : {}) };
      groups[tab].set(id, row);
    }
    row.sessions.add(entry.session.session_id);
    addUsage(row, entry);
  };
  for (const entry of records) {
    const { ts, session } = entry;
    addUsage(totals, entry);
    if (ts !== null) {
      earliest = Math.min(earliest, ts);
      latest = Math.max(latest, ts);
      addUsage(dated, entry);
      const day = new Date(ts).setHours(0, 0, 0, 0);
      let daily = days.get(day);
      if (!daily) {
        daily = { usage: emptyUsage(), sessions: new Set() };
        days.set(day, daily);
      }
      daily.sessions.add(session.session_id);
      addUsage(daily.usage, entry);
    }
    accumulate("tasks", session.task_id ?? "", session.task_id ?? "(Unassigned)", entry);
    accumulate("sessions", session.session_id, session.session_id, entry);
    accumulate("agents", session.agent, session.agent, entry);
    accumulate("stations", session.station?.station_id ?? "", session.station?.name ?? NO_STATION, entry);
  }
  let dailySessions = 0;
  let hitRateSum = 0;
  let hitDays = 0;
  for (const day of days.values()) {
    dailySessions += day.sessions.size;
    if (cacheInput(day.usage.tokens) > 0) {
      hitRateSum += cacheHit(day.usage.tokens);
      hitDays++;
    }
  }
  return {
    totals, dated, dailySessions, dailyHit: hitDays ? hitRateSum / hitDays : null,
    observed: dated.calls ? { start: earliest, end: latest + 1 } : null,
    rows: {
      tasks: [...groups.tasks.values()].sort(compareRows), sessions: [...groups.sessions.values()].sort(compareRows),
      agents: [...groups.agents.values()].sort(compareRows), stations: [...groups.stations.values()].sort(compareRows),
    },
  };
}
