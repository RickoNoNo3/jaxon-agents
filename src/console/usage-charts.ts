import { cacheHit, usageParts, type UsageAmounts, type UsageBounds, type UsagePart, type UsageRecord, type UsageRow, type UsageTotals } from "../sessions/dashboard-usage.ts";
import { civilDay, DAY, HOUR, localDay, localHour, localTime, rangeTime, shiftDays, usageHref, type UsageQuery } from "./usage-range.ts";
import { esc } from "./util.ts";

const partLabel: Record<UsagePart, string> = { input: "Input", cacheWrite: "Cache write", cacheRead: "Cache read", output: "Output" };
export const usd = (value: number) => value.toLocaleString("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: Math.abs(value) >= 1 ? 2 : 4,
  maximumFractionDigits: Math.abs(value) >= 1 ? 2 : 4,
});
export function tokens(value: number) {
  const unit = ([[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "k"]] as const).find(([n]) => Math.abs(value) >= n);
  return unit ? (value / unit[0]).toLocaleString("en-US", { maximumFractionDigits: 2 }) + unit[1]
    : value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
export const percentage = (fraction: number) => fraction.toLocaleString("en-US", { style: "percent", maximumFractionDigits: 1 });
const width = (fraction: number) => Math.max(0, Math.min(100, fraction * 100));
const coord = (n: number) => Number(n.toFixed(4));
const empty = (text: string) => `<p class="usage-empty">${esc(text)}</p>`;

type Unit = "hour" | "day" | "week";
function scaleFor(domain: UsageBounds, unit: Unit) {
  const { start, end } = domain;
  if (unit === "hour") {
    const origin = localHour(start);
    const index = (ts: number) => Math.floor((ts - origin) / HOUR);
    return { count: index(end - 1) + 1, index, at: (i: number) => origin + i * HOUR };
  }
  const days = unit === "day" ? 1 : 7;
  const midnight = localDay(start);
  const origin = unit === "week" ? shiftDays(midnight, -((new Date(midnight).getDay() + 6) % 7)) : midnight;
  const ordinal = civilDay(origin);
  const index = (ts: number) => Math.floor((civilDay(ts) - ordinal) / days);
  return { count: index(end - 1) + 1, index, at: (i: number) => shiftDays(origin, i * days) };
}

function axis(values: Iterable<number>, zeroStep: number) {
  let min = 0;
  let max = 0;
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  const unit = (max - min) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(unit));
  const step = magnitude ? ([1, 2, 2.5, 5, 10, 20].find(n => {
    const size = n * magnitude;
    return Math.ceil(max / size) - Math.floor(min / size) <= 4;
  }) ?? 20) * magnitude : zeroStep;
  const bottom = max > 0 || min === 0 ? Math.floor(min / step) : -4;
  return { at: (ratio: number) => (bottom + 4 * ratio) * step,
    y: (value: number) => 218 - (value / step - bottom) / 4 * 184 };
}

interface Bucket { cost: number; tokens: number; calls: number }
const zeroBucket: Bucket = { cost: 0, tokens: 0, calls: 0 };
function trendPlot(records: readonly UsageRecord[], domain: UsageBounds | null, query: UsageQuery) {
  if (!domain || domain.end <= domain.start) return empty("No dated usage in this interval.");
  const span = domain.end - domain.start;
  const unit: Unit = query.range === "1d" ? "hour" : query.range === "7d" || query.range === "30d" ? "day"
    : span <= 48 * HOUR ? "hour" : span <= 120 * DAY ? "day" : "week";
  const { at, index, count: bins } = scaleFor(domain, unit);
  const count = query.range === "1d" ? 24 : query.range === "7d" ? 7 : query.range === "30d" ? 30 : bins;
  const buckets = new Map<number, Bucket>();
  for (const entry of records) {
    if (entry.ts === null) continue;
    const i = index(entry.ts);
    let bucket = buckets.get(i);
    if (!bucket) buckets.set(i, bucket = { ...zeroBucket });
    bucket.cost += entry.cost.total;
    bucket.tokens += entry.tokens.total;
    bucket.calls++;
  }
  const populated = [...buckets.values()];
  if (!populated.some(bucket => bucket.cost || bucket.tokens)) return empty("No usage in this interval.");
  const costAxis = axis(populated.map(b => b.cost), 0.25);
  const tokenAxis = axis(populated.map(b => b.tokens), 1);
  const left = 76;
  const right = 804;
  const slot = (right - left) / count;
  const x = (i: number) => left + (i + 0.5) * slot;
  const grid = Array.from({ length: 5 }, (_, i) => {
    const ratio = i / 4;
    const y = 218 - ratio * 184;
    return `<line x1="${left}" x2="${right}" y1="${y}" y2="${y}"/><text x="${left - 8}" y="${y + 4}" text-anchor="end">${esc(usd(costAxis.at(ratio)))}</text><text x="${right + 8}" y="${y + 4}">${esc(tokens(tokenAxis.at(ratio)))}</text>`;
  }).join("");
  const labelCount = Math.min(7, count);
  const labels = Array.from({ length: labelCount }, (_, i) => {
    const bin = labelCount === 1 ? 0 : Math.round(i / (labelCount - 1) * (count - 1));
    const ts = at(bin);
    const label = span > 365 * DAY ? `${new Date(ts).getFullYear()}-${localTime(ts, true, false)}`
      : localTime(ts, unit !== "hour" || span > DAY, unit === "hour");
    return `<text x="${coord(x(bin))}" y="241" text-anchor="middle">${label}</text>`;
  }).join("");
  // Long, sparse histories keep the same weekly resolution without emitting a DOM node for every empty week.
  const dense = count <= 520;
  const bars = (dense ? Array.from({ length: count }, (_, i) => i) : [...buckets.keys()]).map(i => {
    const bucket = buckets.get(i) ?? zeroBucket;
    const from = Math.max(at(i), domain.start);
    const to = Math.min(at(i + 1), domain.end);
    const y = costAxis.y(bucket.cost);
    const baseline = costAxis.y(0);
    const title = `${rangeTime(from, to)} → ${rangeTime(to, from)} · ${usd(bucket.cost)} · ${tokens(bucket.tokens)} tokens · ${bucket.calls} calls`;
    return `<g><title>${esc(title)}</title><rect class="usage-trend-hit" x="${coord(x(i) - slot / 2)}" y="34" width="${coord(slot)}" height="184"/>
      <rect class="usage-cost-bar" x="${coord(x(i) - slot * .34)}" y="${coord(Math.min(y, baseline))}" width="${coord(slot * .68)}" height="${coord(Math.abs(y - baseline))}"/></g>`;
  }).join("");
  const indices = dense ? Array.from({ length: count }, (_, i) => i) : [...new Set([
    0, count - 1, ...[...buckets.keys()].flatMap(i => [i - 1, i, i + 1].filter(n => n >= 0 && n < count)),
  ])].sort((a, b) => a - b);
  const points = indices.map(i => [coord(x(i)), coord(tokenAxis.y(buckets.get(i)?.tokens ?? 0))]);
  const resolution = unit === "hour" ? "Hourly" : unit === "day" ? "Daily" : "Weekly (Monday)";
  return `<div class="usage-plot"><svg class="usage-trend-svg" viewBox="0 0 880 252" role="img" aria-label="${resolution} cost bars in USD and token trend line">
    <g class="usage-axis">${grid}${labels}<text x="${left}" y="16">USD</text><text x="${right}" y="16" text-anchor="end">Tokens</text></g>${bars}
    <g class="usage-token-line"><polyline points="${points.map(point => point.join(",")).join(" ")}"/>
    ${points.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${count > 60 ? 1.5 : 2.5}"/>`).join("")}</g></svg></div>
    <p class="usage-keys"><span class="usage-cost-key">Cost · left axis</span><span class="usage-token-key">Tokens · right axis</span><span>${resolution} · daemon local time</span></p>`;
}

export function trendChart(records: readonly UsageRecord[], domain: UsageBounds | null, query: UsageQuery) {
  return `<section class="card usage-trend"><h2>Cost &amp; token trend</h2>${trendPlot(records, domain, query)}</section>`;
}

function compositionBar(label: string, amounts: UsageAmounts, format: (value: number) => string) {
  const denominator = usageParts.reduce((total, key) => total + Math.max(0, amounts[key]), 0);
  let x = 0;
  const fractions = usageParts.map(key => ({ key, fraction: denominator ? Math.max(0, amounts[key]) / denominator : 0 }));
  const segments = fractions.map(({ key, fraction }) => {
    const size = width(fraction);
    const bar = `<rect class="usage-part-${key}" x="${coord(x)}" width="${coord(size)}" height="8"><title>${partLabel[key]} · ${esc(format(amounts[key]))} · ${percentage(fraction)}</title></rect>`;
    x += size;
    return size ? bar : "";
  }).join("");
  return `<h3>${label} <small>Total ${esc(format(amounts.total))}</small></h3><svg class="usage-composition-bar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="usage-track" width="100" height="8"/>${segments}</svg>
    <ul class="usage-parts">${fractions.map(({ key, fraction }) => `<li class="usage-part-${key}">${partLabel[key]} <strong>${esc(format(amounts[key]))}</strong> <small>(${percentage(fraction)})</small></li>`).join("")}</ul>`;
}

export function compositionChart(total: UsageTotals) {
  const hit = cacheHit(total.tokens);
  return `<section class="card usage-composition"><h2>Composition &amp; cache efficiency</h2>
    ${compositionBar("Cost breakdown", total.cost, usd)}${compositionBar("Token breakdown", total.tokens, tokens)}
    <div class="usage-cache"><svg class="usage-ring" viewBox="0 0 100 100" role="img" aria-label="${percentage(hit)} cache hit rate">
      <circle class="usage-ring-track" cx="50" cy="50" r="42"/><circle class="usage-ring-fill" cx="50" cy="50" r="42" pathLength="100"
      transform="rotate(-90 50 50)" stroke-dasharray="${coord(width(hit))} 100"/><text x="50" y="50" text-anchor="middle" dominant-baseline="central">${percentage(hit)}</text></svg>
      <div><strong>Cache hit rate</strong><small>Cache read tokens ÷ (input + cache read + cache write)</small></div></div></section>`;
}

export function costShareChart(rows: { agents: UsageRow[]; stations: UsageRow[] }, total: number, query: UsageQuery) {
  const ranking = (tab: "agents" | "stations", title: string) => {
    const groups = rows[tab];
    const top = groups.slice(0, 8).map(row => ({ name: row.name, cost: row.cost.total }));
    const remaining = groups.slice(8);
    if (remaining.length) top.push({ name: "Other", cost: remaining.reduce((sum, row) => sum + row.cost.total, 0) });
    return `<div><h3>${title}</h3>${top.length ? `<ul class="usage-ranks">${top.map(({ name, cost }) => {
      const share = total ? cost / total : 0;
      return `<li><a href="${esc(usageHref({ ...query, tab, page: 1 }, "usage-breakdown"))}">${esc(name)}</a>
        <span>${esc(usd(cost))} <small>(${percentage(share)})</small></span>
        <svg viewBox="0 0 100 5" preserveAspectRatio="none" aria-hidden="true"><rect class="usage-track" width="100" height="5"/><rect class="usage-rank-fill" width="${coord(width(share))}" height="5"/></svg></li>`;
    }).join("")}</ul>` : empty("No usage in this interval.")}</div>`;
  };
  return `<section class="card usage-share"><h2>Top cost shares</h2>${ranking("agents", "Agents")}${ranking("stations", "Stations")}</section>`;
}
