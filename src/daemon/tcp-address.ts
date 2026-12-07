import { BlockList, isIP } from "node:net";

type Address = { host: string; port: number; family: 0 | 4 | 6 };
const hostname = /^(?=.{1,254}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.?$/i;

export function backendAddress(value: string): Address | undefined {
  if (value.trim() !== value) return;
  const match = /^(?:\[([^\]]+)\]|([^:]+)):([0-9]{1,5})$/.exec(value);
  if (!match) return;
  const [, bracketed, plain, portText] = match;
  const host = bracketed ?? plain;
  if (host.includes("%")) return;
  const port = Number(portText);
  const family = isIP(host) as Address["family"];
  if (port < 1 || port > 65_535) return;
  if (bracketed ? family !== 6 : family !== 4 && (!hostname.test(host) || /^[\d.]+$/.test(host))) return;
  return { host, port, family };
}

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");

function numberIPv6(host: string) {
  // URL IPv6 serialization expands embedded dotted IPv4 into ordinary hex groups.
  const canonical = new URL(`http://[${host}]/`).hostname.slice(1, -1);
  const [left, right] = canonical.split("::");
  const head = left ? left.split(":") : [];
  const tail = right ? right.split(":") : [];
  const words = right === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
  return words.reduce((address, word) => (address << 16n) | BigInt(`0x${word}`), 0n);
}

export function backendNetworks(cidrs: readonly string[]) {
  const seen = new Set<string>();
  const allowed = new BlockList();
  const ranges = { 4: [] as Array<[bigint, bigint]>, 6: [] as Array<[bigint, bigint]> };
  for (const cidr of cidrs) {
    if (cidr.trim() !== cidr) return;
    const match = /^([^/]+)\/([1-9]\d{0,2})$/.exec(cidr);
    if (!match) return;
    const [, host, mask] = match;
    const family = isIP(host) as 0 | 4 | 6;
    const prefix = Number(mask);
    const bits = family === 4 ? 32 : 128;
    if (!family || prefix > bits || host.includes("%")) return;
    const start = family === 6 ? numberIPv6(host) :
      BigInt(host.split(".").reduce((sum, part) => sum * 256 + Number(part), 0));
    const length = 1n << BigInt(bits - prefix);
    if (start % length !== 0n || family === 6 && start >> 32n === 0xffffn) return;
    const key = `${family}:${start}/${prefix}`;
    if (seen.has(key)) return;
    seen.add(key);
    ranges[family].push([start, start + length]);
    allowed.addSubnet(host, prefix, family === 4 ? "ipv4" : "ipv6");
  }
  for (const family of [4, 6] as const) {
    let end = 0n;
    for (const [start, next] of ranges[family].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      if (start > end) break;
      if (next > end) end = next;
    }
    if (end === 1n << (family === 4 ? 32n : 128n)) return;
  }
  return (host: string) => {
    const family = isIP(host);
    if (!family || host.includes("%")) return false;
    const type = family === 4 ? "ipv4" : "ipv6";
    return loopback.check(host, type) || allowed.check(host, type);
  };
}
