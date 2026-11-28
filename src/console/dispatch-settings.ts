import type { DispatchGate } from "../dispatch/settings.ts";
import { esc, formatTime } from "./util.ts";
import { layout } from "./pages.ts";
import { PageQuery } from "./pagination.ts";

export interface DispatchPolicyEntry {
  at?: number;
  previous?: DispatchGate | null;
  gate?: DispatchGate;
  origin?: "local_config" | "console";
}

const modeDescriptions: [DispatchGate, string, string][] = [
  ["enforce", "Enforce (default)", "Reject prescriptive dispatches and return findings without starting a turn."],
  ["advisory", "Advisory", "Deliver the dispatch, attach advisory findings, and write the audit log."],
  ["off", "Off", "Deliver without dispatch checks. The persistent warning remains visible on every console page."],
];

export function dispatchSettingsPage(current: DispatchGate, entries: DispatchPolicyEntry[], pages: PageQuery) {
  const options = modeDescriptions.map(([value, label, description]) => `<label><input type="radio" name="gate" value="${value}"${value === current ? " checked" : ""}> <strong>${label}</strong><small>${description}</small></label>`).join("");
  const form = `<section class="card editor"><h2>Dispatch checks</h2><p class="muted">Only a human using this console or editing the local configuration can change this policy. Agents and MCP tools cannot override it.</p>
    <form method="post" action="/api/op" data-op="dispatch_settings" data-success="reload"><fieldset><legend>Mode</legend>${options}</fieldset><button type="submit">Save dispatch policy</button></form></section>`;
  const audit = pages.list("dispatch_policy_page", "Dispatch policy audit", entries, rows => rows.length ? `<div class="table-wrap"><table class="resource-list"><thead><tr><th scope="col">Time</th><th scope="col">Previous</th><th scope="col">Mode</th><th scope="col">Changed by</th></tr></thead><tbody>${rows.map(entry => `<tr><td>${esc(formatTime(entry.at))}</td><td>${esc(entry.previous ?? "Initial observation")}</td><td><code>${esc(entry.gate ?? "unknown")}</code></td><td>${esc(entry.origin === "console" ? "Human console" : "Local configuration")}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">No dispatch policy changes have been recorded.</p>`, "dispatch-policy-audit");
  return layout("Dispatch settings", `<header class="page-heading"><div><h1>Settings</h1><p>Human-only controls for dispatch policy.</p></div></header>${form}<section class="card" id="dispatch-policy-audit"><div class="section-heading"><h2>Policy audit</h2></div><p class="muted">Latest observed local configuration and console changes.</p>${audit}</section>`, "settings");
}
