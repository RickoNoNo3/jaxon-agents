const add = (a: any, b: any): any => {
  for (const [k, v] of Object.entries(b ?? {})) {
    if (typeof v === "number") a[k] = (a[k] ?? 0) + v;
    else if (v && typeof v === "object") a[k] = add(a[k] ?? {}, v);
  }
  return a;
};

/** All four native usage entry kinds, including abandoned branches, deduplicated across sessions. */
export function sumUsage(entries: any[]) {
  const seen = new Set<string>();
  const total: any = {};
  let unreported = false;
  let unpriced = false;
  for (const e of entries) {
    const m = e.message;
    const isAssistant = e.type === "message" && m?.role === "assistant";
    const u = isAssistant ? m.usage
      : e.type === "message" && m?.role === "toolResult" ? (m.usage ?? m.details?.usage)
      : ["usage", "compaction", "branch_summary"].includes(e.type) ? e.usage : undefined;
    if (isAssistant && !u) unreported = true;
    if (!u) continue;
    const key = m?.responseId ?? u.responseId ?? `${e._sid}:${e.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (typeof u.cost?.total !== "number") unpriced = true;
    add(total, u);
  }
  return {
    ...total,
    usage_status: unreported ? "partial_or_unreported" : "complete",
    pricing_status: unpriced ? "unknown_rate" : "known",
    estimated_cost_usd: unpriced ? null : total.cost?.total ?? 0,
  };
}
