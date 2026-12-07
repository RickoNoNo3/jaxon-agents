import { isIP } from "node:net";

const hostname = /^(?=.{1,254}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)*[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.?$/i;

/** Select a Streamable HTTP MCP service by protocol, host and explicit port. */
export function mcpBackendUrl(value: string): URL | undefined {
  if (/\s/u.test(value)) return;
  const match = /^(?:(https?):\/\/)?(\[[0-9a-f:.]+\]|[a-z\d.-]+):([0-9]{1,5})$/i.exec(value);
  if (!match) return;
  const [, scheme, address, port] = match;
  if (Number(port) < 1 || Number(port) > 65_535) return;
  const ipv6 = address.startsWith("[") && address.endsWith("]");
  if (ipv6 ? isIP(address.slice(1, -1)) !== 6 : isIP(address) !== 4 && (!hostname.test(address) || /^[\d.]+$/.test(address)))
    return;
  try {
    return new URL(`${scheme ?? "http"}://${address}:${port}/mcp`);
  } catch { return undefined; }
}
