const syntax = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function parseVersion(value: unknown) {
  const match = typeof value === "string" && value.length <= 100 ? syntax.exec(value) : null;
  if (!match) throw new Error("Invalid semver");
  const pre = match[4]?.split(".") ?? [];
  if (pre.some(id => /^0\d+$/.test(id))) throw new Error("Invalid semver prerelease");
  return { core: match.slice(1, 4).map(n => BigInt(n)), pre };
}

export function appVersion(value: unknown): string {
  const { pre } = parseVersion(value);
  if (pre.length && (pre.length !== 2 || !/^[a-zA-Z][0-9a-zA-Z-]*$/.test(pre[0]) || !/^\d+$/.test(pre[1])))
    throw new Error("Expected an application version x.y.z[-preid.n]");
  return value as string;
}

export function compare(a: string, b: string) {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] < y.core[i] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return Number(!x.pre.length) - Number(!y.pre.length);
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === q) continue;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn !== qn) return pn ? -1 : 1;
    return pn ? BigInt(p) < BigInt(q) ? -1 : 1 : p < q ? -1 : 1;
  }
  return x.pre.length - y.pre.length;
}

export const isPre = (version: string) => parseVersion(version).pre.length > 0;

export function boundedRange(range: string, target: string) {
  if (!range || range.length > 1024) throw new Error("Invalid comparator range");
  const groups = range.split("||").map(branch => branch.trim().split(/ +/).map(word => {
    const m = /^(>=|<=|=|<|>)(.+)$/.exec(word);
    if (!m) throw new Error("Expected an explicit comparator");
    parseVersion(m[2]);
    return { op: m[1], version: m[2] };
  }));
  const matches = (value: string) => groups.some(group => group.every(({ op, version }) => {
    const n = compare(value, version);
    return op === "=" ? n === 0 : op === ">=" ? n >= 0 : op === "<=" ? n <= 0 : op === ">" ? n > 0 : n < 0;
  }));
  for (const group of groups) if (!group.some(({ op, version }) => ["<", "<=", "="].includes(op) && compare(version, target) <= 0))
    throw new Error("Every comparator branch needs an upper bound at or below its target");
  if (matches(target)) throw new Error("Upgrade range matches its own target");
  return matches;
}
