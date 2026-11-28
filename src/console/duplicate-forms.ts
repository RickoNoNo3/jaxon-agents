import { esc } from "./util.ts";

export interface DuplicateDialogOptions {
  kind: "agent" | "station" | "session";
  operation: "agent_duplicate" | "station_duplicate" | "session_duplicate";
  source: string;
  redirect: string;
  primaryFields: string;
  moreOptions?: string;
  open?: boolean;
}

/** Shared console component for all three duplicate entry points (§23.5). */
export function duplicateDialog(options: DuplicateDialogOptions) {
  const { kind, operation, source, redirect, primaryFields, moreOptions = "", open = false } = options;
  const title = `Duplicate ${kind}`;
  return `<details class="drawer duplicate-dialog" id="duplicate-${kind}"${open ? " open" : ""}><summary>${title}</summary>
<section class="card editor"><form method="post" action="/api/op" data-op="${operation}" data-redirect="${esc(redirect)}" class="grid-form">
<input type="hidden" name="source" value="${esc(source)}">${primaryFields}
${moreOptions ? `<details class="form-advanced"><summary>More options</summary>${moreOptions}</details>` : ""}
<button type="submit">${title}</button></form></section></details>`;
}

export function duplicatedFromTag(value: any, href?: string) {
  if (!value) return "";
  const text = value.session_id ? `fork of ${value.session_id}` : value.station_id ? `copy of ${value.station_id} · ${value.revision}` : `copy of ${value.name} · ${value.revision}`;
  const body = `<small class="duplicate-origin">Duplicate: ${esc(text)}</small>`;
  return href ? `<a href="${esc(href)}">${body}</a>` : body;
}
