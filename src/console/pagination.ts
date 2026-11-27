import { pageWindow, type PageRequest, type PageWindow } from "../pagination.ts";
import { esc } from "./util.ts";

export const PAGE_SIZE = 10;

/** One query key per collection, so independent lists and active filters survive navigation. */
export class PageQuery {
  private readonly params: URLSearchParams;

  constructor(params = new URLSearchParams()) {
    this.params = params;
  }

  href(changes: Record<string, string | null>, anchor = "") {
    const params = new URLSearchParams(this.params);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === "") params.delete(key);
      else params.set(key, value);
    }
    return `?${params}${anchor ? `#${encodeURIComponent(anchor)}` : ""}`;
  }

  request(key: string, size = PAGE_SIZE): PageRequest {
    const value = this.params.get(key) ?? "";
    const number = /^\d+$/.test(value) ? Math.min(Number(value), Number.MAX_SAFE_INTEGER) : 1;
    return { number, size };
  }

  controls(window: PageWindow, key: string, label: string, anchor = "", href?: (page: number) => string) {
    const { number, pages, start, end, total } = window;
    const range = total ? `${start + 1}–${end} of ${total}` : "0 items";
    const link = (page: number, text: string, rel = "", name = "") =>
      `<a href="${esc(href?.(page) ?? this.href({ [key]: page === 1 ? null : String(page) }, anchor))}"${rel ? ` rel="${rel}"` : ""}${name ? ` aria-label="${name}"` : ""}>${text}</a>`;
    const numbers = [...new Set([1, ...[number - 1, number, number + 1].filter(n => n > 0 && n <= pages), pages])].sort((a, b) => a - b);
    return `<nav class="pagination" aria-label="${esc(label)} pagination"><span class="pagination-range">${range}</span>${pages > 1 ? `<div class="pagination-links">
      ${number > 1 ? link(number - 1, "Previous", "prev") : '<span aria-disabled="true">Previous</span>'}
      ${numbers.map((n, i) => `${i > 0 && n > numbers[i - 1]! + 1 ? '<span class="pagination-gap" aria-hidden="true">…</span>' : ""}${n === number ? `<span aria-current="page" aria-label="Page ${n}">${n}</span>` : link(n, String(n), "", `Page ${n}`)}`).join("")}
      ${number < pages ? link(number + 1, "Next", "next") : '<span aria-disabled="true">Next</span>'}</div>` : ""}</nav>`;
  }

  list<T>(key: string, label: string, rows: readonly T[], render: (rows: T[]) => string, anchor = "", size = PAGE_SIZE, href?: (page: number) => string) {
    const page = pageWindow(rows.length, this.request(key, size));
    return render(rows.slice(page.start, page.end)) + this.controls(page, key, label, anchor, href);
  }
}