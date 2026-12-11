import { modeDefaults, stationModes, cuePermissions, coordinationPriorities, dispatchBoundaries, agentActivities,
  type CoordinationSettings, type Coordination } from "../stations/coordination.ts";
import { stationCoordinationCopy as coordinationCopy } from "./station-coordination-copy.ts";
import type { StationPending, StationStatus } from "../stations/activity.ts";
import type { OperationsCore } from "../ops/core.ts";
import { badge, layout, sessionSwitchTag, viewNav } from "./pages.ts";
import { PageQuery } from "./pagination.ts";
import { esc, formatTime } from "./util.ts";
import { activityPanel } from "./activity-page.ts";
import { topologyContent } from "./topology.ts";
import { CONTEXT_EXHAUSTED_LABEL, exhaustedCueTargets } from "./cue-state.ts";
import { consoleIcon } from "./icons.ts";
import type { CueLog, CueWake } from "../stations/cues.ts";
import { CLERK_COPY } from "./clerk-copy.ts";
import { duplicateDialog, duplicatedFromTag } from "./duplicate-forms.ts";
import { blockedTermsEditor } from "./blocked-terms.ts";

export interface StationSummary extends StationStatus {
  station_id: string;
  name: string;
  description: string;
  revision: string;
  active_revision?: string;
  agents: string[];
  duplicated_from?: { station_id: string; revision: string };
  blocked_terms: string[];
}

interface MemberPreset { name: string; readiness?: string; session_switch?: string }
interface MemberSession {
  session_id: string;
  agent: string;
  status: string;
  in_roster: boolean;
  updated_at: number;
  turn_progress: { elapsed_ms: number; tool_calls: number; last_tool: string | null; origin?: "cue" } | null;
  station: { session_switch?: "strictly_eager" | "eager" | "balanced" | "conservative" };
  advice?: "continue" | "check" | "replace";
  signals?: { code: string; fact: string }[];
  window_pct?: number;
  loosened_after_advice?: boolean;
  source?: { provider: string; model: string; connection: string | null; preset_revision: string; current_revision: string | null;
    source_differs: boolean; confirmed: boolean; switch?: { state: string; reason?: string } };
}

export interface StationDetails extends Omit<StationSummary, "agents">, CoordinationSettings {
  agents: MemberPreset[];
  station_md: string;
  revisions: string[];
  lint: { missing_sections: string[] };
  station_context: { description: string };
  prompt_review?: { enabled: boolean; source: "mode_default" | "explicit" };
  station_pending?: StationPending;
  cue_log?: CueLog[];
}

type Boards = ReturnType<OperationsCore["stationBoardSnapshot"]>;
export type StationFilters = { query: string; status: string; agent: string };
export const stationViews: [string, string][] = [
  ["overview", "Overview"], ["members", "Members"], ["boards", "Boards"], ["topology", "Topology"], ["revisions", "Revisions"], ["settings", "Settings"],
];
export const stationView = (view: string) => stationViews.some(([key]) => key === view) ? view : "overview";

const field = (name: string, value: unknown) => `<input type="hidden" name="${name}" value="${esc(value)}">`;
const form = (name: string, attrs = "") => `<form method="post" action="/api/op" data-op="${name}" ${attrs}>`;
const empty = (message: string) => `<p class="empty">${esc(message)}</p>`;
const stationUrl = (id: string) => `/stations/${encodeURIComponent(id)}`;
const sessionUrl = (id: string) => `/sessions/${encodeURIComponent(id)}`;
const agentUrl = (name: string) => `/agents/${encodeURIComponent(name)}`;
const stateLabels: Record<StationStatus["state"], string> = {
  cold: "Inactive · Cold", warm: "Inactive · Warm", active: "Active", queued: "Active · Queued",
};
const deliveryLabels: Record<StationStatus["delivery_state"], string> = {
  cold: "Context not delivered", delivered: "Context delivered", revised: "Revised context pending delivery",
};
export const stationStatusFilter = (value: string) => value === "inactive" || Object.hasOwn(stateLabels, value) ? value : "";
export const matchesStationStatus = (station: StationStatus, filter: string) => !filter || station.state === filter ||
  (filter === "inactive" && (station.state === "cold" || station.state === "warm"));
const stateBadge = (state: StationStatus["state"]) => `<span class="badge ${state}">${stateLabels[state]}</span>`;
const stateBadges = ({ state, delivery_state }: StationStatus) => `${stateBadge(state)}${badge(deliveryLabels[delivery_state])}`;

function stationFields(description = "", agents: string[] = [], md = "", presetNames: string[] = [], pages = new PageQuery(), blockedTerms: readonly string[] = []) {
  const names = [...new Set([...presetNames, ...agents])].sort((a, b) => a.localeCompare(b));
  const chosen = agents.filter((name) => names.includes(name));
  const summary = chosen.length ? `${chosen.length} selected: ${chosen.join(", ")}` : "No presets selected";
  const picker = names.length ? `<fieldset class="preset-picker" data-preset-picker><legend>Member presets</legend>
    <p class="muted" data-preset-summary>${esc(summary)}</p><div class="preset-options">${names.map((name) =>
      `<label class="preset-option"><input type="checkbox" name="agents" value="${esc(name)}"${agents.includes(name) ? " checked" : ""}> <span>${esc(name)}</span></label>`).join("")}</div></fieldset>`
    : `<label>Member presets <small>(comma separated)</small><input name="agents" required data-comma value="${esc(agents.join(", "))}" placeholder="coder, reviewer"></label>`;
  return `<label>One-line description<input name="description" required value="${esc(description)}" placeholder="Coordinate implementation and review"></label>
    ${picker}
    <label>Rules (STATION.md)<textarea name="station_md" rows="12" data-keep-empty>\n${esc(md)}</textarea></label>
    ${blockedTermsEditor({ terms: blockedTerms, pages, pageKey: "station_blocked_terms_page", title: "Blocked Terms (Station)", anchor: "station-blocked-terms",
      description: "Block matching master tool-call input in this Station, in addition to global blocked terms. Changes apply immediately after saving." })}`;
}

const coordinationOptions = {
  cue_permission: cuePermissions, coordination_priority: coordinationPriorities,
  dispatch_boundary: dispatchBoundaries, agent_activity: agentActivities,
} as const;
const modeOptions = (mode = "", keep = false) => (keep ? `<option value="">${coordinationCopy.keep}</option>` : "") +
  stationModes.map(value => `<option value="${value}"${value === mode ? " selected" : ""}>${!keep && value === "supervision" ? coordinationCopy.defaultMode : coordinationCopy[value]}</option>`).join("");

function coordinationPreview(values: Coordination) {
  return `<dl class="details">${Object.entries(values).map(([key, value]) =>
    `<dt>${coordinationCopy[key as keyof Coordination]}</dt><dd data-value="${value}">${typeof value === "number" ? value : coordinationCopy[value]}</dd>`).join("")}</dl>`;
}

function creationCoordination() {
  return `<label>${coordinationCopy.mode}<select name="mode" data-coordination-mode>${modeOptions("supervision")}</select></label>
    <div data-coordination-preview><p>${coordinationCopy.intro}</p><strong>${coordinationCopy.preview}</strong>
    ${stationModes.map(mode => `<div data-coordination-for="${mode}"${mode === "supervision" ? "" : " hidden"}>${coordinationPreview(modeDefaults[mode])}</div>`).join("")}</div>`;
}

function coordinationSettings(station: StationDetails) {
  const values = station.coordination;
  return `<section class="card editor"><h2>${coordinationCopy.title} ${badge(coordinationCopy[station.creation_mode])}</h2>
    <p class="muted">${coordinationCopy.timing}</p>${station.coordination_source === "migrated_default" ? `<p class="muted">${coordinationCopy.migrated}</p>` : ""}
    ${form("station_update", 'class="grid-form coordination-form" data-success="reload" data-kind="station-coordination"')}${revisionTarget(station)}
    <label>${coordinationCopy.cue_hop_limit}<input required type="number" min="0" max="32" step="1" name="cue_hop_limit" value="${values.cue_hop_limit}" data-number></label>
    ${Object.entries(coordinationOptions).map(([key, options]) => `<label>${coordinationCopy[key as keyof typeof coordinationOptions]}
      <select name="${key}">${options.map(value => `<option value="${value}"${value === values[key as keyof typeof coordinationOptions] ? " selected" : ""}>${coordinationCopy[value]}</option>`).join("")}</select></label>`).join("")}
    <button type="submit">${coordinationCopy.save}</button></form></section>`;
}

function promptReviewSettings(station: StationDetails) {
  const review = station.prompt_review;
  if (!review) return "";
  return `<section class="card editor"><div class="section-heading"><h2>Prompt coarse review</h2><div class="status-group">${badge(review.enabled ? "On" : "Off")}<code>${esc(review.source)}</code></div></div>
    <p class="muted"><code>command: on · supervision: on · advice: off · custom/unknown: on</code></p>
    ${form("station_update", 'class="settings-row" data-success="reload" data-kind="station-prompt-review"')}${revisionTarget(station)}
    <label>Mode<select name="enabled"><option value="on"${review.enabled ? " selected" : ""}>On</option><option value="off"${review.enabled ? "" : " selected"}>Off</option></select></label>
    <button type="submit">Save</button></form></section>`;
}

export function stationsPage(stations: StationSummary[], agentNames: string[], filters: StationFilters, pages: PageQuery, creating: boolean) {
  if (creating) {
    return layout("New station", `<a class="back" href="/stations">← Stations</a><header class="page-heading"><h1>New station</h1></header>
      <section class="card editor">${form("station_create", 'data-redirect="/stations/{station_id}" class="grid-form"')}
      <label>Station name<input name="name" required pattern="(?:[A-Za-z0-9_]|-)+" placeholder="project-team"></label>
      ${creationCoordination()}${stationFields("", [], "", agentNames, pages)}<button type="submit">Create station</button></form></section>`, "stations");
  }
  const options = (values: readonly (readonly [string, string])[], selected: string) => values.map(([value, label]) =>
    `<option value="${esc(value)}"${value === selected ? " selected" : ""}>${esc(label)}</option>`).join("");
  const names = [...new Set([...agentNames, ...(filters.agent ? [filters.agent] : [])])].sort((a, b) => a.localeCompare(b));
  const hasFilters = Boolean(filters.query || filters.status || filters.agent);
  const filterForm = `<details class="drawer filter-drawer"${hasFilters ? " open" : ""}><summary>Filter stations</summary><form class="filters" method="get" action="/stations">
    <label>Keyword<input type="search" name="query" value="${esc(filters.query)}" placeholder="Name, ID, description or rules"></label>
    <label>Status<select name="status">${options([["", "All"], ...Object.entries(stateLabels), ["inactive", "All inactive"]], filters.status)}</select></label>
    <label>Agent<select name="agent">${options([["", "All agents"], ...names.map(name => [name, name] as const)], filters.agent)}</select></label>
    <div class="filter-actions"><button class="secondary" type="submit">Filter</button><a href="/stations">Clear</a></div></form></details>`;
  const rows = (slice: StationSummary[]) => !slice.length ? empty("No matching stations.") : `<div class="table-wrap"><table class="resource-list">
    <thead><tr><th scope="col">Station</th><th scope="col">Status</th><th scope="col">Members</th><th scope="col">Revision</th><th scope="col" class="agent-action-cell">Actions</th></tr></thead>
    <tbody>${slice.map(s => `<tr><td><a href="${stationUrl(s.station_id)}">${esc(s.name)}</a><small>${esc(s.description)}</small>${duplicatedFromTag(s.duplicated_from, stationUrl(s.duplicated_from?.station_id ?? ""))}</td>
    <td><div class="status-group">${stateBadges(s)}</div></td>
    <td>${esc(s.agents.join(", ") || "—")}</td>
    <td><code>${esc(s.revision)}</code>${s.active_revision && s.active_revision !== s.revision ? `<small>Effective: <code>${esc(s.active_revision)}</code></small>` : ""}</td>
    <td class="agent-action-cell"><div class="agent-row-actions"><a class="quiet-link" href="${stationUrl(s.station_id)}?view=settings" aria-label="Edit ${esc(s.name)}">Edit</a>
    <a class="quiet-link" href="${stationUrl(s.station_id)}?view=settings&amp;duplicate=1#duplicate-station" aria-label="Duplicate ${esc(s.name)}">Duplicate</a>
    ${form("station_delete", `data-success="reload" data-confirm="Permanently delete ${esc(s.name)} and its boards?"`)}${field("station", s.station_id)}${field("expected_rev", s.revision)}
    <button type="submit" class="secondary row-delete" aria-label="Delete ${esc(s.name)}">Delete</button></form></div></td></tr>`).join("")}</tbody></table></div>`;
  return layout("Stations", `<header class="page-heading"><div><h1>Stations</h1><p>${stations.length} configured stations</p></div><div class="actions"><a class="primary-link" href="?view=new">New station</a></div></header>
    ${filterForm}<div id="station-list">${pages.list("page", "Stations", stations, rows, "station-list")}</div>`, "stations");
}

const revisionTarget = (station: StationDetails) => field("station", station.station_id) + field("expected_rev", station.revision);
const agentsField = (agents: string[]) => `<input type="hidden" name="agents" value="${esc(JSON.stringify(agents))}" data-json>`;
const effectiveRevision = (station: StationDetails) => station.active_revision ?? station.revision;

function closeSessionForm(sessionId: string, agent: string) {
  return `${form("session_close", 'data-confirm="Close this member session? This ends the session and stops any running turn."')}
    ${field("session_id", sessionId)}<button class="secondary" type="submit" aria-label="Close session for ${esc(agent)}">Close session</button></form>`;
}

function pendingContent(station: StationDetails, pages: PageQuery) {
  const pending = station.station_pending;
  if (!pending) {
    return `<p>No member or rule changes are queued.</p>`;
  }
  return `<p>Effective <code>${esc(pending.current_revision)}</code> → Target <code>${esc(pending.target_revision)}</code></p>
    <dl class="details"><dt>Joining</dt><dd>${esc(pending.join.join(", ") || "None")}</dd><dt>Leaving</dt><dd>${esc(pending.leave.join(", ") || "None")}</dd>
    <dt>Rules changed</dt><dd>${pending.rules_changed ? "Yes" : "No"}</dd></dl>
    <h3>Blocked by</h3>${pending.blocked_by.length ? pages.list("blockers_page", "Blockers", pending.blocked_by, rows => `<ul class="asset-list">${rows.map(b =>
      `<li><div>${b.status === "pending" ? `${esc(b.agent)} · <code>${esc(b.session_id)}</code>` : `<a href="${sessionUrl(b.session_id)}">${esc(b.agent)} · <code>${esc(b.session_id)}</code></a>`}
      <small>${b.reason === "must_close_to_leave" ? "Close session before leaving" : b.status === "pending" ? "Admission in progress" : "Turn in flight"}</small></div>
      <div class="row-actions">${badge(b.status)}${b.reason === "must_close_to_leave" ? closeSessionForm(b.session_id, b.agent) : ""}</div></li>`).join("")}</ul>`, "queued-changes") : "<p>No current blockers.</p>"}`;
}

function addMemberContent(station: StationDetails, presetNames: string[]) {
  const roster = station.agents.map(a => a.name);
  const choices = presetNames.filter(name => !roster.includes(name));
  const disabled = choices.length ? "" : " disabled";
  return `${form("station_update", 'class="inline-form station-add-member" data-kind="station-add-member"')}${revisionTarget(station)}${agentsField(roster)}
    <label>Member preset<select name="member_preset" required${disabled}><option value="">${choices.length ? "Choose an installed preset…" : "No presets available to add"}</option>
    ${choices.map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join("")}</select></label>
    <button type="submit"${disabled}>Add member</button></form>
    ${choices.length ? "" : `<p class="muted">${presetNames.length ? "All installed member presets are already in the latest roster." : "No eligible member presets are installed."}</p>`}`;
}

function queueCard(station: StationDetails, regions: Record<string, string>) {
  return `<section class="card station-pending" id="queued-changes" aria-labelledby="queue-heading">
    <h2 id="queue-heading">Queued Roster &amp; Rule Changes</h2>
    <div id="station-pending">${regions["station-pending"]}</div>
    <p class="muted">While the Station is active, roster or rule changes wait for in-flight turns to finish and leaving members’ sessions to close. The queued changes then take effect together.</p>
    <div id="station-add-member">${regions["station-add-member"]}</div>
    <aside class="station-ask-jaxon banner" aria-label="Ask JaXon about staffing and rules">
      <h3>Need a new role or a more complex change?</h3>
      <p>The roster controls only add and remove existing presets. To create or duplicate a specialized role, customize its instructions, tools or model, or change Station staffing and rules in natural language, call <code>ask_jaxon</code> from the master agent or message JaXon on the Sessions page.</p>
      <p>Example: “Duplicate my reviewer preset as a documentation specialist, give it read-only tools, add it to ${esc(station.name)}, and update the Station rules to explain when to dispatch it.”</p>
      <div class="actions"><button type="button" data-ask-jaxon>Ask JaXon</button><a class="quiet-link" href="/sessions?view=jaxon&amp;agent=JaXon">Open JaXon in Sessions</a></div>
    </aside></section>`;
}

const cueWakeLabels: Record<CueWake, string> = {
  scheduled: "Next turn", cooldown: "Wake cooling down", rate_limited: "Wake limit reached", deferred_cap: "Wake deferred",
  hop_limit: "Relay limit — next turn only", blocked: "Wake blocked", not_runnable: "Session cannot run",
};

function memberPresetsContent(station: StationDetails, members: MemberSession[], pages: PageQuery) {
  const roster = station.agents.map(a => a.name);
  const joining = new Set(station.station_pending?.join);
  const leaving = new Set(station.station_pending?.leave);
  const presets: MemberPreset[] = [...station.agents, ...[...leaving].map(name => ({
    name, session_switch: members.find(member => member.agent === name)?.station.session_switch,
  }))];
  const lastMember = roster.length <= 1;
  return `<section id="member-presets"><div class="section-heading"><h2>Member presets</h2></div>
    ${lastMember ? `<p class="muted" id="minimum-roster">Keep at least one member preset in the latest roster.</p>` : ""}
    ${pages.list("presets_page", "Member presets", presets, rows => rows.length ? `<div class="table-wrap"><table class="resource-list">
    <thead><tr><th scope="col">Preset</th><th scope="col">Readiness</th><th scope="col" class="row-action-cell">Actions</th></tr></thead>
    <tbody>${rows.map(a => {
      const isLeaving = leaving.has(a.name);
      const action = isLeaving ? members.filter(m => m.agent === a.name).map(m => closeSessionForm(m.session_id, m.agent)).join("") || "—"
        : `${form("station_update", 'data-confirm="Remove this preset from the Station roster?"')}${revisionTarget(station)}${agentsField(roster.filter(name => name !== a.name))}
           <button class="secondary" type="submit" aria-label="Remove ${esc(a.name)}"${lastMember ? ' disabled aria-describedby="minimum-roster" title="Keep at least one member preset"' : ""}>Remove</button></form>`;
      return `<tr><td>${a.readiness && a.readiness !== "missing" ? `<a href="${agentUrl(a.name)}">${esc(a.name)}</a>` : esc(a.name)}
        ${isLeaving ? badge("Leaving") : joining.has(a.name) ? badge("Joining") : ""}${a.session_switch ? ` ${sessionSwitchTag(a.session_switch)}` : ""}</td><td>${a.readiness ? badge(a.readiness) : "—"}</td>
        <td class="row-action-cell"><div class="row-actions">${action}</div></td></tr>`;
    }).join("")}</tbody></table></div>` : empty("No member presets."), "member-presets")}</section>`;
}

function continuityAdviceBadge(member: MemberSession) {
  if (!member.advice) return "";
  const advice = member.advice;
  const label = advice[0]!.toUpperCase() + advice.slice(1);
  const facts = (member.signals ?? []).map(signal => `${signal.code}: ${signal.fact}`).join("\n");
  return `<span class="badge ${esc(advice)}" title="${esc(facts || "No continuity signals")}">${esc(label)}</span>`;
}

function windowHint(member: MemberSession) {
  if (!(member.signals ?? []).some(signal => signal.code === "window_high")) return "";
  if (member.station.session_switch === "eager") return "Check whether the scenario/version has changed";
  if (member.station.session_switch === "balanced") return "Check for stale or mixed-version context";
  return "";
}

function memberSessionsContent(station: StationDetails, members: MemberSession[], pages: PageQuery) {
  const exhausted = exhaustedCueTargets(station.cue_log ?? []);
  const orderedMembers = members.slice().sort((a, b) => a.agent.localeCompare(b.agent) ||
    b.updated_at - a.updated_at || a.session_id.localeCompare(b.session_id));
  return `<section id="member-sessions"><div class="section-heading"><h2>Member sessions</h2><a href="/sessions?station=${encodeURIComponent(station.station_id)}">All sessions →</a></div>
    ${pages.list("members_page", "Member sessions", orderedMembers, rows => rows.length ? `<div class="table-wrap"><table class="resource-list"><thead><tr>
    <th scope="col">Member session</th><th scope="col">Status</th><th scope="col">Updated</th><th scope="col">Turn progress</th></tr></thead>
    <tbody>${rows.map(m => `<tr><td><a href="${sessionUrl(m.session_id)}">${esc(m.agent)}</a><small><code>${esc(m.session_id)}</code></small>${m.source ? `<small>${esc(`${m.source.provider}/${m.source.model}`)} · ${esc(m.source.connection ?? "No bound connection")} · ${esc(m.source.preset_revision)}${m.source.source_differs ? " · differs from CURRENT" : ""}${m.source.confirmed === false ? " · unconfirmed" : ""}${m.source.switch ? ` · switch ${esc(m.source.switch.state)}` : ""}</small>` : ""}</td><td><div class="status-group">${badge(m.status)}${continuityAdviceBadge(m)}${m.window_pct !== undefined ? `<span class="badge" title="Current model context window use">${esc(Math.round(m.window_pct))}% window</span>` : ""}${m.loosened_after_advice ? `<span class="badge warning" title="${esc(CLERK_COPY.loosenedAfterAdvice)}">loosened_after_advice</span>` : ""}${m.in_roster === false ? badge("Outside effective roster") : ""}${m.turn_progress?.origin === "cue" ? badge("Woken by cue") : ""}${exhausted.has(m.session_id) ? `<span class="badge warning" data-cue-context-exhausted>${CONTEXT_EXHAUSTED_LABEL}</span>` : ""}</div>${windowHint(m) ? `<small>${esc(windowHint(m))}</small>` : ""}</td>
    <td>${esc(formatTime(m.updated_at))}</td><td>${m.turn_progress ? `${esc(m.turn_progress.elapsed_ms)} ms · ${esc(m.turn_progress.tool_calls)} tool calls${m.turn_progress.last_tool ? `<small>Last tool: ${esc(m.turn_progress.last_tool)}</small>` : ""}` : "—"}</td></tr>`).join("")}</tbody></table></div>` : empty("No open member sessions."), "member-sessions")}</section>`;
}

function boardsContent(station: StationDetails, boards: Boards, pages: PageQuery) {
  const id = field("station", station.station_id);
  type Entry = Pick<Boards[number], "owner" | "content" | "version" | "updated_at" | "updated_by"> & { session_id?: string; key: string };
  function panel(b: Entry) {
    const by = b.updated_by ? ` · Updated by ${b.updated_by.kind}${b.updated_by.kind === "member" ? ` (${b.updated_by.session_id})` : ""}` : "";
    return `<details class="card station-board" id="board-${esc(b.key)}" data-board="${esc(b.key)}" data-version="${b.version}">
      <summary class="board-summary"><span class="section-heading" data-board-title><strong>${esc(b.owner)}</strong>${b.session_id ? `<code>${esc(b.session_id)}</code>` : ""}<span class="status-group"></span></span>
      <span class="muted board-version" data-board-meta>Version ${b.version}${esc(by)}${b.updated_at ? ` · ${esc(formatTime(b.updated_at))}` : ""}</span></summary>
      <div class="board-detail"><p class="muted" data-board-unsaved hidden>Unsaved draft</p><p class="warning" data-board-stale hidden>Your draft is based on an older version.</p><p class="warning" data-board-conflict hidden>Board changed while you were editing. Load the latest version and review before saving.</p><div class="jaxon-markdown" data-board-content></div>
      <details class="form-advanced"><summary>Edit board</summary>
      ${form("board_write", 'data-success="none"')}${id}${field("owner", b.owner)}${b.session_id ? field("session_id", b.session_id) : ""}<input type="hidden" name="expected_version" value="${b.version}" data-number>
      <label>Content<textarea name="content" rows="5" data-keep-empty>\n${esc(b.content)}</textarea></label>
      <div class="actions"><button type="submit">Save board</button><button type="button" class="secondary" data-board-load>Load latest into editor</button></div></form>
      ${b.session_id ? "" : `${form("board_clear", 'data-success="none" data-confirm="Clear this board?"')}${id}<input type="hidden" name="owners" value="${esc(JSON.stringify([b.owner]))}" data-json><button type="submit" class="secondary">Clear board</button></form>`}</details></div></details>`;
  }
  return pages.list("boards_page", "Boards", boards, rows => `<div data-board-list>${rows.length ? rows.map(board => {
    if (board.owner === "master") return panel({ ...board, key: board.owner });
    const sessions = [...board.sessions].sort((a, b) => (b.last_activity_at ?? 0) - (a.last_activity_at ?? 0) || a.session_id.localeCompare(b.session_id));
    return `<section class="card board-role" data-board-role="${esc(board.owner)}"><h3>${esc(board.owner)}</h3>${sessions.length
      ? `<div class="board-layout"><nav class="board-tabs" role="tablist" aria-label="Active session boards" aria-orientation="vertical"></nav><div class="board-selected"></div></div>${sessions.map(session => {
          let short = session.session_id.slice(-8);
          while (short.length < session.session_id.length && sessions.some(other => other.session_id !== session.session_id && other.session_id.endsWith(short))) {
            short = session.session_id.slice(-short.length - 1);
          }
          return `<template data-board-option="${esc(session.session_id)}" data-topic="${esc(session.topic?.trim() || board.owner)}" data-short-id="${esc(short)}">${panel({ ...session, owner: board.owner, key: session.session_id })}</template>`;
        }).join("")}` : empty("No active session boards for this role.")}</section>`;
  }).join("") : empty("No active boards available.")}</div>`, "station-boards");
}

function duplicateStationForm(station: StationDetails, pages: PageQuery, presetNames: string[], open: boolean) {
  const sourceAgents = station.agents.map(agent => agent.name);
  const targets = [...new Set(presetNames.filter(name => name !== "JaXon" && name !== "master"))].sort();
  const mapping = pages.list("duplicate_agents_page", "Role mappings", sourceAgents, rows => rows.length ? `<div class="table-wrap"><table class="resource-list"><thead><tr><th scope="col">Source role</th><th scope="col">Target preset</th></tr></thead><tbody>${rows.map(role => `<tr><td><code>${esc(role)}</code></td><td><label><span class="skip-link">Target preset for ${esc(role)}</span><select data-agent-map-source="${esc(role)}"><option value="">Keep ${esc(role)}</option>${targets.map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join("")}</select></label></td></tr>`).join("")}</tbody></table></div>` : empty("No roles to map."), "duplicate-station");
  return duplicateDialog({ kind: "station", operation: "station_duplicate", source: station.station_id, redirect: "/stations/{station_id}", open,
    primaryFields: '<label>New Station name<input name="name" required pattern="(?:[A-Za-z0-9_]|-)+"></label>',
    moreOptions: `<label>${coordinationCopy.mode}<select name="mode">${modeOptions("", true)}</select></label><label>Description<input name="description" value="${esc(station.description)}"></label><label>Source revision<select name="from_revision"><option value="">CURRENT (${esc(station.revision)})</option>${station.revisions.map(revision => `<option value="${esc(revision)}">${esc(revision)}</option>`).join("")}</select></label><label>Rules (STATION.md)<textarea name="station_md" rows="10" data-keep-empty>${esc(station.station_md)}</textarea></label><label>Boards<select name="include_boards"><option value="none">None</option><option value="master">Master only</option><option value="all">All role boards</option></select></label><fieldset><legend>Agent mapping</legend><input type="hidden" name="agent_map" value="{}" data-json data-agent-map>${mapping}</fieldset>` });
}

function revisionsContent(station: StationDetails, pages: PageQuery) {
  const target = revisionTarget(station);
  return `<section id="station-revisions"><div class="section-heading"><h2>Revision history &amp; rollback</h2></div>
    ${pages.list("revisions_page", "Station revisions", station.revisions, rows => rows.length ? `<div class="table-wrap"><table class="resource-list"><thead><tr><th scope="col">Revision</th><th scope="col">Status</th><th scope="col" class="row-action-cell">Actions</th></tr></thead>
    <tbody>${rows.map(r => `<tr><td><a href="${esc(pages.href({ revision: r }))}"><code>${esc(r)}</code></a></td><td><div class="status-group">${r === station.revision ? badge("Current") : ""}${r === station.active_revision ? badge("Effective") : ""}</div></td>
    <td class="row-action-cell"><div class="row-actions">${r === station.revision ? "—" : `${form("station_update", 'data-confirm="Publish a rollback as a new revision?"')}${target}${field("from_revision", r)}<button class="secondary" type="submit">Roll back</button></form>`}</div></td></tr>`).join("")}</tbody></table></div>` : empty("No revision history."), "station-revisions")}</section>`;
}

function cueSkipLabel(reason: string) {
  switch (reason) {
    case "no_session": return "role has no session";
    case "not_found":
    case "session_closed": return "session not found";
    case "not_in_roster": return "role outside roster";
    default: return reason;
  }
}

function cueLogRow(cue: CueLog) {
  const undelivered = cue.delivery === "undelivered";
  const to = !cue.to.session_id ? esc(cue.to.target) : `<a href="${sessionUrl(cue.to.session_id)}">${esc(cue.to.target)}</a> <small><code>${esc(cue.to.session_id)}</code></small>`;
  const outcome = undelivered
    ? cue.reason === "context_exhausted" ? `<span class="badge warning" data-cue-context-exhausted>${CONTEXT_EXHAUSTED_LABEL}</span>`
      : `Undelivered (${esc(cueSkipLabel(cue.reason))})`
    : cue.woken_turn_id ? `<a href="${sessionUrl(cue.to.session_id)}?turn=${encodeURIComponent(cue.woken_turn_id)}">${cue.delivery === 'steered' ? `<code>${cue.delivery}</code>` : 'Woken'} · ${esc(cue.woken_turn_id)}</a>`
    : cue.delivered_at ? "Delivered on a turn" : cue.wake ? `Pending · ${esc(cueWakeLabels[cue.wake])}` : "Pending";
  return `<tr><td>${esc(formatTime(cue.at))}</td><td>${esc(cue.from.agent)} <small><code>${esc(cue.from.session_id)}</code></small> → ${to}</td>
    <td><a href="?view=boards#${esc(encodeURIComponent(`board-${cue.board.session_id ?? cue.board.owner}`))}">${esc(cue.board.owner)} · v${esc(cue.board.version)}</a></td>
    <td>${esc(cue.message ?? "—")}</td><td>${outcome}</td></tr>`;
}

function cueActivityContent(station: StationDetails, pages: PageQuery) {
  const cues = (station.cue_log ?? []).slice().reverse();
  return pages.list("cues_page", "Cue activity", cues, rows => rows.length
    ? `<div class="table-wrap"><table class="resource-list"><thead><tr>
      <th scope="col">Time</th><th scope="col">From → to</th><th scope="col">Board</th><th scope="col">Reminder</th><th scope="col">Delivery</th>
      </tr></thead><tbody>${rows.map(cueLogRow).join("")}</tbody></table></div>`
    : empty("No cues sent yet."), "cue-activity");
}

function stationBlockedTermsCard(station: StationDetails, pages: PageQuery) {
  return `<section class="card editor station-blocked-terms-card">${form("station_update", 'data-success="reload"')}${revisionTarget(station)}
    ${blockedTermsEditor({ terms: station.blocked_terms, pages, pageKey: "station_blocked_terms_page", title: "Blocked Terms (Station)", anchor: "station-blocked-terms",
      description: "Block matching master tool-call input in this Station, in addition to global blocked terms. Changes apply immediately after saving without restarting sessions." })}
    <button type="submit">Save blocked terms</button></form></section>`;
}

function overviewContent(station: StationDetails) {
  return `<section class="card"><h2>Station details</h2><dl class="details"><dt>Station ID</dt><dd><code>${esc(station.station_id)}</code></dd>
    <dt>Station state</dt><dd>${stateBadge(station.state)}</dd><dt>Delivery state</dt><dd>${esc(deliveryLabels[station.delivery_state])}</dd>
    <dt>Current revision</dt><dd><code>${esc(station.revision)}</code></dd>${station.duplicated_from ? `<dt>Duplicated from</dt><dd><a href="${stationUrl(station.duplicated_from.station_id)}"><code>${esc(station.duplicated_from.station_id)}</code></a> · <code>${esc(station.duplicated_from.revision)}</code></dd>` : ""}<dt>Effective revision</dt><dd><code>${esc(effectiveRevision(station))}</code></dd></dl></section>
    <section class="card"><h2>Effective shared description</h2><pre>\n${esc(station.station_context.description)}</pre></section>`;
}

export const hasRosterControls = (view: string) => view === "overview" || view === "members";

export function stationLiveRegions(station: StationDetails, members: MemberSession[], boards: Boards, pages: PageQuery, view: string, presetNames: string[]): Record<string, string> {
  const regions: Record<string, string> = {
    "station-state": stateBadges(station),
    "station-summary": esc(station.description),
  };
  if (hasRosterControls(view)) {
    regions["station-pending"] = pendingContent(station, pages);
    regions["station-add-member"] = addMemberContent(station, presetNames);
  }
  switch (view) {
    case "overview":
      regions["station-overview"] = overviewContent(station);
      regions["station-member-sessions"] = memberSessionsContent(station, members, pages);
      regions["cue-activity-content"] = cueActivityContent(station, pages);
      break;
    case "topology": regions["station-topology"] = topologyContent(station.station_id, pages); break;
    case "members": regions["station-members"] = memberPresetsContent(station, members, pages) + memberSessionsContent(station, members, pages); break;
    case "boards": regions["station-board-content"] = boardsContent(station, boards, pages); break;
    case "revisions": regions["station-revisions-content"] = revisionsContent(station, pages); break;
  }
  return regions;
}

export function stationDetailPage(station: StationDetails, members: MemberSession[], boards: Boards, pages: PageQuery, view: string, presetNames: string[], openDuplicate = false) {
  const { station_id, revision, name, agents, lint } = station;
  const id = field("station", station_id);
  const target = revisionTarget(station);
  const regions = stationLiveRegions(station, members, boards, pages, view, presetNames);
  let content;
  switch (view) {
    case "topology": content = `<div id="station-topology">${regions["station-topology"]}</div>`; break;
    case "members": content = `<div id="station-members">${regions["station-members"]}</div>`; break;
    case "boards": content = `<section id="station-boards"><div class="section-heading resource-heading"><h2>Boards</h2>
      ${form("board_clear", 'data-success="none" data-confirm="Clear all Station boards?"')}${id}<button type="submit" class="secondary">Clear all boards</button></form></div>
      <div id="station-board-content">${regions["station-board-content"]}</div></section>`; break;
    case "revisions": content = `<div id="station-revisions-content">${regions["station-revisions-content"]}</div>`; break;
    case "settings": content = `<section class="card editor"><h2>Edit Station</h2><p class="muted">Based on revision <code>${esc(revision)}</code>.</p>
      ${lint.missing_sections.length ? `<p class="warning">Missing recommended sections: ${esc(lint.missing_sections.join(", "))}</p>` : ""}
      ${form("station_update", 'class="grid-form"')}${target}${stationFields(station.description, agents.map(a => a.name), station.station_md, presetNames, pages, station.blocked_terms)}<button type="submit">Publish revision</button></form></section>
      ${coordinationSettings(station)}
      ${promptReviewSettings(station)}
      ${duplicateStationForm(station, pages, presetNames, openDuplicate)}
      <details class="drawer destructive"><summary>Delete Station</summary><section class="card danger-zone"><p>Permanently delete this Station and its boards.</p>
      ${form("station_delete", 'data-redirect="/stations" data-confirm="Delete this Station and its boards?"')}${target}<button class="danger" type="submit">Delete Station</button></form></section></details>`; break;
    default: content = `<div id="station-member-sessions">${regions["station-member-sessions"]}</div>
      <div id="station-overview">${regions["station-overview"]}</div>
      <section class="card"><h2>${coordinationCopy.mode} ${badge(coordinationCopy[station.creation_mode])}</h2>${coordinationPreview(station.coordination)}</section>
      ${stationBlockedTermsCard(station, pages)}
      <details class="drawer" id="cue-activity">
        <summary>Cue activity</summary>
        <p class="muted">Recent reminders, including ones that couldn’t be delivered or woke a member.</p>
        <div id="cue-activity-content">${regions["cue-activity-content"]}</div>
      </details>`;
  }
  return layout(name, `<a class="back" href="/stations">← Stations</a>
    <div data-station-live="${esc(station_id)}"><header class="page-heading station-heading"><div class="station-heading-copy"><div class="title-row"><h1>${esc(name)}</h1><div class="status-group" id="station-state">${regions["station-state"]}</div></div>
    <p id="station-summary">${regions["station-summary"]}</p><small data-station-connection role="status">Connecting to live updates…</small></div>
    <a class="primary-link station-start" href="/sessions?view=new&amp;station=${encodeURIComponent(station_id)}">${consoleIcon("plus")} Start member session</a></header>
    ${activityPanel(station_id)}${viewNav("Station sections", stationViews, view)}<div class="resource-content">${hasRosterControls(view) ? `<details class="drawer activity-secondary"><summary>Station operations &amp; queued changes</summary>${queueCard(station, regions)}</details>` : ""}${content}</div></div>`, "station");
}

export function stationRevisionPage(station: StationDetails, pages: PageQuery) {
  const back = stationUrl(station.station_id) + pages.href({ view: "revisions", revision: null, revision_members_page: null });
  return layout(`${station.name} · ${station.revision}`, `<a class="back" href="${esc(back)}">← Revisions</a>
    <header class="page-heading"><div><h1>${esc(station.name)}</h1><p>Revision <code>${esc(station.revision)}</code></p></div></header>
    <div class="resource-content"><section class="card"><h2>STATION.md</h2><pre>\n${esc(station.station_md)}</pre></section>
    <section class="card" id="revision-members"><h2>Member presets</h2>${pages.list("revision_members_page", "Member presets", station.agents, rows => rows.length ? `<div class="tag-list">${rows.map(a => `<span class="resource-tag">${esc(a.name)}</span>`).join("")}</div>` : empty("No member presets."), "revision-members")}</section></div>`, "station");
}
