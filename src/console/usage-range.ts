import { usageTabs, type UsageBounds, type UsageTab } from "../sessions/dashboard-usage.ts";

export const presets = { "1d": "1d", "7d": "7d", "30d": "30d", all: "All" } as const;
type Preset = keyof typeof presets;
type RangeSelection = { range: Preset; from?: never; to?: never } | { range: "custom"; from: string; to: string };
export type UsageQuery = RangeSelection & { tab: UsageTab; page?: number };

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export function localHour(ts: number) {
  const date = new Date(ts);
  // Subtract rather than setMinutes: preserve the offset in a repeated local hour.
  return ts - date.getMinutes() * 60_000 - date.getSeconds() * 1_000 - date.getMilliseconds();
}
export function localDay(ts: number) { return new Date(ts).setHours(0, 0, 0, 0); }
export function shiftDays(ts: number, days: number) {
  const date = new Date(ts);
  return localDay(date.setDate(date.getDate() + days));
}
export function civilDay(ts: number) {
  const local = new Date(ts);
  const utc = new Date(0);
  return utc.setUTCFullYear(local.getFullYear(), local.getMonth(), local.getDate()) / DAY;
}

function localDateTime(value: string) {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?$/.exec(value);
  if (!m) return NaN;
  const [year, month, day, hour, minute] = m.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(m[6] ?? 0);
  const ms = Number((m[7] ?? "").padEnd(3, "0"));
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(hour, minute, second, ms);
  return year > 0 && date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    && date.getHours() === hour && date.getMinutes() === minute && date.getSeconds() === second ? date.getTime() : NaN;
}

export function parseUsageQuery(params: URLSearchParams, now = Date.now()): { query: UsageQuery; bounds: UsageBounds | null } {
  const choice = params.get("tab") ?? params.get("view");
  const tab = usageTabs.find(t => t === choice) ?? "agents";
  const selected = params.get("range") ?? "7d";
  if (selected === "custom") {
    const from = params.get("from") ?? "";
    const to = params.get("to") ?? "";
    const start = localDateTime(from);
    const end = localDateTime(to);
    if (Number.isFinite(start) && Number.isFinite(end)) {
      if (start > end) return { query: { range: "custom", from: to, to: from, tab }, bounds: { start: end, end: start } };
      return { query: { range: "custom", from, to, tab }, bounds: { start, end } };
    }
  }
  const range: Preset = selected === "1d" || selected === "30d" || selected === "all" ? selected : "7d";
  // Align the back edge to the local calendar, counting the current partial bucket.
  const start = range === "1d" ? localHour(now) - 23 * HOUR : shiftDays(localDay(now), range === "30d" ? -29 : -6);
  return { query: { range, tab }, bounds: range === "all" ? null : { start, end: now } };
}

export function usageHref(query: UsageQuery, anchor = "") {
  const params = new URLSearchParams({ range: query.range, tab: query.tab });
  if (query.range === "custom") {
    params.set("from", query.from);
    params.set("to", query.to);
  }
  if (query.page && query.page > 1) params.set("page", String(query.page));
  return `/usage?${params}${anchor ? `#${encodeURIComponent(anchor)}` : ""}`;
}

const pad = (value: number) => String(value).padStart(2, "0");
export function localTime(ts: number, withDate = true, withTime = true) {
  const date = new Date(ts);
  return [withDate ? `${pad(date.getMonth() + 1)}-${pad(date.getDate())}` : "",
    withTime ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : ""].filter(Boolean).join(" ");
}
export function rangeTime(ts: number, other: number) {
  const year = new Date(ts).getFullYear();
  return `${year !== new Date(other).getFullYear() ? `${year}-` : ""}${localTime(ts)}`;
}
export function localField(ts: number) {
  const date = new Date(ts);
  return `${String(date.getFullYear()).padStart(4, "0")}-${localTime(ts).replace(" ", "T")}`;
}
