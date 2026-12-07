import { nativeConnectionCard, nativeConnectionForm, nativeStates, nativeText } from "./native-connections.ts";
import { isNativeKind } from "../connections/native.ts";
import { nativeCapabilities } from "../native-cli/capabilities.ts";
import { adminScope } from "../agents/admin-scope.ts";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { BAILIAN, BAILIAN_BASE_URL, BAILIAN_MODELS } from "../connections/bailian.ts";
import { clerkSettingsCard } from "./clerk-settings.ts";
import { JAXON_LOGO_URL } from "./assets.ts";
import { consoleIcon } from "./icons.ts";
import { attrJson, esc, formatTime, readinessOf } from "./util.ts";
import { PAGE_SIZE, PageQuery } from "./pagination.ts";
import { activityPanel } from "./activity-page.ts";
import { isSessionSwitch, sessionSwitchKey, sessionSwitchValues } from "../agents/session-switch.ts";
import { duplicateDialog, duplicatedFromTag } from "./duplicate-forms.ts";
import { dispatchGate } from "../dispatch/settings.ts";
import { continuityGate } from "../sessions/continuity.ts";
import { CLERK_COPY } from "./clerk-copy.ts";

const TOOLS = ["read", "write", "edit", "bash", "grep", "find", "ls"];
const CONSOLE_UI_VERSION = "station-ui-11";
const LOGO_SRC = `${JAXON_LOGO_URL}?v=${CONSOLE_UI_VERSION}`;

export function viewNav(label: string, items: [string, string][], active: string) {
  return `<nav class="view-nav" aria-label="${esc(label)}">${items.map(([id, name]) =>
    `<a href="?view=${encodeURIComponent(id)}"${id === active ? ' aria-current="page"' : ""}>${esc(name)}</a>`
  ).join("")}</nav>`;
}

export function layout(title: string, body: string, page = "") {
  const gate = dispatchGate();
  const sessionContinuityGate = continuityGate();
  const nav = [
    ["/", "Overview", ["dashboard"]],
    ["/agents", "Agents", ["agents", "agent"]],
    ["/stations", "Stations", ["stations", "station"]],
    ["/sessions", "Sessions", ["sessions", "session"]],
    ["/connections", "Connections", ["connections", "flow"]],
    ["/usage", "Usage", ["usage"]],
    ["/settings", "Settings", ["settings"]],
  ] as const;
  const links = nav.map(([href, label, pages]) => {
    const current = pages.some((id) => id === page);
    return `<a href="${href}"${current ? ' aria-current="location"' : ""}>${label}</a>`;
  }).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · JaXon Agents</title>
<link rel="icon" type="image/svg+xml" href="${LOGO_SRC}">
<link rel="stylesheet" href="/assets/style.css?v=${CONSOLE_UI_VERSION}"><script src="/assets/app.js?v=${CONSOLE_UI_VERSION}" defer></script><script src="/assets/jaxon-chat.js?v=${CONSOLE_UI_VERSION}" defer></script></head>
<body data-page="${esc(page)}"><a class="skip-link" href="#main">Skip to content</a>
<header class="rail"><a class="brand" href="/"><img class="brand-mark" src="${LOGO_SRC}" width="32" height="32" alt="">JaXon Agents</a>
<nav aria-label="Console">${links}</nav></header>
<div id="toast" class="toast" role="status" aria-live="polite" hidden></div>
<main id="main" tabindex="-1">${gate === "enforce" ? "" : `<section class="banner warning dispatch-gate-banner" role="status"><strong>Dispatch checks are off.</strong> ${esc(CLERK_COPY.dispatch.banner)} <a href="/settings">Change in Settings</a></section>`}${sessionContinuityGate === "on" ? "" : `<section class="banner warning continuity-gate-banner" role="status"><strong>Continuity is off.</strong> ${esc(CLERK_COPY.continuity.banner)} <a href="/settings">Change in Settings</a></section>`}${body}</main><aside class="jaxon-dock" aria-label="Ask JaXon">
<button id="jaxon-launch" type="button" aria-expanded="false" aria-controls="jaxon-panel">${consoleIcon("spark")} Ask JaXon</button>
<section id="jaxon-panel" class="jaxon-conversation" role="dialog" aria-label="Ask JaXon" hidden>
</section></aside></body></html>`;
}

export const badge = (value: unknown) => `<span class="badge ${esc(String(value ?? "unknown").toLowerCase().replace(/[^a-z0-9_-]/g, ""))}">${esc(value ?? "unknown")}</span>`;
const empty = (text: string) => `<p class="empty">${esc(text)}</p>`;
const hidden = (name: string, value: unknown) => `<input type="hidden" name="${esc(name)}" value="${esc(value ?? "")}">`;
const submit = (label: string, className = "") => `<button class="${esc(className)}" type="submit">${esc(label)}</button>`;

function agentActions(agent: any) {
  const name = esc(agent.name);
  const removal = agent.name === "JaXon"
    ? '<button type="button" class="secondary" disabled title="JaXon is the system agent">Delete</button>'
    : `<form method="post" action="/api/op" data-op="agent_delete" data-success="reload" data-confirm="Permanently delete ${name}? Existing sessions keep their frozen snapshots.">
        ${hidden("name", agent.name)}${hidden("expected_rev", agent.revision)}
        <button type="submit" class="secondary row-delete" aria-label="Delete ${name}">Delete</button></form>`;
  return `<td class="agent-action-cell"><div class="agent-row-actions">
    <a class="quiet-link" href="/agents/${encodeURIComponent(agent.name)}?view=settings" aria-label="Edit ${name}">Edit</a>
    <a class="quiet-link" href="/agents/${encodeURIComponent(agent.name)}?view=advanced&amp;duplicate=1#duplicate-agent" aria-label="Duplicate ${name}">Duplicate</a>${removal}</div></td>`;
}

const sessionSwitchLabels = { strictly_eager: "Strictly eager", eager: "Eager", balanced: "Balanced", conservative: "Conservative" } as const;
function sessionSwitchLabel(value: unknown) {
  return isSessionSwitch(value) ? sessionSwitchLabels[value] : "—";
}
const sessionSwitchAdvice = {
  strictly_eager: "Lowest tolerance for redundant context: start a new session for each task.",
  eager: "Low tolerance: reuse a session within one scenario or version.",
  balanced: "Medium tolerance: keep the same session and switch once redundant context from different versions becomes confusing.",
  conservative: "Highest tolerance: keep the same session unless a switch is explicitly requested.",
} as const;
export function sessionSwitchTag(value: unknown) {
  if (!isSessionSwitch(value)) return "—";
  return `<span class="resource-tag" title="${esc(sessionSwitchAdvice[value])}">${sessionSwitchLabel(value)}</span>`;
}
function sessionSwitchSelect(value: unknown) {
  const current = isSessionSwitch(value) ? value : "";
  return `<label>Context redundancy tolerance<select name="session_switch" data-original="${current}">
    <option value=""${current === "" ? " selected" : ""}>Use default (Balanced)</option>
    ${sessionSwitchValues.map(choice => `<option value="${choice}"${choice === current ? " selected" : ""}>${sessionSwitchLabels[choice]}</option>`).join("")}
  </select><small class="setting-description">${esc(CLERK_COPY.redundancyTolerance)}</small></label>`;
}

function agentCards(agents: any[], showActions = false) {
  if (!agents.length) return empty("No agents have been created.");
  return `<div class="table-wrap"><table class="resource-list"><thead><tr><th>Agent</th><th>Readiness</th><th>Revision</th><th scope="col">Session switch</th>${showActions ? '<th class="agent-action-cell" scope="col">Actions</th>' : ""}</tr></thead>
  <tbody>${agents.map((agent) => `<tr>
    <td><a href="/agents/${encodeURIComponent(agent.name)}">${esc(agent.name)}</a><small>${esc(agent.description)}</small>${duplicatedFromTag(agent.duplicated_from, `/agents/${encodeURIComponent(agent.duplicated_from?.name ?? "")}`)}</td>
    <td>${badge(readinessOf(agent))}${agent.readiness?.reason ? `<small>${esc(agent.readiness.reason)}</small>` : ""}</td>
    <td><code>${esc(agent.revision ?? "—")}</code></td><td>${sessionSwitchTag(agent.session_switch)}</td>${showActions ? agentActions(agent) : ""}
  </tr>`).join("")}</tbody></table></div>`;
}

function sessionRows(sessions: any[]) {
  if (!sessions.length) return empty("No matching sessions.");
  return `<div class="table-wrap"><table class="resource-list"><thead><tr><th>Session</th><th>Agent</th><th>Task / workspace</th><th>Status</th><th>Updated</th></tr></thead><tbody>${sessions.map((s) => `<tr><td><a href="/sessions/${encodeURIComponent(s.session_id)}">${esc(s.session_id)}</a>${s.has_pending_request ? `<small>input required</small>` : ""}${duplicatedFromTag(s.duplicated_from, `/sessions/${encodeURIComponent(s.duplicated_from?.session_id ?? "")}`)}<small><a href="/sessions/${encodeURIComponent(s.session_id)}?duplicate=1#duplicate-session">Duplicate</a></small></td><td>${esc(s.agent)}</td><td>${esc(s.task_id ?? "—")}<small>${esc(s.workspace)}</small></td><td>${badge(s.status)}${s.aborts?.length ? `<small><a href="/sessions/${encodeURIComponent(s.session_id)}#session-aborts">${esc(s.aborts.length)} unresolved abort${s.aborts.length === 1 ? "" : "s"}</a></small>` : ""}</td><td>${esc(formatTime(s.updated_at))}</td></tr>`).join("")}</tbody></table></div>`;
}

type AbortWork = { session_id: string; agent?: string; abort_id: string; reason: string; source: "member" | "failure"; created_at: string | number; turn_id?: string };
const abortWork = (sessions: any[]): AbortWork[] => sessions.flatMap(session => (session.aborts ?? []).map((abort: any) => ({
  session_id: session.session_id, agent: session.agent, abort_id: abort.abort_id, reason: abort.reason,
  source: abort.source, created_at: abort.created_at, ...(abort.turn_id ? { turn_id: abort.turn_id } : {}),
})));
const resolveAbortForm = (abortId: string) => `<form method="post" action="/api/op" data-op="session_abort_resolve" data-success="reload" data-confirm="Resolve this abort and allow eligible queued work to resume?">
  <input type="hidden" name="abort_ids" value="${esc(JSON.stringify([abortId]))}" data-json>${submit("Resolve", "secondary")}</form>`;
function abortWorkTable(rows: AbortWork[]) {
  if (!rows.length) return empty("No unresolved aborts.");
  return `<div class="table-wrap"><table class="resource-list"><thead><tr><th>Session</th><th>Abort</th><th>Reason</th><th>Created</th><th>Action</th></tr></thead><tbody>${rows.map(row => `<tr>
    <td><a href="/sessions/${encodeURIComponent(row.session_id)}#session-aborts">${esc(row.agent ?? row.session_id)}</a><small><code>${esc(row.session_id)}</code></small></td>
    <td><code>${esc(row.abort_id)}</code><small>${badge(row.source)}${row.turn_id ? ` · turn <code>${esc(row.turn_id)}</code>` : ""}</small></td>
    <td>${esc(row.reason)}</td><td>${esc(formatTime(row.created_at))}</td><td>${resolveAbortForm(row.abort_id)}</td></tr>`).join("")}</tbody></table></div>`;
}

export function dashboardContent(data: { service: any; agents: any[]; sessions: any[] }, pages: PageQuery) {
  const active = data.sessions.filter((s) => s.status !== "closed");
  const needsInput = active.filter((s) => s.waiting_input);
  const needsResolution = abortWork(data.sessions);
  return `<div class="stats">
  <a href="/sessions"><strong>${active.length}</strong><span>Active sessions</span></a>
  <a href="/agents"><strong>${data.agents.length}</strong><span>Installed agents</span></a>
  <a href="/sessions?status=waiting_input"><strong>${needsInput.length}</strong><span>Awaiting input</span></a>
  <a href="#needs-resolution"><strong>${needsResolution.length}</strong><span>Needs resolution</span></a>
</div>
<section id="needs-resolution"><div class="section-heading"><h2>Needs resolution</h2></div>${pages.list("aborts_page", "Needs resolution", needsResolution, abortWorkTable, "needs-resolution")}</section>
<section id="active-sessions"><div class="section-heading"><h2>Active sessions</h2><a href="/sessions">All sessions →</a></div>${pages.list("sessions_page", "Active sessions", active, rows => rows.length ? sessionRows(rows) : empty("No active sessions."), "active-sessions")}</section>
<section id="agent-readiness"><div class="section-heading"><h2>Agent readiness</h2><a href="/agents">Manage agents →</a></div>${pages.list("agents_page", "Agent readiness", data.agents, rows => agentCards(rows), "agent-readiness")}</section>
<details class="drawer"><summary>Service details</summary><dl class="details">
<dt>Version</dt><dd>${esc(data.service?.version)}</dd><dt>Fingerprint</dt><dd><code>${esc(data.service?.fingerprint)}</code></dd>
<dt>Console</dt><dd>${esc(data.service?.console_url)}</dd><dt>Session counts</dt><dd><code>${esc(JSON.stringify(data.service?.sessions ?? {}))}</code></dd></dl></details>`;
}

export function dashboardPage(data: Parameters<typeof dashboardContent>[0], pages: PageQuery) {
  return layout("Dashboard", `<header class="page-heading"><h1>Overview</h1><span id="sse-state" class="muted">Connecting live updates…</span></header>
    ${activityPanel("", true)}<div id="dashboard-content">${dashboardContent(data, pages)}</div>`, "dashboard");
}

const option = (value: string, label: string) => `<option value="${esc(value)}">${esc(label)}</option>`;

let apiOptions: string | undefined;

function createConnectionForm() {
  apiOptions ??= builtinProviders()
    .filter((provider) => provider.auth.apiKey && provider.id !== BAILIAN)
    .map(({ id, name }) => ({ id, label: name || id }))
    .sort((a, b) => a.label.localeCompare(b.label))
    .map(({ id, label }) => option(`api:${id}`, `${label} API`)).join("");

  return `<section class="conn-panel"><h2>Add connection</h2>
<form method="post" action="/api/op" data-op="connection_create" data-redirect="/flows/{flow_id}" class="conn-form">
  <fieldset id="connection-provider" class="conn-kind">
    <legend>Connection type</legend>
    <label><input type="radio" name="connection_kind" value="api" checked> API</label>
    <label><input type="radio" name="connection_kind" value="oauth"> OAuth</label>
    <label><input type="radio" name="connection_kind" value="custom"> Custom</label>
    ${Object.entries(nativeText).map(([kind, info]) => `<label><input type="radio" name="connection_kind" value="${esc(kind)}"> ${esc(info.name)}</label>`).join("")}
  </fieldset>
  <fieldset data-connection-kind="api">
    <label>Provider<select data-provider-picker required>
      <option value="" disabled selected>Choose a provider…</option>
      ${apiOptions}
      ${option(`api:${BAILIAN}`, "Alibaba Cloud Bailian API")}
    </select></label>
  </fieldset>
  <fieldset data-connection-kind="oauth" disabled hidden>
    <label>Provider<select data-provider-picker required>
      <option value="" disabled selected>Choose a provider…</option>
      ${option("oauth:anthropic", "Anthropic OAuth")}
      ${option("oauth:openai-codex", "OpenAI Codex OAuth")}
    </select></label>
  </fieldset>
  <fieldset data-connection-kind="custom" disabled hidden>
    <label>Protocol<select data-provider-picker required>
      <option value="" disabled selected>Choose a protocol…</option>
      ${option("custom:openai", "OpenAI-compatible")}
      ${option("custom:anthropic", "Anthropic-compatible")}
      ${option("custom:google", "Google-compatible")}
    </select></label>
  </fieldset>
  <fieldset data-for="custom" disabled hidden>
    <label>Provider ID<input name="provider" required spellcheck="false" placeholder="my-endpoint"><small>Use the provider ID from your agent’s models.json.</small></label>
    <label>API base URL<input name="baseUrl" type="url" required placeholder="https://…" spellcheck="false"></label>
    <label>Model ID<input name="modelId" required placeholder="Exact model ID served by this endpoint" spellcheck="false"></label>
  </fieldset>
  <fieldset data-for="api custom" disabled hidden>
    <label>API key<input name="customKey" type="password" autocomplete="new-password" required></label>
  </fieldset>
  <fieldset data-for="api" data-provider-fields="api:${BAILIAN}" disabled hidden>
    <label>API base URL <small>(optional)</small><input name="baseUrl" type="url" spellcheck="false" placeholder="${esc(BAILIAN_BASE_URL)}" disabled></label>
    <label>Chat model ID <small>(optional)</small><input name="modelId" spellcheck="false" placeholder="${esc(BAILIAN_MODELS[0])}" disabled></label>
  </fieldset>
  <fieldset data-for="oauth api custom" disabled hidden>
    <label>Connection name <small>(optional)</small><input name="label" placeholder="Use provider ID"></label>
  </fieldset>
  <fieldset data-for="api custom" disabled hidden>
    <details class="conn-advanced"><summary>Environment variables</summary>
      <label>JSON object<textarea name="customEnv" data-json spellcheck="false" placeholder='{"REGION":"us-east-1"}'></textarea></label>
    </details>
  </fieldset>
  ${nativeConnectionForm()}
  <fieldset class="conn-submit" data-for="oauth api custom" disabled hidden>
    <button type="submit">Verify and save</button>
  </fieldset>
</form></section>`;
}

function connectionConsumers(consumers: unknown) {
  const values = Array.isArray(consumers) ? consumers : [];
  if (!values.length) return "None";
  return `<div class="tag-list">${values.map((value) => `<span class="resource-tag"${String(value).startsWith("[SYS]") ? ' title="Built-in system consumer"' : ""}>${esc(value)}</span>`).join("")}</div>`;
}

function savedConnection(c: any, highlight = false) {
  const id = hidden("connection_id", c.connection_id);
  return `<details id="${esc(c.connection_id)}" class="conn-item${highlight ? " just-saved" : ""}"><summary>
    <span class="conn-identity"><strong>${esc(c.label)}</strong><small>${esc(c.provider)} · ${c.method === "oauth" ? "OAuth" : "API key"}</small></span>
    ${badge(c.status)}</summary><div class="conn-item-body">
    <dl><dt>Connection ID</dt><dd><code>${esc(c.connection_id)}</code></dd>
    <dt>Generation</dt><dd>${esc(c.generation)}</dd>
    <dt>Last check</dt><dd>${esc(c.last_check?.result ?? "Not checked")} ${c.last_check?.at ? esc(formatTime(c.last_check.at)) : ""}</dd>
    <dt>Used by</dt><dd>${connectionConsumers(c.used_by)}</dd></dl>
    <form method="post" action="/api/op" data-op="connection_test" data-success="reload">${id}${submit("Test connection", "secondary")}</form>
    <details><summary>Update credentials</summary><form method="post" action="/api/op" data-op="connection_relogin" data-redirect="/flows/{flow_id}">${id}
      ${c.method === "oauth" ? "" : `<label>Replacement API key<input type="password" name="customKey" autocomplete="new-password"></label><label>Environment variables (optional JSON)<textarea name="customEnv" data-json></textarea></label>`}
      ${submit(c.method === "oauth" ? "Sign in again" : "Verify credentials", "secondary")}</form></details>
    <details><summary>Rename or delete</summary><form method="post" action="/api/op" data-op="connection_rename" data-success="reload">${id}
      <label>Connection name<input name="label" required value="${esc(c.label)}"></label>${submit("Rename", "secondary")}</form>
      <form method="post" action="/api/op" data-op="connection_delete" data-success="reload" data-confirm="Delete this connection? References from agents or live sessions will prevent deletion.">${id}${submit("Delete connection", "danger")}</form></details>
  </div></details>`;
}

function connectionFeedback(flow: any, requested: boolean, connectionUrl: string) {
  if (!requested) return "";
  const messages: Record<string, [string, string]> = {
    succeeded: [flow?.kind === "relogin" ? "Connection updated" : "Connection saved", "Credentials verified."],
    running: ["Verifying credentials…", "The result will appear here automatically."],
    timed_out: ["Authorization timed out", "Start a new attempt to connect this provider."],
    cancelled: ["Authorization cancelled", "You can start again whenever you’re ready."],
    failed: ["Connection could not be verified", "Check the connection settings and try again."],
    unavailable: ["This authorization link is no longer active", "Check your saved connections below, or start a new connection."],
  };
  const state = flow?.status ?? "unavailable";
  const [title, detail] = messages[state] ?? messages.unavailable;
  const label = flow?.label || flow?.provider;
  const wait = state === "running" ? ` data-pending-flow="${esc(flow.flow_id)}"` : "";
  return `<section class="connection-result ${esc(state)}" role="status"${wait}><div>
    <h2>${esc(title)}</h2><p>${label ? `<strong>${esc(label)}</strong> · ` : ""}${esc(detail)}</p></div>
    ${state === "succeeded" && connectionUrl ? `<a href="${esc(connectionUrl)}">View connection ↓</a>` : ""}
    ${["failed", "timed_out", "cancelled"].includes(state) ? `<a href="${flow?.kind === "relogin" && connectionUrl ? esc(connectionUrl) : "#connection-provider"}">Try again ↓</a>` : ""}
    ${state === "failed" && flow.error ? `<details><summary>Error details</summary><p>${esc(flow.error)}</p></details>` : ""}
    ${state === "running" ? `<a href="/flows/${encodeURIComponent(flow.flow_id)}">View progress</a>` : ""}</section>`;
}

export function connectionsPage(connections: any[], pages: PageQuery, flow?: any, resultRequested = false, focus?: string | null) {
  const index = connections.findIndex(c => c.connection_id === flow?.connection_id);
  const connectionUrl = index === -1 ? "" : pages.href({ page: index < PAGE_SIZE ? null : String(1 + Math.floor(index / PAGE_SIZE)) }, flow.connection_id);
  const body = `<header class="conn-heading"><h1>Connections</h1><p>Manage the credentials your agents use to access models. Built-in system consumers are marked [SYS].</p></header>
  ${connectionFeedback(flow, resultRequested, connectionUrl)}<div class="conn-layout">${createConnectionForm()}
    <section id="saved-connections" class="conn-panel conn-list"><h2>Saved connections <span>${connections.length}</span></h2>
    ${pages.list("page", "Saved connections", connections, rows => rows.length ? rows.map(c => isNativeKind(c.kind) ? nativeConnectionCard(c, focus === c.connection_id) : savedConnection(c, flow?.status === "succeeded" && c.connection_id === flow.connection_id)).join("") : `<p class="conn-empty">No saved connections yet.</p>`, "saved-connections")}</section>
  </div>`;
  return layout("Connections", body, "connections");
}

const toolLabels: Record<string, string> = {
  read: "Read files", write: "Write files", edit: "Edit files", bash: "Run shell commands",
  grep: "Search file contents", find: "Find files", ls: "List directories",
};

function toolChoices(selected: string[]) {
  const names = [...new Set([...TOOLS, ...selected])];
  return `<fieldset class="tool-set" data-tool-set><legend>Allowed tools</legend>
    <div>${names.map((id) => `<label><input type="checkbox" data-tool value="${esc(id)}"${selected.includes(id) ? " checked" : ""}>${esc(toolLabels[id] ?? id)}</label>`).join("")}</div><details class="extra-tools"><summary>Extension tools</summary><label>Additional tool names<input data-extra-tools placeholder="Comma-separated names"></label></details></fieldset>`;
}

function reasoningSelect(value = "", emptyLabel = "Use default") {
  const levels = [...new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max", ...(value ? [value] : [])])];
  return `<label>Reasoning effort<select name="thinking"><option value="">${esc(emptyLabel)}</option>${levels.map((id) =>
    `<option value="${esc(id)}"${id === value ? " selected" : ""}>${esc(id.charAt(0).toUpperCase() + id.slice(1))}</option>`).join("")}</select></label>`;
}

let builtins: { id: string; label: string; models: string[] }[] | undefined;

function modelFields(connections: any[], bound: string | null, settings: any, modelFile?: unknown) {
  builtins ??= builtinProviders().map((p) => ({ id: p.id, label: p.name, models: p.getModels().map((m) => m.id) }));
  const catalogue = new Map(builtins.map((p) => [p.id, p]));
  catalogue.set(BAILIAN, { id: BAILIAN, label: "Alibaba Cloud Bailian", models: [...BAILIAN_MODELS] });
  let local: any = modelFile;
  if (typeof local === "string") { try { local = JSON.parse(local); } catch { local = {}; } }
  for (const [id, entry] of Object.entries<any>(local?.providers ?? {})) {
    const base = catalogue.get(id);
    catalogue.set(id, { id, label: base?.label ?? id, models: [...new Set<string>([...(base?.models ?? []), ...(entry?.models ?? []).map((m: any) => m.id).filter((v: unknown) => typeof v === "string")])] });
  }
  for (const c of connections) {
    const kind: unknown = c.kind;
    if (isNativeKind(kind)) { catalogue.set(kind, { id: kind, label: nativeText[kind].name, models: [...nativeCapabilities(kind, undefined, new Set()).models] }); continue; }
    const base = catalogue.get(c.provider);
    catalogue.set(c.provider, { id: c.provider, label: base?.label ?? c.provider,
      models: [...new Set<string>([...(base?.models ?? []), ...(c.model_candidates ?? []), ...(c.model_id ? [String(c.model_id)] : [])])] });
  }
  const provider = settings.defaultProvider || "";
  if (provider && !catalogue.has(provider)) catalogue.set(provider, { id: provider, label: provider, models: [] });
  const providers = [...catalogue.values()].filter(p => !isNativeKind(p.id)).sort((a, b) => a.label.localeCompare(b.label));
  const candidates = connections.filter(c => !isNativeKind(c.kind) || c.connection_id === bound ||
    (c.enabled && c.terms_confirmed && c.native_cli?.check_state === "ready"));
  const nativeBound = connections.find(c => c.connection_id === bound && isNativeKind(c.kind));
  const missing = bound && !connections.some((c) => c.connection_id === bound);
  return `<div class="model-fields" data-model-fields data-catalog="${attrJson(Object.fromEntries(providers.map((p) => [p.id, p.models])))}">
    <label>Model connection<select name="connection" data-null-empty data-original="${esc(bound ?? "")}">
      <option value="">Configure later</option>${missing ? `<option selected value="${esc(bound)}">Unavailable · ${esc(bound)}</option>` : ""}
      ${candidates.map(c => {
        const candidateKind: unknown = c.kind;
        const kind = isNativeKind(candidateKind) ? candidateKind : null;
        const invalid = kind && !(c.enabled && c.terms_confirmed && c.native_cli?.check_state === "ready");
        const status = invalid ? !c.enabled ? "Disabled" : !c.terms_confirmed ? "Terms confirmation required"
          : nativeStates[(c.native_cli?.check_state ?? "never_checked") as keyof typeof nativeStates] : c.status === "expired" ? "expired" : "";
        return `<option value="${esc(c.connection_id)}" data-provider="${esc(kind ?? c.provider)}" data-model="${esc(c.model_id ?? "")}"
          ${kind ? " data-native" : ""}${bound === c.connection_id ? " selected" : ""}>${esc(c.label)} · ${esc(kind ? nativeText[kind].name : c.provider)}${status ? ` (${esc(status)})` : ""}</option>`;
      }).join("")}
    </select></label>${nativeBound ? `<a href="/connections?connection=${encodeURIComponent(nativeBound.connection_id)}#${encodeURIComponent(nativeBound.connection_id)}">Open connection</a>` : ""}
    <label>Provider<select data-preset-provider><option value="">Choose a provider</option>
      ${providers.map((p) => `<option value="${esc(p.id)}"${provider === p.id ? " selected" : ""}>${esc(p.label)}</option>`).join("")}
      <option value=":custom">Enter provider ID…</option></select></label>
    <label data-manual-provider hidden>Custom provider ID<input name="provider" value="${esc(provider)}" autocomplete="off"></label>
    <label>Model<select data-model-picker></select></label>
    <label data-manual-model hidden>Custom model ID<input data-model-input value="${esc(settings.defaultModel ?? "")}" autocomplete="off" spellcheck="false"></label>
    ${hidden("model", settings.defaultModel)}
  </div>`;
}

function agentCreateForm(connections: any[]) {
  return `<form class="card editor preset-editor" method="post" action="/api/op" data-op="agent_create" data-redirect="/agents/{name}">
    <fieldset><legend>Identity</legend><label>Agent name<input name="name" required pattern="[A-Za-z0-9_-]+" placeholder="gpt-review" title="Letters, numbers, hyphens and underscores"></label>
    <label>What does this agent do?<input name="description" required placeholder="Review implementation changes against the plan"></label></fieldset>
    <fieldset><legend>Model access</legend>${modelFields(connections, null, {})}
    <small>You can save a draft and connect a model later.</small></fieldset>
    <label>Instructions <small>(optional)</small><textarea name="instructions" rows="4" placeholder="Describe how this agent should handle its tasks"></textarea></label>
    <details class="form-advanced"><summary>Reasoning and tools</summary>${reasoningSelect("medium")}${toolChoices(TOOLS)}</details>
    <button type="submit">Create agent</button>
  </form>`;
}

interface AgentListItem {
  name: string;
  description: string;
  revision: string;
  readiness: string;
  connection: string | null;
  model: string;
  provider: string;
}
interface AgentListConnection { connection_id: string; label: string; provider?: string; kind?: string }

export function agentsPage(agents: AgentListItem[], connections: AgentListConnection[], pages: PageQuery, query: URLSearchParams, view = "") {
  if (view === "new") return layout("New agent", `<a class="back" href="/agents">← Agents</a>
    <header class="page-heading"><h1>New agent</h1></header>${agentCreateForm(connections)}`, "agents");

  const q = query.get("q")?.trim() ?? "";
  const status = query.get("status")?.trim() ?? "";
  const connection = query.get("connection")?.trim() ?? "";
  const active = Boolean(q || status || connection);
  const statuses = ["ready", "testing", "test_failed", "degraded", "draft"];
  const byId = new Map(connections.map(c => [c.connection_id, c]));
  const providers = [...new Set([...connections.map(c => c.provider ?? c.kind ?? ""), ...agents.map(a => a.provider)].filter(Boolean))].sort();
  const matches = agents.filter(agent => {
    const bound = agent.connection ? byId.get(agent.connection) : undefined;
    return (!q || [agent.name, agent.description, agent.model, `${agent.provider}/${agent.model}`]
      .some(value => value.toLowerCase().includes(q.toLowerCase())))
      && (!status || agent.readiness === status)
      && (!connection || [agent.connection, bound?.label, bound?.provider ?? bound?.kind, agent.provider]
        .some(value => value?.toLowerCase() === connection.toLowerCase()));
  });
  const option = (value: string, label: string, selected: string) =>
    `<option value="${esc(value)}"${value === selected ? " selected" : ""}>${esc(label)}</option>`;
  const selectedConnection = [...byId.keys(), ...providers].find(value => value.toLowerCase() === connection.toLowerCase()) ?? connection;
  const filter = `<details class="drawer filter-drawer"${active ? " open" : ""}><summary>Filter agents</summary><form class="filters" method="get" action="/agents">
    <label>Keyword<input name="q" value="${esc(q)}" placeholder="Name, description or model"></label>
    <label>Readiness<select name="status">${option("", "All", status)}${status && !statuses.includes(status) ? option(status, status, status) : ""}${statuses.map(value => option(value, value, status)).join("")}</select></label>
    <label>Connection / Provider<select name="connection">${option("", "All", selectedConnection)}
    ${selectedConnection && !byId.has(selectedConnection) && !providers.includes(selectedConnection) ? option(selectedConnection, selectedConnection, selectedConnection) : ""}
    ${connections.length ? `<optgroup label="Connections">${connections.map(c => option(c.connection_id, `${c.label} · ${isNativeKind(c.kind) ? nativeText[c.kind].name : c.provider}`, selectedConnection)).join("")}</optgroup>` : ""}
    ${providers.length ? `<optgroup label="Providers">${providers.map(p => option(p, p, selectedConnection)).join("")}</optgroup>` : ""}</select></label>
    <div class="filter-actions"><button class="secondary" type="submit">Filter</button><a href="/agents">Clear</a></div></form></details>`;
  return layout("Agents", `<header class="page-heading"><div><h1>Agents</h1><p>${active ? `${matches.length} of ` : ""}${agents.length} installed presets</p></div><a class="primary-link" href="?view=new">New agent</a></header>
    ${filter}${pages.list("page", "Agents", matches, rows => active && !rows.length ? empty("No matching agents.") : agentCards(rows, true))}`, "agents");
}

const connectionOptions = (connections: any[], selected: string | null, noneLabel = "None") => `<option value="">${esc(noneLabel)}</option>${connections.map((c) => `<option value="${esc(c.connection_id)}" ${c.connection_id === selected ? "selected" : ""}>${esc(c.label)} · ${esc(c.provider)} · ${esc(c.status)}</option>`).join("")}`;

function redactedFiles(files: Record<string, unknown>, pages: PageQuery) {
  const entries = Object.entries(files ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return pages.list("files_page", "Revision files", entries, rows => rows.length ? rows.map(([name, content]) => `<details class="file"><summary><code>${esc(name)}</code></summary><pre>${esc(typeof content === "string" ? content : JSON.stringify(content, null, 2))}</pre></details>`).join("") : empty("No revision files returned."), "revision-files");
}

function mcpServerForm(agent: any, server?: any) {
  const editing = !!server;
  const http = server?.transport === "http";
  const target = hidden("name", agent.name) + hidden("expected_rev", agent.revision);
  const action = editing ? "edit" : "add";
  return `<form method="post" action="/api/op" data-op="mcp_server_update" data-kind="mcp-server" data-success="reload">
    ${target}${hidden("action", action)}
    ${editing ? hidden("server", server.name) : '<label>Server name<input name="server" placeholder="project-docs" pattern="(?:[A-Za-z0-9_]|-)+" required></label>'}
    ${editing ? hidden("transport", server.transport) : '<label>Transport<select name="transport"><option value="stdio">Local command · stdio</option><option value="http">Remote endpoint · HTTP</option></select></label>'}
    <fieldset class="mcp-fields" data-transport="stdio"${http ? " disabled hidden" : ""}>
      <label>Executable<input name="command" value="${esc(server?.command)}" placeholder="npx" spellcheck="false" required></label>
      <label>Arguments <small>One argument per line. Spaces within a line are preserved.</small><textarea name="args" rows="3" spellcheck="false" placeholder="-y&#10;package-name">${esc((server?.args ?? []).join("\n"))}</textarea></label>
      <details class="form-advanced"><summary>Working directory and environment</summary>
      <label>Working directory<input name="cwd" value="${esc(server?.cwd)}" placeholder="Session directory"></label>
      <label>Environment variables <small>JSON object stored in this agent’s revision. Leave blank to keep existing values.</small><textarea name="env" data-json autocomplete="off" spellcheck="false" placeholder='{"LOG_LEVEL":"info"}'></textarea></label></details>
    </fieldset>
    <fieldset class="mcp-fields" data-transport="http"${http ? "" : " disabled hidden"}>
      <label>Endpoint URL<input name="url" value="${esc(server?.url)}" type="url" placeholder="https://example.com/mcp" required></label>
      <details class="form-advanced"><summary>HTTP headers</summary>
      <label>Headers <small>JSON object stored in this agent’s revision. Leave blank to keep existing values.</small><textarea name="headers" data-json autocomplete="off" spellcheck="false"></textarea></label></details>
    </fieldset>
    <label><input type="checkbox" name="enabled"${server?.enabled === false ? "" : " checked"}>Enable for new sessions</label>
    ${submit(editing ? "Save server" : "Add server")}</form>
    ${editing ? `<form method="post" action="/api/op" data-op="mcp_server_update" data-success="reload" data-confirm="Remove ${esc(server.name)} from this agent?">${target}${hidden("action", "remove")}${hidden("server", server.name)}${submit("Remove server", "secondary")}</form>` : ""}`;
}

function mcpServersPanel(agent: any, pages: PageQuery) {
  const servers: any[] = agent.mcp_servers ?? [];
  return `<section class="card" id="mcp-servers"><div class="section-heading resource-heading"><h2>MCP servers</h2>${cloneLink()}</div>
    <p class="muted">These servers belong to ${esc(agent.name)}. Changes apply to new sessions.</p>
    ${pages.list("mcp_page", "MCP servers", servers, rows => rows.map(server => `<details class="drawer"><summary><strong>${esc(server.name)}</strong> · ${server.transport === "http" ? "HTTP" : "stdio"} · ${server.enabled ? "Enabled" : "Disabled"}</summary>${mcpServerForm(agent, server)}</details>`).join(""), "mcp-servers")}
    <details class="drawer"${servers.length ? "" : " open"}><summary>Add MCP server</summary>${mcpServerForm(agent)}</details></section>`;
}

function cloneLink() {
  return '<a class="quiet-link" href="?view=access&amp;clone=1">Clone from other agents</a>';
}

type ResourceRow = { name: string; description?: string; detail?: string; exists?: boolean };

function resourceRows(rows: ResourceRow[], message: string, kind?: string) {
  return `<ul class="asset-list">${rows.length ? rows.map(row => `<li><div><strong>${esc(row.name)}</strong><small>${esc(row.description ?? row.detail)}</small></div>${!kind ? "" : row.exists ? '<span class="muted">Already exists</span>' : `<button class="secondary" type="button" data-kind="${kind}" data-item="${esc(row.name)}" aria-label="Clone ${esc(row.name)}">Clone</button>`}</li>`).join("") : `<li class="muted">${esc(message)}</li>`}</ul>`;
}

export function agentResourceRegions(resources: any, pages: PageQuery, source: string): Record<string, string> {
  if (!source) return { "skills-list": pages.list<ResourceRow>("skills_page", "Skills", resources.skills, rows => resourceRows(rows, "No skills installed."), "skills") };
  return {
    "source-mcp-list": pages.list<ResourceRow>("source_mcp_page", "Source MCP servers", resources.servers, rows => resourceRows(rows, "No MCP servers configured.", "mcp"), "source-mcp"),
    "source-skills-list": pages.list<ResourceRow>("source_skills_page", "Source skills", resources.source_skills, rows => resourceRows(rows, "No skills installed.", "skill"), "source-skills"),
  };
}

function skillsPanel(agent: any, pages: PageQuery) {
  const { directory } = agent.resources;
  return `<section class="card" id="skills" data-resources="${esc(agent.name)}">
    <div class="section-heading resource-heading"><h2>Skills</h2>${cloneLink()}</div>
    <div class="skills-location"><label>Manage files in this directory<input readonly value="${esc(directory)}" data-skill-directory></label>
    <button type="button" class="secondary" data-copy-location>Copy path</button></div>
    <div class="resource-tools"><span class="muted">Refreshes every 10 seconds</span><button type="button" class="secondary" data-refresh>Refresh</button></div>
    <div id="skills-list">${agentResourceRegions(agent.resources, pages, "")["skills-list"]}</div>
    <p role="status" data-resource-status></p></section>`;
}

type AgentChoice = { name: string; detail?: string };

function agentSelect(choices: AgentChoice[], mode: "filter" | "start" | "source", selected = "") {
  const prompt = mode === "filter" ? option("", "All agents") : mode === "source" ? option("", "Select an agent…") : "";
  const attrs = mode === "source" ? 'name="source" data-source' : mode === "start" ? 'name="agent" required' : 'name="agent"';
  const options = choices.slice().sort((a, b) => a.name.localeCompare(b.name)).map(({ name, detail }) =>
    `<option value="${esc(name)}"${name === selected ? " selected" : ""}>${esc(name)}${detail ? " · " + esc(detail) : ""}</option>`);
  return `<label>${mode === "source" ? "Source agent" : "Agent"}<select ${attrs}>${prompt}${options.join("")}</select></label>`;
}

function clonePanel(agent: any, pages: PageQuery) {
  const { resources, clone_source: source } = agent;
  const sources: string[] = resources.sources;
  const regions: Record<string, string> = source ? agentResourceRegions(resources, pages, source) : {};
  return `<section class="card" data-resources="${esc(agent.name)}" data-clone-source="${esc(source)}" data-revision="${esc(resources.revision)}" data-source-revision="${esc(resources.source_revision)}">
    <a class="back" href="?view=access">← MCP &amp; Skills</a><h2>Clone from other agents</h2>
    ${sources.length ? `<form method="get" class="inline-form">${hidden("view", "access")}${hidden("clone", "1")}${agentSelect(sources.map(name => ({ name })), "source", source)}${submit("Load resources", "secondary")}</form>` : empty("Create another agent to clone from it.")}
    <p role="status" data-resource-status></p>
    ${source ? `<section id="source-mcp"><h3>MCP servers</h3><small>Clones include configured headers and environment values. Saved OAuth credentials stay with the source agent.</small><div id="source-mcp-list">${regions["source-mcp-list"]}</div></section>
    <section id="source-skills"><h3>Skills</h3><div id="source-skills-list">${regions["source-skills-list"]}</div></section>` : ""}</section>`;
}

function compactionFields(value: any) {
  const enabled = value?.enabled;
  return `<fieldset><legend>Context compaction</legend>
    <label>Automatic compaction<select name="compaction_enabled">
      <option value="">Pi default (on)</option>
      <option value="true"${enabled === true ? " selected" : ""}>On</option>
      <option value="false"${enabled === false ? " selected" : ""}>Off</option>
    </select></label>
    <div class="grid-form">
      <label>Context reserve (tokens)<input type="number" name="compaction_reserve" min="0" max="${Number.MAX_SAFE_INTEGER}" step="1" placeholder="16384" value="${esc(value?.reserveTokens)}"></label>
      <label>Recent history to keep (tokens)<input type="number" name="compaction_keep_recent" min="0" max="${Number.MAX_SAFE_INTEGER}" step="1" placeholder="20000" value="${esc(value?.keepRecentTokens)}"></label>
    </div>
    <p class="muted">Leave a token field blank to use Pi’s default. Pi starts automatic compaction when estimated context use exceeds the model’s context window minus the reserve. A configured per-model override takes precedence over these token fields.</p>
    <p class="muted">Saving applies to new sessions. Existing sessions keep their preset snapshot.</p>
  </fieldset>`;
}

function agentSessionsPanel(agent: any, sessions: any[], pages: PageQuery) {
  const current = agent.revision ?? "";
  const revisions = [current, ...(agent.revisions ?? []).slice().reverse().filter((revision: string) => revision !== current)];
  const summary = agent.sessions;
  const controls = sessions.length ? `<form id="agent-source-apply" method="post" action="/api/op" data-op="agent_update" data-kind="agent-source-apply" data-success="none" class="inline-form source-apply-controls">
    ${hidden("name", agent.name)}
    <label>Source revision<select name="source_revision">${revisions.map((revision: string, index: number) => `<option value="${esc(revision)}"${index === 0 ? " selected" : ""}>${esc(revision)}${index === 0 ? " (CURRENT)" : ""}</option>`).join("")}</select></label>
    <label>Sessions<select name="apply_scope"><option value="all">All unclosed sessions</option><option value="selected">Selected on this page</option></select></label>
    <button type="submit">Apply source to sessions</button></form>` : "";
  return `<section class="card" id="agent-sessions"><div class="section-heading"><h2>Sessions</h2><a href="/sessions?agent=${encodeURIComponent(agent.name)}">All sessions →</a></div>
    <p class="muted">${esc(summary?.total ?? sessions.length)} unclosed · ${esc(summary?.source_differs ?? 0)} differ from CURRENT · ${esc(summary?.switch_pending ?? 0)} switch pending</p>
    ${controls}${pages.list("source_sessions_page", "Agent source sessions", sessions, rows => rows.length ? `<div class="table-wrap"><table class="resource-list source-session-list"><thead><tr><th scope="col"><label><input type="checkbox" data-source-select-all form="agent-source-apply"> Select</label></th><th scope="col">Session / Station</th><th scope="col">Status</th><th scope="col">Source</th><th scope="col">Source state</th></tr></thead><tbody>${rows.map(session => {
      const source = session.source;
      const switching = source?.switch;
      return `<tr data-source-session="${esc(session.session_id)}"><td><input type="checkbox" name="apply_to_sessions" value="${esc(session.session_id)}" form="agent-source-apply" aria-label="Select ${esc(session.session_id)}"></td>
        <td><a href="/sessions/${encodeURIComponent(session.session_id)}"><code>${esc(session.session_id)}</code></a>${session.station ? `<small><a href="/stations/${encodeURIComponent(session.station.station_id)}">${esc(session.station.name)}</a> · ${esc(session.station.station_id)}</small>` : "<small>No Station</small>"}</td>
        <td>${badge(session.status)}</td><td>${source ? `<code>${esc(`${source.provider} · ${source.model}`)}</code><small>${esc(source.connection ?? "No bound connection")}</small><small>${esc(source.preset_revision)} · CURRENT ${esc(source.current_revision ?? "—")}</small>` : "Source unavailable"}</td>
        <td>${source ? `<div class="status-group">${source.source_differs ? badge("Differs from CURRENT") : badge("Matches CURRENT")}${source.confirmed === false ? badge("Unconfirmed") : badge("Confirmed")}${switching ? badge(`Switch ${switching.state}`) : ""}</div>` : "Source state unavailable"}${switching?.reason || switching?.error_code ? `<small>${esc([switching.reason, switching.error_code].filter(Boolean).join(" · "))}</small>` : ""}<small class="source-apply-result" data-source-result="${esc(session.session_id)}" aria-live="polite"></small></td></tr>`;
    }).join("")}</tbody></table></div>` : empty("No unclosed sessions for this preset."), "agent-sessions")}</section>`;
}

export function agentDetailPage(agent: any, connections: any[], pages: PageQuery, view = "", openDuplicate = false, sessions: any[] = []) {
  const settings = typeof agent.files?.["settings.json"] === "string" ? (() => { try { return JSON.parse(agent.files["settings.json"]); } catch { return {}; } })() : (agent.files?.["settings.json"] ?? {});
  const switchPolicy: unknown = agent.session_switch;
  const instructions = agent.files?.["APPEND_SYSTEM.md"] ?? "";
  const rev = agent.revision ?? "";
  const readiness = agent.readiness ?? {};
  const revisions: string[] = agent.revisions ?? [];
  const sections: [string, string][] = [
    ["overview", "Overview"], ["settings", "Settings"], ["instructions", "Instructions"],
    ["access", "MCP & Skills"], ["revisions", "Revisions"], ["advanced", "Advanced"],
  ];
  const selected = sections.some(([key]) => key === view) ? view : "overview";
  let content: string;
  switch (selected) {
    case "settings":
      content = `<form class="card editor preset-editor" method="post" action="/api/op" data-op="agent_update" data-kind="agent-settings" data-settings="${attrJson(settings)}" data-success="reload">
        ${hidden("name", agent.name)}${hidden("expected_rev", rev)}
        <div class="grid-form">
          <label>What does this agent do?<input name="description" required value="${esc(agent.description)}"></label>
          ${agent.name === "JaXon" ? "" : sessionSwitchSelect(settings[sessionSwitchKey])}
        </div>
        <fieldset><legend>Model access</legend>${modelFields(connections, agent.connection, settings, agent.files?.["models.json"])}</fieldset>
        ${reasoningSelect(settings.defaultThinkingLevel)}${toolChoices(settings.defaultTools ?? TOOLS)}
        ${compactionFields(settings.compaction)}
        <button type="submit">Save settings</button></form>`;
      break;
    case "instructions":
      content = `<section class="card"><h2>Instructions</h2>${agent.name === "JaXon" ? `<details class="form-advanced"><summary>System administration scope</summary><p>${esc(adminScope).replaceAll("\n\n", "</p><p>")}</p></details>` : ""}<form method="post" action="/api/op" data-op="agent_update" data-kind="agent-instructions" data-success="reload">${hidden("name", agent.name)}${hidden("expected_rev", rev)}<label>How should this agent work?<textarea name="instructions" rows="14">${esc(instructions)}</textarea></label>${submit("Publish instructions")}</form></section>`;
      break;
    case "revisions":
      content = `<section class="card" id="agent-revisions"><h2>Revision history &amp; rollback</h2>${pages.list("revisions_page", "Revision history", revisions.slice().reverse(), rows => rows.length ? `<div class="table-wrap"><table class="resource-list"><thead><tr><th scope="col">Revision</th><th scope="col">Status</th><th scope="col" class="row-action-cell">Actions</th></tr></thead><tbody>${rows.map((r) => `<tr><td><code>${esc(r)}</code></td><td>${r === rev ? badge("Current") : "—"}</td><td class="row-action-cell"><div class="row-actions">${r === rev ? "—" : `<form method="post" action="/api/op" data-op="agent_update" data-success="reload" data-confirm="Publish a new revision copied from ${esc(r)}?">${hidden("name", agent.name)}${hidden("from_revision", r)}${hidden("expected_rev", rev)}${submit("Roll back", "secondary")}</form>`}</div></td></tr>`).join("")}</tbody></table></div>` : empty("No revision history returned."), "agent-revisions")}</section>
<details class="drawer" id="revision-files"${pages.request("files_page").number > 1 ? " open" : ""}><summary>Revision files · ${esc(rev)}</summary>${redactedFiles(agent.files ?? {}, pages)}</details>`;
      break;
    case "access":
      if (agent.clone_view) { content = clonePanel(agent, pages); break; }
      content = `${mcpServersPanel(agent, pages)}${skillsPanel(agent, pages)}<details class="drawer"><summary>MCP credentials</summary><section class="card"><h2>Service credentials</h2><p>${agent.mcp_credentials_configured?.length
        ? `Configured services: ${esc(agent.mcp_credentials_configured.join(", "))}` : "No MCP credentials configured."}</p>
        <details class="form-advanced"><summary>Replace credential file</summary>
        <form method="post" action="/api/op" data-op="mcp_auth_set" data-kind="mcp-auth" data-success="reload" data-confirm="Replace the complete credential file for this agent?">
        ${hidden("name", agent.name)}<label>Credentials for all services (JSON)<textarea name="json" class="secret-input" required autocomplete="off" spellcheck="false"></textarea></label>
        ${submit("Replace credentials", "secondary")}</form></details></section></details>`;
      break;
    case "advanced":
      content = `<section class="card"><details><summary><h2>Advanced revision patch</h2></summary><p>JSON object mapping relative file paths to text content, or <code>null</code> to delete. Credential files are rejected.</p><form method="post" action="/api/op" data-op="agent_update" data-success="reload">${hidden("name", agent.name)}${hidden("expected_rev", rev)}<label>Patch JSON<textarea name="patch" data-json-required rows="12">{}</textarea></label>${submit("Publish advanced patch")}</form></details></section>
${duplicateDialog({ kind: "agent", operation: "agent_duplicate", source: agent.name, redirect: "/agents/{name}", open: openDuplicate,
  primaryFields: '<label>New name<input name="name" required pattern="[A-Za-z0-9_-]+"></label>',
  moreOptions: `<label>Description<input name="description" value="${esc(agent.description)}"></label><label>Source revision<select name="from_revision"><option value="">CURRENT (${esc(rev)})</option>${revisions.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label><label>Connection override<select name="connection" data-omit-empty>${connectionOptions(connections, agent.connection, "Inherit source")}</select></label><label>Model override<input name="model" placeholder="inherit"></label>${reasoningSelect("", "Inherit from source revision")}${agent.name === "JaXon" ? "" : sessionSwitchSelect(settings[sessionSwitchKey])}<label class="toggle-tools"><input type="checkbox" data-override-tools> Customize allowed tools</label><div data-duplicate-tools hidden>${toolChoices(settings.defaultTools ?? TOOLS)}</div><label>Instructions override<textarea name="instructions" rows="5"${agent.name === "JaXon" ? " required" : ""}></textarea></label><p class="muted">MCP credentials are not copied; shared model auth follows the selected connection.</p>` })}
<details class="drawer destructive"><summary>Delete preset</summary><section class="card danger-zone"><form method="post" action="/api/op" data-op="agent_delete" data-redirect="/agents" data-confirm="Permanently delete ${esc(agent.name)}? Existing sessions keep their frozen snapshots.">${hidden("name", agent.name)}${hidden("expected_rev", rev)}${submit("Delete agent", "danger")}</form></section></details>`;
      break;
    default:
      content = `<section class="card"><h2>Agent details</h2><dl class="details"><dt>Provider</dt><dd>${esc(settings.defaultProvider ?? "—")}</dd><dt>Model</dt><dd>${esc(settings.defaultModel ?? "—")}</dd><dt>Preset ID</dt><dd><code>${esc(agent.preset_id)}</code></dd><dt>Revision</dt><dd><code>${esc(rev)}</code></dd>${agent.duplicated_from ? `<dt>Duplicated from</dt><dd><a href="/agents/${encodeURIComponent(agent.duplicated_from.name)}">${esc(agent.duplicated_from.name)}</a> · <code>${esc(agent.duplicated_from.revision)}</code></dd>` : ""}${isSessionSwitch(switchPolicy) ? `<dt>Context redundancy tolerance</dt><dd>${sessionSwitchLabel(switchPolicy)}<small class="muted"> · ${sessionSwitchAdvice[switchPolicy]}</small></dd>` : ""}<dt>Connection</dt><dd>${esc(connections.find((c) => c.connection_id === agent.connection)?.label ?? agent.connection ?? "None")} · <a href="?view=settings">Configure</a></dd><dt>Readiness</dt><dd>${badge(readinessOf(agent))} ${esc(readiness?.reason ?? agent.last_test?.error ?? "")}</dd><dt>Last test</dt><dd>${esc(formatTime(readiness?.tested_at ?? agent.last_test?.tested_at))}</dd></dl><form method="post" action="/api/op" data-op="agent_test" data-success="reload" class="inline-form">${hidden("name", agent.name)}<details class="compact"><summary>Test timeout</summary><label>Wait (ms)<input type="number" name="wait_ms" data-number value="30000" min="0"></label></details>${submit("Run readiness test")}</form></section>${agentSessionsPanel(agent, sessions, pages)}`;
  }
  const startUrl = `/sessions?view=new&amp;agent=${encodeURIComponent(agent.name)}`;
  const body = `<a class="back" href="/agents">← Agents</a>
<header class="page-heading"><div><div class="title-row"><h1>${esc(agent.name)}</h1>${badge(readinessOf(agent))}</div>
<p>${esc(agent.description)}</p></div>${agent.name === "JaXon" ? '<button type="button" data-ask-jaxon>Ask JaXon</button>' : `<a class="primary-link" href="${startUrl}">Start session</a>`}</header>
${viewNav("Agent sections", sections, selected)}<div class="resource-content">${agent.name === "JaXon" && (selected === "" || selected === "overview" || selected === "settings") ? clerkSettingsCard(connections) : ""}${content}</div>`;
  return layout(`Agent ${agent.name}`, body, "agent");
}

function startSessionForm(agents: any[], selectedAgent?: string, station?: string) {
  const presets = agents.filter((a) => a.name !== "JaXon");
  if (!presets.length) return `<section class="card"><h2>Create an agent first</h2><a class="primary-link" href="/agents?view=new">New agent</a></section>`;
  return `<section class="card editor"><h2>Session details</h2><form method="post" action="/api/op" data-op="session_start" data-redirect="/sessions/{session_id}" class="grid-form">${agentSelect(presets.map(a => ({ name: a.name, detail: readinessOf(a) })), "start", selectedAgent ?? presets[0].name)}<label>Station (name or ID, recommended)<input name="station" value="${esc(station)}"></label><label>Absolute workspace<input name="workspace" required placeholder="/path/to/app"></label><label>Initial prompt<textarea name="prompt" required rows="6"></textarea></label><details class="form-advanced"><summary>Task ID and attachments</summary><label>Task ID<input name="task_id"></label><label>Attachments (optional JSON array)<textarea name="attachments" data-json placeholder='[{"type":"text_file","path":"notes.txt"}]'></textarea></label></details>${submit("Start session")}</form></section>`;
}

export function sessionsPage(sessions: any[], agents: any[], pages: PageQuery, filters: any = {}, view = "", historyAgents: string[] = []) {
  if (view === "new") {
    const title = "New session";
    const form = startSessionForm(agents, filters.agent, filters.station);
    return layout(title, `<a class="back" href="/sessions">← Sessions</a><header class="page-heading"><h1>${title}</h1></header>${form}`, "sessions");
  }
  const installed = new Set<string>(agents.map(a => a.name));
  const names = new Set([...installed, ...historyAgents]);
  if (filters.agent) names.add(filters.agent);
  const choices = [...names].map(name => ({ name, detail: installed.has(name) ? undefined : "Not installed" }));
  const body = `<header class="page-heading"><h1>Sessions</h1><div class="actions"><a class="primary-link" href="?view=new">New session</a></div></header>
  <details class="drawer filter-drawer"${Object.keys(filters).length ? " open" : ""}><summary>Filter sessions</summary><form class="filters filters-four" method="get">${agentSelect(choices, "filter", filters.agent)}<label>Status<select name="status"><option value="">All</option>${["running", "idle", "closed"].map((s) => `<option ${filters.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></label><label>Task ID<input name="task_id" value="${esc(filters.task_id)}"></label><label>Station<input name="station" value="${esc(filters.station)}"></label><div class="filter-actions">${submit("Filter", "secondary")}<a href="/sessions">Clear</a></div></form></details>
  <div id="session-list">${pages.list("page", "Sessions", sessions, sessionRows, "session-list")}</div>`;
  return layout("Sessions", body, "sessions");
}

function artifactUrl(sessionId: string, artifactPath: string) {
  return `/artifacts?session=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(artifactPath)}`;
}

function compactText(value: unknown, limit = 150) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > limit ? text.slice(0, limit - 1) + "…" : text;
}

function toolArgumentsSummary(args: any) {
  if (!args || typeof args !== "object") return compactText(args);
  if (args.path) return compactText(args.path);
  if (args.command) return compactText(args.command);
  if (args.pattern) return compactText(args.pattern + (args.path ? " · " + args.path : ""));
  if (args.code) return compactText(args.code);
  return compactText(JSON.stringify(args));
}

type SessionLanguage = "en" | "zh-CN";
// Console chrome is fixed English (no i18n): it never follows LC_ALL/LANG, topic_language or the browser.
const thinkingLabels = { title: "Thinking", expand: "Expand all", collapse: "Collapse all" };
function thinkingChars(chars: number) { return `${chars.toLocaleString("en-US")} ${chars === 1 ? "char" : "chars"}`; }
function thinkingHtml(part: any, index: number, language: SessionLanguage) {
  const heading = `<span class="tool-heading"><strong>${thinkingLabels.title}</strong></span>`;
  const identity = part.watermark ? ` data-thinking-key="${attrJson([part.watermark.turn_id, part.watermark.thinking_block_id])}" data-watermark="${attrJson(part.watermark)}" data-finalized="true"` : "";
  const text = typeof part.text === "string" ? part.text : "";
  const chars = Number(part.chars ?? part.original_chars ?? [...text].length);
  const count = thinkingChars(Number.isFinite(chars) ? chars : 0);
  if (part.redacted === true || part.omitted === true) {
    const status = part.redacted === true ? "· redacted by provider" : `· omitted (${count})`;
    return `<div class="tool-result session-thinking-placeholder"${identity} lang="${language}">${heading} <span class="tool-summary">${esc(status)}</span></div>`;
  }
  return `<details class="tool-result session-thinking" data-thinking-index="${index}"${identity} lang="${language}"><summary>${heading} <span class="tool-summary">${esc(`· ${count}`)}${part.truncated ? " · truncated" : ""}</span></summary><div class="tool-detail"><pre class="tool-output" data-thinking-raw>${esc(text)}</pre></div></details>`;
}

function historyPartHtml(sessionId: string, part: any, toolOutput: boolean, index: number, language: SessionLanguage) {
  if (part?.type === "thinking") return thinkingHtml(part, index, language);
  if (part?.type === "text") return `<pre class="${toolOutput ? "tool-output" : "message-text"}">${esc(part.text)}</pre>`;
  if (part?.type === "image_ref" && part.artifact_path) return `<figure><a href="${esc(artifactUrl(sessionId, part.artifact_path))}" target="_blank" rel="noopener"><img loading="lazy" src="${esc(artifactUrl(sessionId, part.artifact_path))}" alt="Session artifact"></a><figcaption><code>${esc(part.artifact_path)}</code> · ${esc(part.byte_size ?? "?")} bytes</figcaption></figure>`;
  if (part?.type === "toolCall") {
    const name = part.name || "tool";
    return `<details class="tool-call"><summary><span class="tool-heading"><code>${esc(name)}</code><span class="tool-status">Tool call</span></span><span class="tool-summary">${esc(toolArgumentsSummary(part.arguments))}</span></summary><pre class="tool-output">${esc(JSON.stringify(part.arguments ?? {}, null, 2))}</pre></details>`;
  }
  return `<details><summary>${esc(part?.type ?? "content")}</summary><pre>${esc(JSON.stringify(part, null, 2))}</pre></details>`;
}

function historyContentHtml(sessionId: string, content: any, language: SessionLanguage, toolOutput = false) {
  if (typeof content === "string") return `<pre class="${toolOutput ? "tool-output" : "message-text"}">${esc(content)}</pre>`;
  if (Array.isArray(content)) return content.map((part, index) => historyPartHtml(sessionId, part, toolOutput, index, language)).join("");
  if (content !== undefined) return `<pre class="${toolOutput ? "tool-output" : ""}">${esc(JSON.stringify(content, null, 2))}</pre>`;
  return "";
}

function toolResultText(content: any) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content === undefined ? "" : JSON.stringify(content);
  return content.filter(part => part?.type === "text").map(part => part.text).join("\n");
}

function toolResultHtml(sessionId: string, entry: any, language: SessionLanguage) {
  const failed = Boolean(entry.is_error);
  const output = toolResultText(entry.content);
  const summary = compactText(output) || (failed ? "Tool reported an error" : "Result available");
  return `<details class="tool-result${failed ? " failed" : ""}"><summary><span class="tool-heading"><code>${esc(entry.tool_name || "tool")}</code><span class="tool-status ${failed ? "failed" : "completed"}">${failed ? "Failed" : "Completed"}</span></span><span class="tool-summary">${esc(summary)}</span></summary><div class="tool-detail">${historyContentHtml(sessionId, entry.content, language, true) || '<pre class="tool-output">(empty result)</pre>'}</div></details>`;
}

export function sessionHistoryContent(sessionId: string, history: any[], language: SessionLanguage) {
  return history.map((entry) => {
    const role = entry.role ?? entry.type ?? "event";
    let body = role === "toolResult" ? toolResultHtml(sessionId, entry, language) : historyContentHtml(sessionId, entry.content, language);
    if (!body && entry.summary) body = `<pre class="message-text">${esc(entry.summary)}</pre>`;
    const speaker = role === "user" ? entry.origin === "cue" ? "Cue" : "You" : role === "assistant" ? "Agent" : role === "toolResult" ? "Tool result" : role;
    return `<article class="message" data-entry-id="${esc(entry.id)}" data-role="${esc(role)}"><header><strong>${esc(speaker)}</strong><small>${esc(entry.id ?? "")} · ${esc(formatTime(entry.timestamp))}</small></header>${body}</article>`;
  }).join("");
}

export function pendingPromptHtml(pending: any, sessionId: string) {
  if (!pending) return empty("No blocking prompt.");
  const base = `${hidden("session_id", sessionId)}${hidden("request_id", pending.request_id)}`;
  if (pending.kind === "confirm") return `<h3>${esc(pending.title ?? "Confirmation required")}</h3><div class="actions"><form method="post" action="/api/op" data-op="session_reply" data-kind="reply-confirm" data-answer="true">${base}${submit("Confirm")}</form><form method="post" action="/api/op" data-op="session_reply" data-kind="reply-confirm" data-answer="false">${base}${submit("Reject", "secondary")}</form></div>`;
  if (pending.kind === "select") return `<form method="post" action="/api/op" data-op="session_reply" data-kind="reply-select"><h3>${esc(pending.title ?? "Selection required")}</h3>${base}<label>Zero-based option index<input type="number" name="select_index" min="0" step="1" required></label>${submit("Select")}</form>`;
  return `<form method="post" action="/api/op" data-op="session_reply" data-kind="reply-text"><h3>${esc(pending.title ?? "Input required")}</h3>${base}<label>Response<textarea name="text" required></textarea></label>${submit("Send response")}</form>`;
}

function usageBlock(usage: any) {
  return `<div class="usage-grid">${["current_turn", "session_total", "task_total", ...(usage?.by_origin?.cue ? ["by_origin"] : [])].map((key) => `<div><h3>${esc(key.replaceAll("_", " "))}</h3><pre>${esc(JSON.stringify(usage?.[key] ?? {}, null, 2))}</pre></div>`).join("")}</div>`;
}

export function sessionDetailPage(sessionId: string, read: any, screen: any, isJaXon: boolean, language: SessionLanguage, cueTurn?: string,
  duplicate?: { open: boolean; history: { entries: number; tokens_est?: number } }, pages = new PageQuery()) {
  const labels = thinkingLabels;
  const scale = duplicate?.history.tokens_est !== undefined
    ? `Estimated copied history: ${duplicate.history.tokens_est.toLocaleString("en-US")} tokens. The first turn resends the full copied history.`
    : "The first turn resends the full copied history.";
  const duplicateForm = duplicateDialog({ kind: "session", operation: "session_duplicate", source: sessionId,
    redirect: "/sessions/{session_id}", open: duplicate?.open,
    primaryFields: `<p class="muted">${esc(scale)} Copied entries: ${esc(duplicate?.history.entries ?? 0)}.</p><label>First prompt (optional)<textarea name="prompt" rows="4"></textarea></label>`,
    moreOptions: '<label>Fork leaf<input name="at_leaf" placeholder="Latest settled leaf"></label><label>Absolute workspace<input name="workspace" placeholder="Inherit source"></label><label>Task ID<input name="task_id" placeholder="Inherit source"></label><label>Preset revision<select name="preset_revision"><option value="same">Same source snapshot</option><option value="latest">Latest CURRENT</option></select></label>' });
  const body = `<a class="back" href="/sessions">← Sessions</a>
${cueTurn ? `<p class="banner">Cue turn <code>${esc(cueTurn)}</code> · <a href="/sessions/${encodeURIComponent(sessionId)}">Return to live session</a></p>` : ""}
<header class="page-heading"><div><h1>Session</h1><p><code>${esc(sessionId)}</code></p>${duplicatedFromTag(read.duplicated_from, `/sessions/${encodeURIComponent(read.duplicated_from?.session_id ?? "")}`)}</div><span id="session-status">${badge(read.status)}</span><small id="session-retry">${read.turn_progress?.retry ? esc(`Retrying (${read.turn_progress.retry.attempt}/${read.turn_progress.retry.max_attempts})…`) : ""}</small></header>
<div id="session-turn-projection" class="jaxon-chat-notice" data-projection-state="${attrJson({
  status: read.status, turn_id: read.turn_id, last_turn_outcome: read.last_turn_outcome,
  stop_reason: read.stop_reason, turn_events: read.turn_events, turn_progress: read.turn_progress,
})}" role="status" aria-live="polite" hidden></div>
<div id="session-failure" class="jaxon-chat-error jaxon-turn-failure" data-failure-state="${attrJson({
  status: read.status, turn_id: read.turn_id, last_turn_outcome: read.last_turn_outcome,
  error_code: read.error_code, turn_failure: read.turn_failure,
})}" hidden></div>
<div id="session-request-error" class="jaxon-chat-error" hidden></div>
<section id="session-aborts" class="card" data-aborts="${attrJson(read.aborts ?? [])}"${read.aborts?.length ? "" : " hidden"}><div class="section-heading"><h2>Unresolved aborts</h2></div>${pages.list("session_aborts_page", "Unresolved aborts", abortWork([{ session_id: sessionId, aborts: read.aborts ?? [] }]), abortWorkTable, "session-aborts")}</section>
<section id="conversation" data-cursor="${esc(read.cursor)}" data-before="${esc(read.history_before)}"${cueTurn ? ` data-cue-turn="${esc(cueTurn)}"` : ""}>
  <div class="section-heading"><h2 id="conversation-heading">Conversation</h2><div class="actions"><button type="button" class="secondary" id="session-thinking-toggle" aria-controls="session-history" lang="en" data-expand="${labels.expand}" data-collapse="${labels.collapse}" hidden>${labels.expand}</button><button type="button" class="secondary" id="session-latest" hidden>Jump to latest</button></div></div>
  <div id="session-scroll" role="region" aria-labelledby="conversation-heading" tabindex="0">
    <button type="button" class="secondary" id="session-older"${read.history_before ? "" : " hidden"}>Load earlier messages</button>
    <p class="empty" id="session-history-empty"${read.history.length ? " hidden" : ""}>No messages yet.</p>
    <div id="session-history">${sessionHistoryContent(sessionId, read.history, language)}</div>
    <div id="session-live-thinking"></div>
  </div>
</section>
${isJaXon ? `<button type="button" data-ask-jaxon="${esc(sessionId)}">Open in Ask JaXon</button>` : `<section class="card" id="pending-prompt"${read.pending_request ? "" : " hidden"}><h2>Pending prompt</h2><div id="pending-body" data-signature="${esc(JSON.stringify(read.pending_request || null))}">${pendingPromptHtml(read.pending_request, sessionId)}</div></section>
<div class="session-bar"><a href="#compose">Write a follow-up ↓</a></div>`}
${isJaXon ? "" : duplicateForm}
${isJaXon || cueTurn ? "" : `<section id="compose" class="card editor"><h2>Send a follow-up</h2>
<div data-session-queue data-items="${attrJson(read.queue ?? [])}" hidden></div>
<form method="post" action="/api/op" data-op="session_send" data-session-chat data-success="none" data-reset="prompt attachments">${hidden("session_id", sessionId)}${hidden("delivery", "steer")}
<div class="jaxon-chat-composer"><textarea name="prompt" aria-label="Prompt" placeholder="Send a message (will steer if running)..." required rows="1"></textarea>
<button type="button" class="secondary jaxon-chat-stop" data-session-stop data-queued="${read.queued_turns ?? read.queue?.length ?? 0}"${["starting", "running", "stopping", "waiting_input"].includes(read.status) ? "" : " disabled"}>Interrupt</button>${submit("Send")}</div>
<small class="key-hint">Enter to send · Shift/Ctrl + Enter for a new line</small><details class="form-advanced"><summary>Attachments and recovery</summary><label>Attachments (optional JSON array)<textarea name="attachments" data-json></textarea></label><label><input type="checkbox" name="resolve_unknown" data-checkbox> Resolve the unknown turn by retrying it</label>${hidden("unknown_turn_id", read.unknown_turn?.turn_id ?? "")}</details>
</form></section>`}
<details class="drawer"><summary>Session diagnostics</summary><section class="card"><dl class="details">${read.source ? `<dt>Source</dt><dd id="session-source"><code>${esc(`${read.source.provider}/${read.source.model}`)}</code><small>${esc(read.source.connection ?? "No bound connection")} · ${esc(read.source.preset_revision)} · CURRENT ${esc(read.source.current_revision ?? "—")}</small>${read.source.source_differs ? ` ${badge("Source differs")}` : ""}${read.source.confirmed === false ? ` ${badge("Unconfirmed")}` : ""}${read.source.switch ? `<small>Switch: ${esc(read.source.switch.state)}${read.source.switch.reason ? ` · ${esc(read.source.switch.reason)}` : ""}</small>` : ""}</dd>` : ""}<dt>Turn</dt><dd id="session-turn"><code>${esc(read.turn_id ?? "—")}</code></dd><dt>Outcome</dt><dd id="session-outcome">${esc(read.last_turn_outcome ?? "—")}</dd><dt>Leaf</dt><dd id="session-leaf"><code>${esc(read.leaf_id ?? "—")}</code></dd><dt>Error</dt><dd id="session-error">${esc(read.error_code ?? read.turn_failure?.reason ?? "—")}</dd></dl></section>
<section class="card"><h2>Live terminal</h2><p id="terminal-alive">${screen?.alive ? "Process alive" : "No live process"}</p><pre id="terminal-screen" class="terminal">${esc(read.turn_failure ? "Terminal output is hidden for the failed turn." : screen?.screen ?? read.screen ?? "")}</pre></section>
</details>
<details class="drawer"><summary>Usage ledgers</summary><div id="session-usage">${usageBlock(read.usage)}</div></details>
<details class="drawer destructive"><summary>Close session</summary><form method="post" action="/api/op" data-op="session_close" data-success="reload" data-confirm="Close this session and terminate its Pi process?">${hidden("session_id", sessionId)}${submit("Close session", "danger")}</form></details>`;
  return layout(`Session ${sessionId}`, `<div id="session-root" data-session-id="${esc(sessionId)}">${body}</div>`, "session");
}

function findEventFields(value: any, fields: Record<string, any> = {}) {
  if (!value || typeof value !== "object") return fields;
  for (const [key, child] of Object.entries(value)) {
    if (["auth_url", "url", "verificationUri", "device_code", "userCode", "message", "text", "info", "progress", "instructions"].includes(key) && ["string", "number"].includes(typeof child)) fields[key] = child;
    else if (child && typeof child === "object") findEventFields(child, fields);
  }
  return fields;
}

function flowEventsHtml(events: any[], pages: PageQuery) {
  const verified = events.some(e => e.type === "checking_credentials");
  const rows = verified ? ["<li>Sign-in received. Verifying the connection…</li>"] : events.map((event) => {
    const fields = findEventFields(event);
    const candidate = fields.auth_url ?? fields.verificationUri ?? fields.url;
    const url = typeof candidate === "string" && /^https?:\/\//i.test(candidate) ? candidate : "";
    const code = fields.device_code ?? fields.userCode;
    const message = fields.message ?? fields.text ?? fields.info ?? fields.instructions;
    if (!url && !code && !message && fields.progress === undefined) return "";
    return `<li>${url ? `<a class="primary-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Continue with provider ↗</a>` : ""}
      ${code ? `<p>Device code <code class="device-code">${esc(code)}</code></p>` : ""}
      ${message ? `<p>${esc(message)}</p>` : ""}${fields.progress !== undefined ? `<p>${esc(fields.progress)}</p>` : ""}</li>`;
  }).filter(Boolean);
  return pages.list("events_page", "Provider events", rows, slice => slice.length ? `<ol class="flow-events">${slice.join("")}</ol>` : "", "flow-events");
}

function flowPromptsHtml(flow: any, pages: PageQuery) {
  const prompts: any[] = flow.prompts ?? [];
  if (flow.status !== "running") return empty(flow.status === "succeeded" ? "Login completed. No response is needed." : "This flow is not accepting responses.");
  return pages.list("prompts_page", "Provider prompts", prompts, rows => !rows.length ? empty("Waiting for the provider…") : rows.map(prompt => {
    let control = "";
    if (prompt.type === "select") control = `<select name="answer" required>${(prompt.options ?? []).map((o: any) => `<option value="${esc(o.id)}">${esc(o.label)}${o.description ? ` — ${esc(o.description)}` : ""}</option>`).join("")}</select>`;
    else control = `<input name="answer" type="${prompt.type === "secret" || prompt.type === "manual_code" ? "password" : "text"}" required autocomplete="off" placeholder="${esc(prompt.placeholder ?? "")}">`;
    return `<form method="post" action="/api/op" data-op="login_flow_respond" data-kind="flow-response" data-success="none" class="flow-prompt">${hidden("flow_id", flow.flow_id)}${hidden("prompt_id", prompt.id)}<label>${esc(prompt.message)}${control}</label>${submit(prompt.type === "manual_code" ? "Submit authorization code" : "Submit response")}</form>`;
  }).join(""), "flow-prompts");
}

export function flowLiveRegions(flow: any, pages: PageQuery) {
  const events: any[] = flow.events ?? [];
  return {
    "flow-events": flowEventsHtml(events, pages),
    "flow-prompts": flowPromptsHtml(flow, pages),
    "flow-log": pages.list("log_page", "Technical details", events, rows => rows.length ? `<pre>${esc(rows.map(e => `${formatTime(e.at)} · ${e.type}`).join("\n"))}</pre>` : empty("No events recorded."), "flow-diagnostics"),
  };
}

export function flowPage(flow: any, pages: PageQuery) {
  const regions = flowLiveRegions(flow, pages);
  const body = `<div id="flow-root" data-flow-id="${esc(flow.flow_id)}"><a class="back" href="/connections">← Connections</a><div class="page-heading"><div><h1>${flow.kind === "relogin" ? "Re-login" : "New connection"}</h1><p>${esc(flow.label)} · ${esc(flow.provider)} · ${esc(flow.method)}</p></div><span id="flow-status">${badge(flow.status)}</span></div>
${flow.error ? `<section class="banner error" id="flow-error">${esc(flow.error)}</section>` : `<section class="banner error" id="flow-error" hidden></section>`}
<section class="card"><h2>${flow.method === "oauth" ? "Sign in with " + esc(flow.provider) : "Verify credentials"}</h2><div id="flow-events">${regions["flow-events"]}</div><div id="flow-prompts">${regions["flow-prompts"]}</div>
</section>
<details class="drawer" id="flow-diagnostics"${pages.request("log_page").number > 1 ? " open" : ""}><summary>Technical details</summary><div id="flow-log">${regions["flow-log"]}</div></details>
${flow.status === "running" ? `<section class="card danger-zone"><form method="post" action="/api/op" data-op="login_cancel" data-success="reload" data-confirm="Cancel this login flow? Existing connection credentials are unchanged.">${hidden("flow_id", flow.flow_id)}${submit("Cancel login", "danger")}</form></section>` : ""}</div>`;
  return layout(`Login flow ${flow.flow_id}`, body, "flow");
}

export function simplePage(title: string, message: string) {
  return layout(title, `<section class="card"><h1>${esc(title)}</h1><p>${esc(message)}</p><p><a href="/">Return to dashboard</a></p></section>`);
}
