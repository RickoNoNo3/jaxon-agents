import type { DispatchGate } from "../dispatch/settings.ts";
import type { ContinuityGate } from "../sessions/continuity.ts";
import { attrJson, esc } from "./util.ts";
import { layout } from "./pages.ts";
import { PageQuery } from "./pagination.ts";
import { readConfig, configFile, getBlockedTerms } from "../dispatch/settings.ts";
import { atomic, json } from "../stations/station-store.ts";
import { blockedTermsEditor } from "./blocked-terms.ts";
import { fail } from "../ops/errors.ts";
import { CLERK_COPY } from "./clerk-copy.ts";

type Choice = { value: string; label: string; description: string };

function settingChoice(name: string, label: string, current: string, choices: Choice[], disabledDescription?: string, disabled = false) {
  const descriptions = Object.fromEntries(choices.map((choice) => [choice.value, choice.description]));
  if (disabledDescription) descriptions.disabled = disabledDescription;
  const selected = choices.find((choice) => choice.value === current) ?? choices[0]!;
  return `<div class="setting-field"><label>${esc(label)}<select name="${esc(name)}" data-setting-choice data-descriptions="${attrJson(descriptions)}"${disabled ? " disabled" : ""}>
    ${choices.map((choice) => `<option value="${esc(choice.value)}"${choice.value === selected.value ? " selected" : ""}>${esc(choice.label)}</option>`).join("")}
  </select></label><small class="setting-description" data-setting-description>${esc(disabled ? disabledDescription : selected.description)}</small></div>`;
}

const binary = (on: string, off: string): Choice[] => [
  { value: "on", label: "On", description: on },
  { value: "off", label: "Off", description: off },
];

export function dispatchSettingsPage(current: DispatchGate, pages: PageQuery,
  continuity: { gate: ContinuityGate }, clerkCard: string) {
  const config = readConfig();
  const topicsOn = config.activity?.topics !== "off";
  const backgroundOn = config.activity?.background !== "off";
  const dispatch = `<section class="card editor"><div class="section-heading"><h2>Dispatch checks</h2><span class="badge">${current === "enforce" ? "On" : "Off"}</span></div>
    <form method="post" action="/api/op" data-op="dispatch_settings" data-success="reload" class="settings-row">
    ${settingChoice("gate", "Mode", current, [
      { value: "enforce", label: "On", description: CLERK_COPY.dispatch.on },
      { value: "off", label: "Off", description: CLERK_COPY.dispatch.off },
    ])}<button type="submit">Save</button></form></section>`;
  const continuityCard = `<section class="card editor"><div class="section-heading"><h2>Continuity</h2><span class="badge">${continuity.gate === "on" ? "On" : "Off"}</span></div>
    <form method="post" action="/api/op" data-op="continuity_settings" data-success="reload" class="settings-row">
    ${settingChoice("gate", "Mode", continuity.gate, binary(CLERK_COPY.continuity.on, CLERK_COPY.continuity.off))}<button type="submit">Save</button></form></section>`;
  const activity = `<section class="card editor"><div class="section-heading"><h2>Activity &amp; Topics</h2><span class="badge">${topicsOn ? "On" : "Off"}</span></div>
    <form method="post" action="/api/op" data-op="activity_settings" data-success="reload" class="settings-row" data-activity-settings>
    ${settingChoice("topics", "Topics", topicsOn ? "on" : "off", binary(CLERK_COPY.topics.on, CLERK_COPY.topics.off))}
    ${settingChoice("background", "Background Topics", backgroundOn ? "on" : "off", binary(CLERK_COPY.topics.backgroundOn, CLERK_COPY.topics.backgroundOff), CLERK_COPY.topics.backgroundDisabled, !topicsOn)}
    <button type="submit">Save</button></form></section>`;
  const blockedTerms = `<section class="card editor"><form method="post" action="/api/op" data-op="blocked_terms_settings" data-success="reload">
    ${blockedTermsEditor({ terms: getBlockedTerms(), pages, pageKey: "global_blocked_terms_page", title: "Blocked Terms", anchor: "global-blocked-terms",
      description: "Block matching master tool-call input everywhere. Station rules add their own terms. Ask JaXon is exempt. Changes apply immediately after saving." })}
    <button type="submit">Save blocked terms</button></form></section>`;
  return layout("Settings", `<header class="page-heading"><div><h1>Settings</h1><p>${esc(CLERK_COPY.intro)}</p></div></header>
    <nav class="view-nav" aria-label="Settings sections"><a href="/settings" aria-current="page">Clerk</a></nav>
    <div class="settings-page">${clerkCard}${dispatch}${continuityCard}${activity}${blockedTerms}</div>`, "settings");
}

export function setActivitySettings(params: any) {
  const { topics } = params ?? {};
  if (!["on", "off"].includes(topics)) fail("INVALID_ARGUMENT", "activity");
  const config = readConfig();
  const previousBackground = config.activity?.background === "off" ? "off" : "auto";
  const background = params?.background === undefined ? previousBackground : params.background === "on" ? "auto" : params.background === "off" ? "off" : undefined;
  if (!background) fail("INVALID_ARGUMENT", "activity");
  const { topic_language: _legacyLanguage, ...current } = config.activity ?? {};
  const activity = { ...current, topics: topics === "on" ? "auto" : "off", background };
  atomic(configFile, json({ ...config, activity }));
  return { activity: { topics: activity.topics, background } };
}
