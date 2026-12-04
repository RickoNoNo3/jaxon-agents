import { dispatchAudit } from "../dispatch/gate.ts";
import type { PageQuery } from "./pagination.ts";
import { esc, formatTime } from "./util.ts";
import { continuityLedger } from "../sessions/continuity.ts";

export function topologyContent(stationId: string, pages: PageQuery) {
  const { accepted, rejected } = dispatchAudit(stationId);
  const byRule: Record<string, number> = Object.create(null);
  for (const row of rejected) for (const rule of new Set<string>((row.findings ?? []).map((item: any) => item.rule)))
    byRule[rule] = (byRule[rule] ?? 0) + 1;
  const lengths = accepted.map(row => row.text_chars).filter(Number.isFinite).sort((a, b) => a - b);
  const mid = Math.floor(lengths.length / 2);
  const median = !lengths.length ? "—" : lengths.length % 2 ? lengths[mid] : (lengths[mid - 1] + lengths[mid]) / 2;
  const target = (row: any) => row.target.session_id
    ? `<a href="/sessions/${encodeURIComponent(row.target.session_id)}">${esc(row.target.agent)}</a><small>${esc(row.target.session_id)}</small>`
    : esc(row.target.agent);
  const since = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const currentKinds = new Set(["advice_observed", "follows", "proceed", "context_confirmed", "replace", "reuse_missed", "loosened_after_advice"]);
  const continuityEvents = continuityLedger.read(since)
    .filter((event) => event.station_id === stationId && event.gate !== "off" && currentKinds.has(event.kind)).reverse();
  const metrics = continuityLedger.metrics(since, stationId);
  const trend = `<section class="card" id="continuity-trend"><div class="section-heading"><h2>Continuity trend (30 days)</h2></div>
    <dl class="details">${Object.entries(metrics).map(([name, value]) => `<dt>${esc(name)}</dt><dd>${esc(typeof value === "number" && name.endsWith("_rate") ? `${(value * 100).toFixed(1)}%` : value)}</dd>`).join("")}</dl>
    ${pages.list("continuity_trend_page", "Continuity trend (30 days)", continuityEvents, (rows) => rows.length ? `<div class="table-wrap"><table class="resource-list"><thead><tr><th>Time</th><th>Session</th><th>Event</th><th>Advice</th><th>Signals</th></tr></thead><tbody>${rows.map((event) => `<tr><td>${esc(formatTime(event.at))}</td><td>${event.session_id ? `<a href="/sessions/${encodeURIComponent(event.session_id)}">${esc(event.agent)}</a><small>${esc(event.session_id)}</small>` : esc(event.agent ?? "—")}</td><td><code>${esc(event.kind)}</code><small>${esc(event.via ?? "")}</small></td><td>${esc(event.advice ?? "—")}</td><td>${(event.signals ?? []).map((signal) => `<small><code>${esc(signal.code)}</code>: ${esc(signal.fact)}</small>`).join("") || "—"}</td></tr>`).join("")}</tbody></table></div>` : "—", "continuity-trend")}</section>`;
  return `<section class="card"><h2>Topology</h2><dl class="details">
    <dt>dispatches</dt><dd>${accepted.length}</dd><dt>rejected_by_rule</dt><dd>${esc(JSON.stringify(byRule))}</dd>
    <dt>master_text_chars_median</dt><dd>${median}</dd><dt>relay_count</dt><dd>${(byRule.S2 ?? 0) + (byRule.R5 ?? 0)}</dd></dl></section>
    ${trend}<section class="card" id="dispatch-rejections"><h2>Dispatch rejections</h2>${pages.list("dispatch_rejections_page", "Dispatch rejections", rejected.sort((a, b) => b.at - a.at), rows =>
      rows.length ? `<div class="table-wrap"><table class="resource-list"><thead><tr><th>Time</th><th>Session</th><th>Goal</th><th>Findings</th></tr></thead><tbody>${rows.map(row =>
        `<tr><td>${esc(formatTime(row.at))}</td><td>${target(row)}</td><td>${esc(row.original?.text)}</td><td>${(row.findings ?? []).map((item: any) => `<small><code>${esc(item.rule)}</code>${item.rule === "S2" || (item.rule === "S1" && /^user_mandates /.test(item.span)) ? "" : ` ${esc(item.span)}`}</small>`).join("")}</td></tr>`).join("")}</tbody></table></div>` : "—", "dispatch-rejections")}</section>`;
}
