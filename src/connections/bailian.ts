import * as fs from "node:fs";
import { fail } from "../ops/errors.ts";

export const BAILIAN = "aliyunbailian";
export const BAILIAN_MODELS = ["qwen-plus", "qwen-turbo", "qwen-max"] as const;
export const BAILIAN_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";

function base(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw new Error("Invalid Bailian HTTPS endpoint");
  return url;
}

export function bailianEndpoint(input: { protocol?: string; baseUrl?: string; modelId?: string }, previous?: {
  base_url?: string; model_id?: string;
}) {
  if (input.protocol && input.protocol !== "openai")
    return fail("INVALID_CUSTOM_ENDPOINT", "Bailian uses the OpenAI-compatible chat protocol");
  const base_url = input.baseUrl?.trim() || previous?.base_url || BAILIAN_BASE_URL;
  try { base(base_url); }
  catch { return fail("INVALID_CUSTOM_ENDPOINT", "Bailian requires an HTTPS base URL without credentials, query or fragment"); }
  return { protocol: "openai" as const, base_url, model_id: input.modelId?.trim() || previous?.model_id || BAILIAN_MODELS[0] };
}

type Failure = "authentication_scope" | "quota" | "network" | "model_not_found" | "invalid_endpoint" | "invalid_request";
type Result = { ok: true } | { ok: false; reason: Failure };

function key(authFile: string): string | undefined {
  try {
    const auth = JSON.parse(fs.readFileSync(authFile, "utf8"))?.[BAILIAN];
    if (auth?.type === "api_key" && typeof auth.key === "string" && auth.key.trim()) return auth.key;
  } catch { /* Expose a classification rather than credential or filesystem contents. */ }
}

function endpoint(baseUrl: string, resource: string) {
  const url = base(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${resource}`;
  return url;
}

async function json(response: Response, limit = 128 * 1024): Promise<any> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > limit) return;
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { return undefined; }
  finally { await reader.cancel().catch(() => {}); }
}

export async function probeBailian(authFile: string, baseUrl: string, model: string, timeout: number): Promise<Result> {
  const credential = key(authFile);
  if (!credential) return { ok: false, reason: "authentication_scope" };
  let url: URL;
  try { url = endpoint(baseUrl, "chat/completions"); }
  catch { return { ok: false, reason: "invalid_endpoint" }; }
  try {
    const response = await fetch(url, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(timeout),
      headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 1, stream: false }),
    });
    const data = await json(response);
    if (response.ok) return Array.isArray(data?.choices) && data.choices.length
      ? { ok: true } : { ok: false, reason: "invalid_endpoint" };
    if (response.status === 401 || response.status === 403) return { ok: false, reason: "authentication_scope" };
    const code = String(data?.error?.code ?? data?.code ?? "");
    if (/quota|throttl|rate.?limit|arrear|insufficient/i.test(code) || [402, 429].includes(response.status))
      return { ok: false, reason: "quota" };
    if (/model.*(?:not.?found|not.?exist|unsupported)|(?:not.?found|not.?exist).*model/i.test(code))
      return { ok: false, reason: "model_not_found" };
    if (response.status === 404 || response.status === 405 || response.status >= 300 && response.status < 400)
      return { ok: false, reason: "invalid_endpoint" };
    return { ok: false, reason: response.status >= 500 ? "network" : "invalid_request" };
  } catch { return { ok: false, reason: "network" }; }
}

export async function bailianModels(authFile: string, baseUrl: string, verifiedModel: string): Promise<string[] | undefined> {
  const credential = key(authFile);
  if (!credential) return;
  try {
    const response = await fetch(endpoint(baseUrl, "models"), {
      redirect: "manual", signal: AbortSignal.timeout(3000), headers: { authorization: `Bearer ${credential}` },
    });
    if (!response.ok) { await response.body?.cancel(); return; }
    const data = await json(response);
    if (!Array.isArray(data?.data)) return;
    const models = data.data.filter((item: any) => item?.id === verifiedModel || item?.type === "chat" ||
      /^qwen-(?:plus|turbo|max|long|flash)(?:[-:]|$)/.test(item?.id ?? ""))
      .map((item: any) => item?.id)
      .filter((id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(id));
    if (models.length) return [...new Set<string>(models)].slice(0, 256);
  } catch { /* Model discovery is optional and does not determine connection health. */ }
}
