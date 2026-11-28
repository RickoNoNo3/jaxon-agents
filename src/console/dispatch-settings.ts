import type { DispatchGate } from "../dispatch/settings.ts";
import type { ContinuityEvent, ContinuityGate } from "../sessions/continuity.ts";
import { esc, formatTime } from "./util.ts";
import { layout } from "./pages.ts";
import { PageQuery } from "./pagination.ts";

export interface DispatchPolicyEntry {
  at?: number;
  previous?: DispatchGate | null;
  gate?: DispatchGate;
  origin?: "local_config" | "console";
}

export interface ContinuityPolicyEntry {
  at?: number;
  previous?: ContinuityGate | null;
  gate?: ContinuityGate;
  actor?: string;
}

const modeDescriptions: [DispatchGate, string, string][] = [
  ["enforce", "Enforce (default)", "Reject prescriptive dispatches and return findings without starting a turn."],
  ["advisory", "Advisory", "Deliver the dispatch, attach advisory findings, and write the audit log."],
  ["off", "Off", "Deliver without dispatch checks. The persistent warning remains visible on every console page."],
];

export function dispatchSettingsPage(current: DispatchGate, entries: DispatchPolicyEntry[], pages: PageQuery,
  continuity: { gate: ContinuityGate; changes: ContinuityPolicyEntry[]; loosened: ContinuityEvent[] }) {
  const options = modeDescriptions.map(([value, label, description]) => `<label><input type="radio" name="gate" value="${value}"${value === current ? " checked" : ""}> <strong>${label}</strong><small>${description}</small></label>`).join("");
  const form = `<section class="card editor"><h2>Dispatch checks</h2><p class="muted">Only a human using this console or editing the local configuration can change this policy. Agents and MCP tools cannot override it.</p>
    <form method="post" action="/api/op" data-op="dispatch_settings" data-success="reload"><fieldset><legend>Mode</legend>${options}</fieldset><button type="submit">Save dispatch policy</button></form></section>`;
  const audit = pages.list("dispatch_policy_page", "Dispatch policy audit", entries, rows => rows.length ? `<div class="table-wrap"><table class="resource-list"><thead><tr><th scope="col">Time</th><th scope="col">Previous</th><th scope="col">Mode</th><th scope="col">Changed by</th></tr></thead><tbody>${rows.map(entry => `<tr><td>${esc(formatTime(entry.at))}</td><td>${esc(entry.previous ?? "Initial observation")}</td><td><code>${esc(entry.gate ?? "unknown")}</code></td><td>${esc(entry.origin === "console" ? "Human console" : "Local configuration")}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">No dispatch policy changes have been recorded.</p>`, "dispatch-policy-audit");
  const continuityGateOptions = (["enforce", "advisory", "off"] as const).map(value => `<option value="${value}"${continuity.gate === value ? " selected" : ""}>${value[0]!.toUpperCase() + value.slice(1)}</option>`).join("");
  const continuityForm = `<section class="card editor"><h2>Session continuity checks</h2><p class="muted">Control the checkpoint when dispatching to an existing session. Advisory records findings without blocking; Off skips checks. Exhausted sessions are never released through the console.</p>
    <form method="post" action="/api/op" data-op="continuity_settings" data-success="reload" class="inline-form"><label>Gate<select name="gate">${continuityGateOptions}</select></label><button type="submit">Save continuity policy</button></form></section>`;
  const continuityAudit = pages.list("continuity_policy_page", "Continuity policy audit", continuity.changes, rows => rows.length ? `<div class="table-wrap"><table class="resource-list"><thead><tr><th scope="col">Time</th><th scope="col">Previous</th><th scope="col">Gate</th><th scope="col">Changed by</th></tr></thead><tbody>${rows.map(entry => `<tr><td>${esc(formatTime(entry.at))}</td><td>${esc(entry.previous ?? "Initial observation")}</td><td><code>${esc(entry.gate ?? "unknown")}</code></td><td>${esc(entry.actor ?? "Human console")}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">No continuity gate changes have been recorded.</p>`, "continuity-policy-audit");
  const loosened = pages.list("continuity_tier_page", "Tier loosened after a block", continuity.loosened, rows => rows.length ? `<div class="table-wrap"><table class="resource-list"><thead><tr><th scope="col">Time</th><th scope="col">Preset</th><th scope="col">Previous</th><th scope="col">New tier</th><th scope="col">Flag</th></tr></thead><tbody>${rows.map(event => `<tr><td>${esc(formatTime(event.at))}</td><td>${esc(event.agent ?? "unknown")}</td><td>${esc(event.previous_tier ?? "unknown")}</td><td><code>${esc(event.tier ?? "unknown")}</code></td><td><span class="badge warning">loosened_after_block</span></td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">No tier loosening after a continuity block has been recorded.</p>`, "continuity-tier-loosened");
  return layout("Dispatch settings", `<header class="page-heading"><div><h1>Settings</h1><p>Human-only controls for dispatch and session continuity policy.</p></div></header>${form}${continuityForm}<section class="card" id="dispatch-policy-audit"><div class="section-heading"><h2>Dispatch policy audit</h2></div><p class="muted">Latest observed local configuration and console changes.</p>${audit}</section><section class="card" id="continuity-policy-audit"><div class="section-heading"><h2>Continuity policy audit</h2></div><p class="muted">Human gate changes recorded in the continuity ledger.</p>${continuityAudit}</section><section class="card" id="continuity-tier-loosened"><div class="section-heading"><h2>Tier loosened after a block</h2></div><p class="muted">Role-tier changes within ten minutes of a continuity block are marked for review.</p>${loosened}</section>`, "settings");
}
