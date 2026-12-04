import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { clerkConfig, clerkModelChoices, inheritedBinding } from "../clerk/runtime.ts";
import { attrJson, esc } from "./util.ts";
import { CLERK_COPY } from "./clerk-copy.ts";

type Connection = { connection_id: string; provider: string; label: string; model_id?: string };
let builtins: Map<string, string[]> | undefined;

export function clerkSettingsCard(connections: Connection[], title = "JaXon's clerk") {
  const config = clerkConfig();
  let inherited: ReturnType<typeof inheritedBinding> | undefined;
  try { inherited = inheritedBinding(); } catch {}
  builtins ??= new Map(builtinProviders().map(provider => [provider.id, provider.getModels().map(model => model.id)]));
  const configured = clerkModelChoices(connections);
  const choices = Object.fromEntries(connections.map(connection => [connection.connection_id, [...new Set([
    ...(configured.get(connection.connection_id) ?? []),
    ...(connection.model_id ? [] : builtins?.get(connection.provider) ?? []),
  ])]]));
  const current = config.connection ? choices[config.connection] ?? [] : [];
  const selectedModels = [...new Set([...(config.model ? [config.model] : []), ...current])];
  const selectedConnection = config.connection && !connections.some(connection => connection.connection_id === config.connection)
    ? `<option selected value="${esc(config.connection)}">${esc(config.connection)}</option>` : "";
  const inheritedName = connections.find(connection => connection.connection_id === inherited?.connection)?.label ?? inherited?.connection;
  return `<section class="card editor clerk-settings"><div class="section-heading"><h2>${esc(title)}</h2><span class="badge">${config.same_as_jaxon ? "Inherited from JaXon" : "Custom model"}</span></div>
  <form method="post" action="/api/op" data-op="clerk_settings" data-success="reload" data-clerk-config data-models="${attrJson(choices)}">
    <label class="settings-check"><input type="checkbox" name="same_as_jaxon"${config.same_as_jaxon ? " checked" : ""}>Use the same connection and model as JaXon</label>
    <div class="settings-row clerk-settings-row">
      <div class="setting-field clerk-inherited"${config.same_as_jaxon ? "" : " hidden"}>
        <dl class="details"><dt>Connection</dt><dd>${esc(inheritedName ?? "—")}</dd><dt>Model</dt><dd>${esc(inherited?.model ?? "—")}</dd></dl>
        <small class="setting-description">${esc(CLERK_COPY.model.inherited)}</small>
      </div>
      <div class="settings-row clerk-custom"${config.same_as_jaxon ? " hidden" : ""}>
        <div class="setting-field"><label>Connection<select name="connection" required${config.same_as_jaxon ? " disabled" : ""}><option value="">Select a connection</option>${selectedConnection}${connections.map(connection => `<option value="${esc(connection.connection_id)}"${connection.connection_id === config.connection ? " selected" : ""}>${esc(connection.label)}</option>`).join("")}</select></label>
          <small class="setting-description">${esc(CLERK_COPY.model.connection)}</small></div>
        <div class="setting-field"><label>Model<select name="model" required${config.same_as_jaxon ? " disabled" : ""}><option value="">Select a model</option>${selectedModels.map(model => `<option value="${esc(model)}"${model === config.model ? " selected" : ""}>${esc(model)}</option>`).join("")}</select></label>
          <small class="setting-description">${esc(CLERK_COPY.model.model)}</small></div>
      </div>
      <button type="submit">Save</button>
    </div>
  </form></section>`;
}
