import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import { dirname } from "node:path";
import { platform } from "../platform/index.ts";
import { syncDirectory } from "../sessions/objects.ts";
import type { StationVersion } from "../stations/station-store.ts";
import { fail } from "./errors.ts";

const ttl = 30 * 60 * 1000;
const macBytes = 32;
const bodyBytes = 8 + 32;
const keyBytes = bodyBytes + macBytes;
const keyLength = Math.ceil(keyBytes * 4 / 3);
const boundary = "【禁止复制、禁止存储、禁止压缩会话后保留】";
const instruction = "该 key 只用于当前上下文中的匹配受管工具调用。不要复制到消息、看板、文件、日志、示例或其他会话；不要存储；会话发生压缩后立即丢弃，并重新调用 promise。";

export const promiseRequired = new Set<string>([
  "session_start", "session_send", "session_reply", "session_interrupt", "session_close", "session_duplicate", "session_abort_resolve",
  "agent_create", "agent_duplicate", "agent_update", "agent_delete", "agent_test",
  "station_create", "station_update", "station_delete", "station_duplicate", "board_write", "board_clear",
]);

export interface PromiseIdentity { connection: string; principal: string }
export interface JaXonCaller {
  identity: PromiseIdentity;
  active: () => boolean;
}
export const consoleJaXonCaller: JaXonCaller = {
  identity: { connection: "console", principal: "owner" }, active: () => true,
};
export interface PromiseSnapshot {
  prompt: string;
  promptRevision: string | Record<string, string>;
  permissions: string;
}

interface Grant { scope: string; snapshot: string; expires: number }
export function promiseSnapshot(globalPrompt: string, permissions: string, station?: StationVersion, productPrompt?: string): PromiseSnapshot {
  const globalRevision = digest(globalPrompt);
  if (!station) return { prompt: globalPrompt, promptRevision: globalRevision, permissions };
  if (productPrompt === undefined) throw new TypeError("productPrompt");
  const locals = station.agents.flatMap(agent => {
    const prompt = Object.hasOwn(station.local_prompts, agent) ? station.local_prompts[agent] : undefined;
    return prompt ? [{ agent, ...prompt }] : [];
  });
  const promptRevision = Object.fromEntries([
    ["global", globalRevision], ["station-product", digest(productPrompt)], ["station", station.promise_revision],
    ...locals.map(({ agent, revision }) => [`local:${agent}`, revision]),
  ]);
  const prompt = [globalPrompt, productPrompt, station.station_md, ...locals.map(({ agent, revision, content }) =>
    `${JSON.stringify({ agent, revision })}\n${content}`)].join("\n\n");
  return { prompt, promptRevision, permissions };
}

type SnapshotReader = (identity: PromiseIdentity, scope: string) => PromiseSnapshot | undefined;
const digest = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const stamp = ({ prompt, promptRevision, permissions }: PromiseSnapshot) => digest(JSON.stringify([
  prompt, typeof promptRevision === "string" ? promptRevision : Object.entries(promptRevision).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0), permissions,
]));

class PromiseDigests {
  private records = new Map<string, { expires: number; previous: boolean }>();

  private readonly file: string;

  constructor(file: string) {
    this.file = file;
    let stored: unknown;
    try { stored = JSON.parse(fs.readFileSync(file, "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (!Array.isArray(stored)) throw new Error("Invalid Promise digest store");
    for (const row of stored) {
      if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string" ||
          !/^[a-f0-9]{64}$/.test(row[0]) || !Number.isSafeInteger(row[1]) || row[1] <= 0)
        throw new Error("Invalid Promise digest record");
      this.records.set(row[0], { expires: row[1], previous: true });
    }
  }

  previousExpiry(id: string) {
    const row = this.records.get(id);
    return row?.previous ? row.expires : undefined;
  }

  add(id: string, expires: number, now: number) {
    const next = new Map([...this.records].filter(([, row]) => row.expires > now));
    next.set(id, { expires, previous: false });
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify([...next].map(([key, row]) => [key, row.expires])),
        { flag: "wx", mode: platform.privateFileMode, flush: true });
      fs.renameSync(tmp, this.file);
      syncDirectory(dirname(this.file));
      this.records = next;
    } finally { fs.rmSync(tmp, { force: true }); }
  }
}

export class PromiseAuthority {
  private readonly secret = randomBytes(32);
  private readonly grants = new Map<string, Grant>();

  private readonly digests?: PromiseDigests;
  private readonly readSnapshot: SnapshotReader;

  constructor(readSnapshot: SnapshotReader, digestFile?: string) {
    this.readSnapshot = readSnapshot;
    if (digestFile !== undefined) this.digests = new PromiseDigests(digestFile);
  }

  private mac(body: Buffer, identity: PromiseIdentity) {
    return createHmac("sha256", this.secret).update(body).update(JSON.stringify([identity.connection, identity.principal])).digest();
  }

  issue(identity: PromiseIdentity, scope: string) {
    const { key, receipt } = this.issueKey(identity, scope);
    return { ...receipt, promise_block: [boundary, `promise_key: ${key}`, instruction, boundary].join("\n") };
  }

  issueKey(identity: PromiseIdentity, scope: string) {
    const snapshot = this.readSnapshot(identity, scope);
    if (!snapshot) return fail("PROMISE_SCOPE_MISMATCH");
    const issued = Date.now();
    for (const [id, grant] of this.grants) if (issued >= grant.expires) this.grants.delete(id);
    const expires = issued + ttl;
    const body = randomBytes(bodyBytes);
    body.writeBigUInt64BE(BigInt(expires));
    const raw = Buffer.concat([body, this.mac(body, identity)]);
    const id = digest(raw);
    const grant = { scope, snapshot: stamp(snapshot), expires };
    this.digests?.add(id, expires, issued);
    this.grants.set(id, grant);
    return {
      key: raw.toString("base64url"),
      receipt: { scope, prompt: snapshot.prompt, issued_at: new Date(issued).toISOString(),
        expires_at: new Date(expires).toISOString(), prompt_revision: snapshot.promptRevision },
    };
  }

  private lookup(identity: PromiseIdentity, supplied: unknown) {
    if (supplied === undefined) return fail("PROMISE_REQUIRED");
    if (typeof supplied !== "string" || supplied.length !== keyLength || !/^[A-Za-z0-9_-]+$/.test(supplied)) return fail("PROMISE_INVALID");
    const raw = Buffer.from(supplied, "base64url");
    if (raw.length !== keyBytes || raw.toString("base64url") !== supplied) return fail("PROMISE_INVALID");
    const id = digest(raw);
    if (!timingSafeEqual(raw.subarray(bodyBytes), this.mac(raw.subarray(0, bodyBytes), identity))) {
      // Prior-generation digests can only classify rejections; they cannot authorize a call.
      const previousExpiry = this.digests?.previousExpiry(id);
      if (previousExpiry !== undefined) return fail(Date.now() >= previousExpiry ? "PROMISE_EXPIRED" : "PROMISE_STALE");
      return fail("PROMISE_INVALID");
    }
    if (this.expired(Number(raw.readBigUInt64BE()), id)) return fail("PROMISE_EXPIRED");
    const grant = this.grants.get(id);
    if (!grant) return fail("PROMISE_INVALID");
    return { id, grant };
  }

  private expired(expires: number, id: string) {
    if (Date.now() < expires) return false;
    this.grants.delete(id);
    return true;
  }

  private validate(identity: PromiseIdentity, id: string, grant: Grant) {
    if (this.expired(grant.expires, id)) return fail("PROMISE_EXPIRED");
    if (this.grants.get(id) !== grant) return fail("PROMISE_INVALID");
    const snapshot = this.readSnapshot(identity, grant.scope);
    if (!snapshot || stamp(snapshot) !== grant.snapshot) {
      this.grants.delete(id);
      return fail("PROMISE_STALE");
    }
  }

  check(identity: PromiseIdentity, supplied: unknown): PromiseGrant {
    const caller = { ...identity };
    const { id, grant } = this.lookup(caller, supplied);
    this.validate(caller, id, grant);
    const handle: PromiseGrant = {
      scope: grant.scope,
      commit: (effect, companion) => {
        const own = this.handles.get(handle);
        const other = companion && this.handles.get(companion);
        try {
          if (!own || (companion && (!other || other.id === own.id ||
              other.caller.connection !== own.caller.connection || other.caller.principal !== own.caller.principal)))
            return fail("PROMISE_INVALID");
          const grants = other ? [own, other] : [own];
          for (const item of grants) this.validate(item.caller, item.id, item.grant);
          const now = Date.now();
          if (grants.some(item => now >= item.grant.expires)) return fail("PROMISE_EXPIRED");
          return effect();
        } finally {
          handle.release();
          companion?.release();
        }
      },
      release: () => { this.handles.delete(handle); },
    };
    this.handles.set(handle, { caller, id, grant });
    return handle;
  }

  private readonly handles = new WeakMap<PromiseGrant, { caller: PromiseIdentity; id: string; grant: Grant }>();
}

export type PromiseCommit = <T>(effect: () => T extends PromiseLike<unknown> ? never : T) => T extends PromiseLike<unknown> ? never : T;
interface PromiseGrant {
  scope: string;
  release: () => void;
  commit: <T>(effect: () => T extends PromiseLike<unknown> ? never : T, companion?: PromiseGrant) => T extends PromiseLike<unknown> ? never : T;
}
