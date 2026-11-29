import * as fs from "node:fs";
import * as path from "node:path";

// Transport SDKs require a non-empty key even for a server that needs no credentials.
export const LOOPBACK_SDK_PLACEHOLDER = "jaxon-loopback";

const hasAuthHeader = (headers: unknown) => headers != null && Object.keys(headers).some(
  (name) => /^(authorization|proxy-authorization|x-api-key|api-key|x-goog-api-key|cookie)$/i.test(name),
);

/** An explicit loopback endpoint that does not declare credentials. */
export function isLocalModelEndpoint(endpoint: any, model: string): boolean {
  try {
    if (!endpoint || (endpoint.apiKey && endpoint.apiKey !== LOOPBACK_SDK_PLACEHOLDER) ||
        endpoint.oauth || endpoint.authHeader || hasAuthHeader(endpoint.headers)) return false;
    const selected = Array.isArray(endpoint.models) ? endpoint.models.find((entry: any) => entry?.id === model) : undefined;
    if (hasAuthHeader(selected?.headers) || hasAuthHeader(endpoint.modelOverrides?.[model]?.headers)) return false;
    const url = new URL(selected?.baseUrl ?? endpoint.baseUrl);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password &&
      (url.hostname === "localhost" || url.hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(url.hostname));
  } catch {
    return false;
  }
}

export function hasLocalModelEndpoint(dir: string, provider: string, model: string): boolean {
  try {
    const { providers } = JSON.parse(fs.readFileSync(path.join(dir, "models.json"), "utf8"));
    return Boolean(providers && Object.hasOwn(providers, provider) && isLocalModelEndpoint(providers[provider], model));
  } catch {
    return false;
  }
}
