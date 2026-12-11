import type { RetryCapabilityRecord } from "../readiness/retry-capability.ts";
import { badge } from "./pages.ts";
import { PageQuery } from "./pagination.ts";
import { esc } from "./util.ts";

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`;

function decisionForm(record: RetryCapabilityRecord, decision: "authorize" | "revoke" | "reject") {
  const labels = { authorize: "Authorize", revoke: "Revoke", reject: "Reject" } as const;
  const confirmations = {
    authorize: "Authorize unverified network recovery for this exact source and configuration fingerprint? The capability remains pending_human and its blocker remains set.",
    revoke: "Revoke risk authorization for this exact source and configuration fingerprint?",
    reject: "Reject this exact source and configuration fingerprint? Rejected capabilities always refuse execution.",
  } as const;
  return `<form method="post" action="/api/op" data-op="retry_capability_decide" data-success="reload" data-confirm="${esc(confirmations[decision])}">
    ${hidden("fingerprint", record.fingerprint)}${hidden("decision", decision)}
    <button type="submit" class="${decision === "reject" ? "danger" : "secondary"}">${labels[decision]}</button></form>`;
}

function probeForm(record: RetryCapabilityRecord) {
  return `<form method="post" action="/api/op" data-op="retry_capability_probe" data-success="reload">
    ${hidden("fingerprint", record.fingerprint)}<button type="submit" class="secondary">Probe</button></form>`;
}

function actions(record: RetryCapabilityRecord) {
  if (record.state === "rejected") return '<span class="muted">—</span>';
  const decisions = record.state === "pending_human"
    ? `${record.risk_authorized ? decisionForm(record, "revoke") : decisionForm(record, "authorize")}${decisionForm(record, "reject")}` : "";
  return `<div class="row-actions">${probeForm(record)}${decisions}</div>`;
}

function table(rows: RetryCapabilityRecord[]) {
  if (!rows.length) return '<p class="empty">No source retry capabilities recorded.</p>';
  return `<div class="table-wrap"><table class="resource-list"><thead><tr><th>Source</th><th>Fingerprint</th><th>State</th><th>Risk authorization</th><th>Blocker</th><th class="row-action-cell">Actions</th></tr></thead><tbody>
    ${rows.map(record => `<tr><td><strong>${esc(record.harness)}</strong><small>${esc(record.provider)} · ${esc(record.transport)}</small></td>
      <td><code>${esc(record.fingerprint)}</code></td><td>${badge(record.state)}</td>
      <td>${record.risk_authorized ? "<code>network_recovery_unverified</code>" : '<span class="muted">—</span>'}</td>
      <td>${record.blocker ? `<code>${esc(record.blocker)}</code>` : '<span class="muted">—</span>'}</td>
      <td class="row-action-cell">${actions(record)}</td></tr>`).join("")}
  </tbody></table></div>`;
}

export function retryCapabilitySettings(records: RetryCapabilityRecord[], pages: PageQuery) {
  const sorted = [...records].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
  return `<section class="card editor" id="retry-capabilities"><div class="section-heading"><h2>Source retry capability</h2><code>BLOCKED_HARNESS_RETRY_CAPABILITY</code></div>
    ${pages.list("retry_capabilities_page", "Source retry capabilities", sorted, table, "retry-capabilities")}</section>`;
}
