import { dispatchAudit } from "../dispatch/gate.ts";
import { humanMandateHtml } from "./pages.ts";
import type { PageQuery } from "./pagination.ts";
import { esc, formatTime } from "./util.ts";

export function topologyContent(stationId: string, pages: PageQuery) {
  const { accepted, rejected } = dispatchAudit(stationId);
  const mandates = accepted.filter(row => row.user_mandates?.length).sort((a, b) => b.at - a.at);
  const totals = { dispatches: mandates.length, items: mandates.reduce((sum, row) => sum + row.user_mandates.length, 0) };
  const byRule: Record<string, number> = Object.create(null);
  for (const row of rejected) for (const rule of new Set<string>((row.findings ?? []).map((item: any) => item.rule)))
    byRule[rule] = (byRule[rule] ?? 0) + 1;
  const lengths = accepted.map(row => row.text_chars).filter(Number.isFinite).sort((a, b) => a - b);
  const mid = Math.floor(lengths.length / 2);
  const median = !lengths.length ? "—" : lengths.length % 2 ? lengths[mid] : (lengths[mid - 1] + lengths[mid]) / 2;
  const target = (row: any) => row.target.session_id
    ? `<a href="/sessions/${encodeURIComponent(row.target.session_id)}">${esc(row.target.agent)}</a><small>${esc(row.target.session_id)}</small>`
    : esc(row.target.agent);
  return `<section class="card"><h2>Topology</h2><dl class="details">
    <dt>dispatches</dt><dd>${accepted.length}</dd><dt>rejected_by_rule</dt><dd>${esc(JSON.stringify(byRule))}</dd>
    <dt>master_text_chars_median</dt><dd>${median}</dd><dt>relay_count</dt><dd>${(byRule.S2 ?? 0) + (byRule.R5 ?? 0)}</dd>
    <dt>user_mandate_dispatches</dt><dd>${totals.dispatches} · ${totals.items}</dd></dl></section>
    <section class="card" id="user-mandates"><h2>User mandates</h2>${pages.list("mandates_page", "User mandates", mandates, rows =>
      rows.length ? `<div class="table-wrap"><table class="resource-list"><thead><tr><th>Time</th><th>Session</th><th>Goal</th><th>User mandates</th></tr></thead><tbody>${rows.map(row =>
        `<tr><td>${esc(formatTime(row.at))}</td><td>${target(row)}</td><td>${esc(row.goal)}</td><td>${humanMandateHtml(row.user_mandates)}</td></tr>`).join("")}</tbody></table></div>` : "—", "user-mandates")}</section>
    <section class="card" id="dispatch-rejections"><h2>Dispatch rejections</h2>${pages.list("dispatch_rejections_page", "Dispatch rejections", rejected.sort((a, b) => b.at - a.at), rows =>
      rows.length ? `<div class="table-wrap"><table class="resource-list"><thead><tr><th>Time</th><th>Session</th><th>Goal</th><th>Findings</th></tr></thead><tbody>${rows.map(row =>
        `<tr><td>${esc(formatTime(row.at))}</td><td>${target(row)}</td><td>${esc(row.original?.text)}${humanMandateHtml(row.original?.user_mandates)}</td><td>${(row.findings ?? []).map((item: any) => `<small><code>${esc(item.rule)}</code> ${esc(item.span)}</small>`).join("")}</td></tr>`).join("")}</tbody></table></div>` : "—", "dispatch-rejections")}</section>`;
}
