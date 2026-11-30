import { publicDispatchText } from "../dispatch/presentation.ts";

export { STATE } from "../agents/directory-store.ts";

export const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c]!));

export const json = (value: unknown) => esc(JSON.stringify(value ?? null, null, 2));
export const attrJson = (value: unknown) => esc(JSON.stringify(value ?? {}));
export const formatTime = (value: unknown) => {
  const n = typeof value === "number" ? value : Date.parse(String(value ?? ""));
  return Number.isFinite(n) && n > 0 ? new Date(n).toLocaleString() : "—";
};
export const list = <T = any>(value: unknown): T[] => Array.isArray(value) ? value as T[] : [];

const SENSITIVE = new Set([
  "api_key", "apikey", "key", "customkey", "customenv", "access_token", "refresh_token", "id_token", "token",
  "secret", "client_secret", "password", "authorization", "cookie", "set-cookie",
  "auth", "auth_json", "credential", "credentials", "headers", "env", "answer",
]);
const sensitiveKey = (key: string) => SENSITIVE.has(key.toLowerCase().replace(/-/g, "_"));

/** A final output boundary, in addition to the core's own redaction. */
export function sanitize(value: unknown, secrets: string[] = []): any {
  const scrub = (text: string) => {
    let result = publicDispatchText(text);
    for (const secret of secrets) {
      if (secret.length >= 3) result = result.split(secret).join("[redacted]");
    }
    return result;
  };
  const walk = (v: unknown): any => {
    if (typeof v === "string") return scrub(v);
    if (v === null || typeof v === "number" || typeof v === "boolean" || v === undefined) return v;
    if (typeof v === "bigint") return String(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v instanceof Date) return v.toISOString();
    if (typeof v === "object") {
      const output: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(v as Record<string, unknown>)) {
        if (key === "user_mandates") continue;
        output[key] = sensitiveKey(key) ? "[redacted]" : walk(child);
      }
      return output;
    }
    return String(v);
  };
  return walk(value);
}

export function secretValues(operation: string, params: any): string[] {
  const found = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && value.length >= 3) found.add(value);
  };
  const walk = (value: unknown, parent = "") => {
    if (Array.isArray(value)) return value.forEach((v) => walk(v, parent));
    if (!value || typeof value !== "object") {
      if (sensitiveKey(parent)) add(value);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (sensitiveKey(key) || key === "env") {
        if (child && typeof child === "object") Object.values(child).forEach(add);
        else add(child);
      } else walk(child, key);
    }
  };
  walk(params);
  if (operation === "mcp_auth_set") {
    const content = params?.content ?? params?.mcp_auth ?? params?.json;
    add(content);
    if (typeof content === "string") {
      try { walk(JSON.parse(content)); } catch {}
    }
  }
  if (operation === "login_flow_respond") add(params?.answer);
  return [...found];
}

export function errorPage(message: string, status = 500) {
  return { status, body: `<section class="card error"><h1>Operation failed</h1><p>${esc(message)}</p><p><a href="/">Return to dashboard</a></p></section>` };
}

export function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}

export function readinessOf(agent: any) {
  const readiness = agent?.readiness;
  if (typeof readiness === "string") return readiness;
  return readiness?.status ?? readiness?.readiness ?? agent?.status ?? "unknown";
}
