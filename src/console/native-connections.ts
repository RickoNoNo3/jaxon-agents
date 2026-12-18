import type { PublicNativeConnection } from "../connections/native.ts";
import type { NativeCliKind } from "../native-cli/contract.ts";
import { nativeModelCatalog, type NativeModel } from "../native-cli/model-catalog.ts";
import { esc, formatTime } from "./util.ts";

const hidden = (name: string, value: unknown) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`;
const submit = (label: string, className = "") => `<button class="${esc(className)}" type="submit">${esc(label)}</button>`;
const consumers = (values: unknown) => {
  const list = Array.isArray(values) ? values : [];
  if (!list.length) return "None";
  return `<div class="tag-list">${list.map(value => `<span class="resource-tag"${String(value).startsWith("[SYS]") ? ' title="Built-in system consumer"' : ""}>${esc(value)}</span>`).join("")}</div>`;
};

export const nativeText = {
  claude_code: {
    name: "Claude Code",
    termsUrl: "https://www.anthropic.com/legal/consumer-terms",
    terms: "JaXon invokes your locally installed claude CLI under your own account; by enabling this connection, you confirm that you have reviewed Anthropic’s terms and accept responsibility for ensuring your use complies with them.",
    signInUrl: "https://code.claude.com/docs/en/authentication",
    signIn: "Run claude auth login in a terminal on the same machine and OS user account that runs the JaXon daemon, finish signing in with your Claude account, then return here and click Check connection. JaXon never reads or stores your credentials.",
    signInLabel: "Claude Code authentication guide",
    updateUrl: "https://code.claude.com/docs/en/setup#update-claude-code",
    update: "JaXon requires Claude Code 2.1.268 or newer. Update the claude CLI on the same machine and OS user account that runs the JaXon daemon following the official update guide, then click Check connection.",
    updateLabel: "Claude Code update guide",
  },
  antigravity: {
    name: "Antigravity",
    termsUrl: "https://antigravity.google/terms",
    terms: "JaXon invokes your locally installed agy CLI under your own account; by enabling this connection, you confirm that you have reviewed Antigravity’s official terms and accept responsibility for ensuring your use complies with them.",
    signInUrl: "https://antigravity.google/docs/install?tab=cli#sign-in-by-surface",
    signIn: "Run agy in a terminal on the same machine and OS user account that runs the JaXon daemon and choose Google OAuth if prompted, then return here and click Check connection. JaXon never reads or stores your credentials.",
    signInLabel: "Antigravity CLI sign-in guide",
    updateUrl: "https://antigravity.google/docs/cli/reference/#command-line-subcommands",
    update: "Update the agy CLI to a supported version on the same machine and OS user account that runs the JaXon daemon (for example via agy update or the official CLI docs), then click Check connection.",
    updateLabel: "Antigravity CLI reference",
  },
} satisfies Record<NativeCliKind, Record<string, string>>;

export const nativeStates = {
  never_checked: "Not checked", checking: "Checking", ready: "Ready", sign_in_required: "Sign-in required",
  auth_unknown: "Auth unknown", route_unverified: "Route unverified", not_found: "CLI not found",
  unsupported: "Unsupported version", unavailable: "Unavailable",
};

function harnessSelect(current?: NativeCliKind) {
  return `<label>Harness<select name="harness"${current ? " disabled" : " data-native-harness required"}>
    ${Object.entries(nativeText).map(([kind, info]) =>
      `<option value="${esc(kind)}"${current === kind ? " selected" : ""}>${esc(info.name)}</option>`).join("")}
  </select></label>`;
}

function modelLabel(row: NativeModel) {
  return row.selectability === "catalog_only" ? `${row.name} — Not selectable by this harness path` : row.name;
}

function nativeModels(kind: NativeCliKind, saved?: string | null) {
  const rows = nativeModelCatalog.models()[kind];
  const missing = saved && !rows.some(row => row.id === saved);
  return `<label>Model<select name="model_id" data-null-empty data-native-models="${esc(kind)}">
    <option value="">Use harness default</option>
    ${rows.map(row => `<option value="${esc(row.id)}"${row.id === saved ? " selected" : ""}${row.selectability === "catalog_only" ? " disabled" : ""}>${esc(modelLabel(row))}</option>`).join("")}
    ${missing ? `<option value="${esc(saved)}" selected disabled>${esc(saved)} — Unavailable in current list</option>` : ""}
  </select></label>`;
}

export function nativeConnectionForm() {
  return `<fieldset data-for="native" data-native-catalog="${esc(JSON.stringify(nativeModelCatalog.models()))}" disabled hidden>
    ${harnessSelect()}
    <label>Name <small>(optional)</small><input name="label"></label>
    <label>Executable path (optional)<input name="executable_path" spellcheck="false" data-null-empty>
    <small>Leave blank to find the installed CLI automatically on the JaXon host.</small></label>
    ${nativeModels("claude_code")}
    <button type="button" class="secondary" data-native-refresh>Refresh model list</button>
    <output data-native-catalog-status aria-live="polite"></output>
    <output data-native-status data-states="${esc(JSON.stringify(nativeStates))}" aria-live="polite"></output>
    <div class="conn-submit"><button type="button" class="secondary" data-native-detect>Detect</button> <button type="submit">Save</button></div>
  </fieldset>`;
}

function external(url: string, label: string) {
  return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
}

export function nativeConnectionCard(c: PublicNativeConnection, focus = false) {
  const info = nativeText[c.kind];
  const { check_state: state, resolved_executable_path: resolved, cli_version: version, reason_code: reason, checked_at: checked } = c.native_cli;
  const id = hidden("connection_id", c.connection_id);
  const form = (op: string, fields: string, button: string, main = false) =>
    `<form method="post" action="/api/op" data-op="${op}">${id}${fields}${main ? `<button type="submit" data-connection-primary>${esc(button)}</button>` : submit(button, "secondary")}</form>`;
  const check = (label = "Check connection", main = false) => form("connection_test", "", label, main);
  const toggle = (enabled: boolean, main = false) => form("connection_update", `<input type="hidden" name="enabled" value="${enabled}" data-json>`, enabled ? "Enable connection" : "Disable connection", main);
  const reasonPanel = (title: string, body: string) => `<details><summary data-connection-primary>${esc(title)}</summary>${body}${check()}</details>`;
  const pathEdit = `<form method="post" action="/api/op" data-op="connection_update">${id}${harnessSelect(c.kind)}
    <label>Name <small>(optional)</small><input name="label" data-keep-empty value="${esc(c.label)}"></label>
    ${nativeModels(c.kind, c.model_id)}
    <label>Executable path (optional)<input name="executable_path" spellcheck="false" data-null-empty value="${esc(c.executable_path ?? "")}"></label>${submit("Save", "secondary")}</form>`;
  const edit = (label: string) => `<details><summary data-connection-primary>${esc(label)}</summary>${pathEdit}</details>`;
  let primary = "", message = "";
  if (state === "ready" && !c.terms_confirmed) {
    message = `Review the official ${info.name} terms before enabling this connection.`;
    primary = `<button type="button" data-connection-primary data-terms-open>Review terms</button>
      <dialog><p>${esc(info.terms)}</p><p>${external(info.termsUrl, `${info.name} terms`)}</p>
      <form method="post" action="/api/op" data-op="connection_confirm_terms">${id}${hidden("terms_revision", c.terms_revision)}
      ${submit("Agree and enable")}<button type="button" class="secondary" data-terms-close>Cancel</button></form></dialog>`;
  } else if (state === "ready" && !c.enabled) {
    message = "This connection is ready but disabled.";
    primary = toggle(true, true);
  } else if (state === "ready" || state === "never_checked") {
    if (state === "never_checked") message = "This CLI connection has not been checked.";
    primary = check("Check connection", true);
  } else if (state === "not_found") {
    message = reason === "native_identity_mismatch" ? `This executable is not ${info.name}.` : c.executable_path
      ? "The executable path is not valid on the JaXon host." : `${info.name} was not found on the JaXon host.`;
    primary = edit(c.executable_path ? "Edit path" : "Enter executable path");
  } else if (state === "unsupported") {
    message = "This CLI version is not supported.";
    primary = reasonPanel("Open official update instructions", `<p>${esc(info.update)}</p>${external(info.updateUrl, info.updateLabel)}`);
  } else if (state === "sign_in_required") {
    message = `Sign-in is required in ${info.name} on the JaXon host.`;
    primary = reasonPanel("Show official sign-in instructions", `<p>${esc(info.signIn)}</p>${external(info.signInUrl, info.signInLabel)}`);
  } else if (state === "route_unverified") {
    message = `JaXon could not confirm that ${info.name} will use its official service.`;
    primary = reasonPanel("Open host configuration help", `<p>JaXon only runs this CLI when it can confirm the CLI uses its official service directly—not an API key, cloud provider, or third-party proxy.</p>
      <ol><li>Remove API key overrides: Clear any API key variables or CLI settings (such as ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, GEMINI_API_KEY, or GOOGLE_API_KEY) on the JaXon host account.</li>
      <li>Remove custom endpoints or compatible gateways: Clear custom base URL or proxy settings (such as ANTHROPIC_BASE_URL, GOOGLE_GEMINI_BASE_URL, or gateway overrides in the CLI’s own config) so traffic goes directly to the official service.</li>
      <li>Disable cloud-provider routing: Ensure the CLI is signed in with your official CLI account rather than a cloud provider mode (such as Amazon Bedrock, Google Vertex AI, or Microsoft Foundry).</li>
      <li>Re-check the connection: After updating the host environment or CLI settings, click Check connection below.</li></ol>`);
  } else if (state !== "checking") {
    message = state === "auth_unknown" ? `JaXon could not confirm the ${info.name} sign-in state.` : "JaXon could not start this CLI connection.";
    primary = check("Check again", true);
  }
  const status = state === "checking" || c.enabled ? nativeStates[state] : "Disabled";
  const secondary = state === "checking" ? (c.enabled ? "Enabled" : "Disabled") : !c.enabled
    ? state === "ready" ? c.terms_confirmed ? "Ready to enable" : "Ready · Terms confirmation required" : nativeStates[state]
    : state === "ready" ? "" : "Enabled, but unavailable";
  return `<details class="conn-item" id="${esc(c.connection_id)}"${focus ? " open" : ""} data-native-connection>
    <summary><span class="conn-identity"><strong>${esc(c.label)}</strong><small>${esc(info.name)}${secondary ? ` · ${esc(secondary)}` : ""}</small>
    ${resolved ? `<small>${esc(resolved)}${version ? ` · v${esc(version)}` : ""}</small>` : ""}</span><span class="badge">${esc(status)}</span></summary>
    <div class="conn-item-body"><dl><dt>Connection ID</dt><dd><code>${esc(c.connection_id)}</code></dd>
    <dt>Enabled</dt><dd>${c.enabled ? "Enabled" : "Disabled"}</dd>
    ${c.executable_path ? `<dt>Executable path (optional)</dt><dd>${esc(c.executable_path)}</dd>` : ""}
    <dt>Last check</dt><dd>${checked ? esc(formatTime(checked)) : nativeStates.never_checked}</dd>
    <dt>Used by</dt><dd>${consumers(c.used_by)}</dd></dl>
    ${message ? `<p>${esc(message)}</p>` : ""}${primary}${c.enabled ? toggle(false) : ""}
    ${state === "not_found" ? "" : `<details><summary>Edit path</summary>${pathEdit}</details>`}
    ${reason ? `<details><summary>Diagnostics</summary><code>${esc(reason)}</code>${message ? `<p>${esc(message)}</p>` : ""}</details>` : ""}
    <details><summary>Rename or delete</summary>${form("connection_rename", `<label>Connection name<input name="label" required value="${esc(c.label)}"></label>`, "Rename")}
    <form method="post" action="/api/op" data-op="connection_delete" data-confirm="Delete this connection? References from agents or live sessions will prevent deletion.">${id}${submit("Delete connection", "danger")}</form></details>
    </div></details>`;
}
