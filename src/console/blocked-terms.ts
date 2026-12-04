import { pageWindow, type PageWindow } from "../pagination.ts";
import { PAGE_SIZE, PageQuery } from "./pagination.ts";
import { esc } from "./util.ts";

interface BlockedTermsEditorOptions {
  terms?: readonly string[];
  pages: PageQuery;
  pageKey: string;
  title: "Blocked Terms" | "Blocked Terms (Global)" | "Blocked Terms (Station)";
  description: string;
  anchor: string;
}

function pagination(window: PageWindow, label: string) {
  const { number, pages, start, end, total } = window;
  const range = total ? `${start + 1}–${end} of ${total}` : "0 items";
  const button = (page: number, text: string, name = "") =>
    `<button type="button" class="secondary" data-blocked-terms-page="${page}"${name ? ` aria-label="${esc(name)}"` : ""}>${esc(text)}</button>`;
  const numbers = [...new Set([1, ...[number - 1, number, number + 1].filter(n => n > 0 && n <= pages), pages])].sort((a, b) => a - b);
  return `<nav class="pagination" aria-label="${esc(label)} pagination" data-blocked-terms-pagination><span class="pagination-range">${range}</span>${pages > 1 ? `<div class="pagination-links">
    ${number > 1 ? button(number - 1, "Previous") : '<span aria-disabled="true">Previous</span>'}
    ${numbers.map((n, i) => `${i > 0 && n > numbers[i - 1]! + 1 ? '<span class="pagination-gap" aria-hidden="true">…</span>' : ""}${n === number ? `<span aria-current="page" aria-label="Page ${n}">${n}</span>` : button(n, String(n), `Page ${n}`)}`).join("")}
    ${number < pages ? button(number + 1, "Next") : '<span aria-disabled="true">Next</span>'}</div>` : ""}</nav>`;
}

/** Shared editor for global and Station policies. The hidden JSON value is submitted only on Save. */
export function blockedTermsEditor({ terms = [], pages, pageKey, title, description, anchor }: BlockedTermsEditorOptions) {
  const values = terms.filter((term): term is string => typeof term === "string");
  const window = pageWindow(values.length, pages.request(pageKey));
  const rows = values.slice(window.start, window.end);
  return `<fieldset class="blocked-terms-editor" id="${esc(anchor)}" data-blocked-terms data-page="${window.number}" data-page-size="${PAGE_SIZE}">
    <legend>${esc(title)}</legend><p class="muted">${esc(description)}</p>
    <input type="hidden" name="blocked_terms" value="${esc(JSON.stringify(values))}" data-json data-keep-empty data-blocked-terms-value>
    <div class="settings-row blocked-term-add"><label>Add blocked term<input type="text" autocomplete="off" spellcheck="false" data-blocked-term-input placeholder="Enter a word or phrase"></label><button type="button" class="secondary" data-blocked-term-add>Add</button></div>
    <p class="blocked-term-status" role="status" aria-live="polite" data-blocked-terms-status></p>
    <ul class="asset-list blocked-term-list" data-blocked-term-list>${rows.map((term, offset) => {
      const index = window.start + offset;
      return `<li><code>${esc(term)}</code><button type="button" class="secondary" data-blocked-term-remove="${index}" aria-label="Remove ${esc(term)}">Remove</button></li>`;
    }).join("")}</ul>
    <p class="empty" data-blocked-terms-empty${values.length ? " hidden" : ""}>No blocked terms configured.</p>
    ${pagination(window, title)}
  </fieldset>`;
}
