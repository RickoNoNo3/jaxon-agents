import { cacheHit, NO_STATION, summarizeDashboardUsage, usageTabs, type UsageBounds, type UsageRecord, type UsageRow, type UsageTab } from "../sessions/dashboard-usage.ts";
import { PAGE_SIZE, type PageQuery } from "./pagination.ts";
import { badge, layout } from "./pages.ts";
import { compositionChart, costShareChart, percentage, tokens, trendChart, usd } from "./usage-charts.ts";
import { civilDay, DAY, localField, presets, rangeTime, usageHref, type UsageQuery } from "./usage-range.ts";
import { esc } from "./util.ts";

const labels: Record<UsageTab, string> = { tasks: "Tasks", sessions: "Sessions", agents: "Agents", stations: "Stations" };
const keyLabels: Record<UsageTab, string> = { tasks: "Task", sessions: "Session", agents: "Agent", stations: "Station" };
const breakdown = "usage-breakdown";

function rangeBar(query: UsageQuery, domain: UsageBounds | null, undated: number) {
  const end = Date.now();
  const from = query.range === "custom" ? query.from : localField(domain?.start ?? end - 7 * DAY);
  const to = query.range === "custom" ? query.to : localField(domain?.end ?? end);
  const interval = domain ? `${rangeTime(domain.start, domain.end)} → ${rangeTime(domain.end, domain.start)}` : "No dated usage";
  return `<section class="card usage-range" aria-label="Usage time range"><div class="usage-range-row">
    <nav class="usage-presets" aria-label="Preset time ranges">${Object.entries(presets).map(([range, label]) =>
      `<a href="${esc(usageHref({ range: range as keyof typeof presets, tab: query.tab }))}"${query.range === range ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>
    <details class="usage-custom"${query.range === "custom" ? ' data-current="true"' : ""}><summary>Custom${query.range === "custom" ? " (active)" : ""}</summary>
    <form class="filters usage-custom-form" method="get" action="/usage"><input type="hidden" name="range" value="custom"><input type="hidden" name="tab" value="${query.tab}">
      <label>From (inclusive)<input name="from" type="datetime-local" step="any" value="${esc(from)}" required></label>
      <label>To (exclusive)<input name="to" type="datetime-local" step="any" value="${esc(to)}" required></label>
      <div class="filter-actions"><button class="secondary" type="submit">Apply</button></div></form></details>
    <div class="usage-range-caption"><strong>${esc(interval)}</strong><small>Daemon local time${undated ? ` · ${undated.toLocaleString()} undated ${undated === 1 ? "call" : "calls"} included` : ""}</small></div></div></section>`;
}

function kpis(summary: ReturnType<typeof summarizeDashboardUsage>, domain: UsageBounds | null) {
  const { totals, dated, rows, dailySessions, dailyHit } = summary;
  const days = domain && domain.end > domain.start ? civilDay(domain.end - 1) - civilDay(domain.start) + 1 : 0;
  const daily = (value: number, format: (n: number) => string) => days > 0 ? format(value / days) : "—";
  return `<section class="stats usage-kpis" aria-label="Usage totals">
    <div><span>Total cost · USD</span><strong>${esc(usd(totals.cost.total))}</strong><small>Daily average: ${esc(daily(dated.cost.total, usd))}</small></div>
    <div><span>Total tokens</span><strong>${tokens(totals.tokens.total)}</strong><small>${tokens(totals.tokens.input)} in · ${tokens(totals.tokens.output)} out</small><small>Daily average: ${daily(dated.tokens.total, tokens)}</small></div>
    <div><span>Active sessions</span><strong>${rows.sessions.length.toLocaleString()}</strong><small>Daily average: ${daily(dailySessions, tokens)}</small></div>
    <div><span>Cache hit rate</span><strong>${percentage(cacheHit(totals.tokens))}</strong><small>Daily average: ${dailyHit === null ? "—" : percentage(dailyHit)}</small></div>
    </section>`;
}

function usageTable(rows: UsageRow[], tab: UsageTab) {
  if (!rows.length) return '<p class="empty">No usage recorded in this interval.</p>';
  const count = (value: number) => `<td class="usage-value" title="${esc(value.toLocaleString())}">${tokens(value)}</td>`;
  const headers = tab === "sessions" ? "<th>Agent</th><th>Task</th><th>Station</th><th>Status</th>"
    : `${tab === "stations" ? "<th>Station ID</th>" : ""}<th>Sessions</th>`;
  return `<div class="table-wrap"><table class="usage-table"><thead><tr><th>${keyLabels[tab]}</th>${headers}
    <th aria-sort="descending">Cost (USD) ↓</th><th>Total tokens</th><th>Input</th><th>Output</th><th>Cache read</th><th>Cache write</th><th>Calls</th></tr></thead>
    <tbody>${rows.map(row => {
      const session = row.session;
      const name = session ? `<a href="/sessions/${encodeURIComponent(session.session_id)}">${esc(row.name)}</a>` : esc(row.name);
      return `<tr><th scope="row">${name}</th>${session ? `<td>${esc(session.agent)}</td><td>${esc(session.task_id ?? "—")}</td><td>${esc(session.station?.name ?? NO_STATION)}</td><td>${badge(session.status)}</td>`
        : `${tab === "stations" ? `<td>${esc(row.id || "—")}</td>` : ""}${count(row.sessions.size)}`}
        <td class="usage-value">${esc(usd(row.cost.total))}</td>${(["total", "input", "output", "cacheRead", "cacheWrite"] as const).map(key => count(row.tokens[key])).join("")}${count(row.calls)}</tr>`;
    }).join("")}</tbody></table></div>`;
}

export function usagePage(records: readonly UsageRecord[], bounds: UsageBounds | null, query: UsageQuery, pages: PageQuery) {
  const summary = summarizeDashboardUsage(records);
  const domain = bounds ?? summary.observed;
  const { tab } = query;
  const title = labels[tab];
  const body = `<header class="page-heading"><h1>Usage</h1></header>
    ${rangeBar(query, domain, summary.totals.calls - summary.dated.calls)}${kpis(summary, domain)}
    ${trendChart(records, domain, query)}<div class="usage-charts">
    ${compositionChart(summary.totals)}${costShareChart(summary.rows, summary.totals.cost.total, query)}</div>
    <nav class="view-nav" aria-label="Usage breakdown">${usageTabs.map(key => `<a href="${esc(usageHref({ ...query, tab: key, page: 1 }, breakdown))}"${key === tab ? ' aria-current="page"' : ""}>${labels[key]}</a>`).join("")}</nav>
    <section id="${breakdown}"><h2>${title}</h2>${pages.list("page", title, summary.rows[tab], slice => usageTable(slice, tab), breakdown, PAGE_SIZE,
      page => usageHref({ ...query, page }, breakdown))}</section>`;
  return layout("Usage", body, "usage");
}
