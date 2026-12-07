import { isIP } from "node:net";

const hostname = /^(?=.{1,254}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)*[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.?$/i;

/** The short form names an HTTP MCP service; a URL can select its exact endpoint. */
export function mcpBackendUrl(value: string): URL | undefined {
  if (!value || /[\s\\?#]/u.test(value)) return;
  const match = /^(?:(https?):\/\/)?(\[[^\]]+\]|[^/:]+)(?::([0-9]{1,5}))?(\/.*)?$/i.exec(value);
  if (!match) return;
  const [, scheme, address, port, path] = match;
  if (!scheme && (!port || path)) return;
  if (port && (Number(port) < 1 || Number(port) > 65_535)) return;
  const ipv6 = address.startsWith("[") && address.endsWith("]");
  if (ipv6 ? isIP(address.slice(1, -1)) !== 6 : isIP(address) !== 4 && (!hostname.test(address) || /^[\d.]+$/.test(address)))
    return;
  try {
    const url = new URL(`${scheme ?? "http"}://${address}${port ? `:${port}` : ""}${path ?? "/"}`);
    if (url.pathname === "/") url.pathname = "/mcp";
    if (/^\/api\/op\/?$/.test(decodeURIComponent(url.pathname))) return;
    return url;
  } catch { return undefined; }
}
