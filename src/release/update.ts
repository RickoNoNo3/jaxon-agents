import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { codeContext, installSelf, readCurrent, readJson, runtimeValid, type ReleaseMarker, type RuntimeMeta } from "../launcher.ts";
import { fail, OpError } from "../ops/errors.ts";
import type { OperationsCore } from "../ops/core.ts";
import { armHandoff, guardHandoff } from "./handoff.ts";
import { installArchive, npmQuery, npmSelector } from "./download.ts";
import { assertRestartable, releaseTier, versionOrder } from "./meta.ts";
import { failures, file, pending, readOptional, releaseFor, releasePath, storeLock, writeAtomic } from "./store.ts";

interface Choice { id: string; allowMajor: boolean; repair: boolean }
interface UpdateRequest { action: "check" | "stage" | "hold" | "resume" | "rollback" | "retry" | "repair"; selector?: string;
  allowMajor?: boolean; allowDowngrade?: boolean; acceptNoRollback?: boolean; node?: string }
const modes = ["auto", "notify", "off"] as const;
type Mode = typeof modes[number];
interface UpdateState {
  state: string; target: string | null; tier: string | null; waiting_on: string[]; blocked_reason: string | null;
  details?: unknown; hold: boolean; last_error: string | null; last_check_at: number | null; latest: string | null;
}
interface Published { version: string; runtime: RuntimeMeta }
const day = 24 * 60 * 60_000;

function runtimeLock(dir: string) {
  const lock = readJson(path.join(dir, "runtime/runtime-lock.json"));
  return JSON.stringify(Object.entries(lock.packages as Record<string, { version?: string; integrity?: string }>)
    .filter(([name]) => /(?:^|\/)node_modules\/(?:@earendil-works\/pi-[^/]+|node-pty|interactive-cli-mcp)$/.test(name))
    .map(([name, p]) => [name, p.version, p.integrity]).sort(([a], [b]) => (a ?? "").localeCompare(b ?? "")));
}

export class UpdateService {
  private readonly name: string;
  private readonly mode: Mode;
  private readonly channel: string;
  private readonly interval: number;
  private readonly ops: OperationsCore;
  private readonly root: string;
  private readonly from: ReleaseMarker;
  private readonly stop: () => never;
  private state: UpdateState;
  private choice: Choice | null;
  private offerNode: string | undefined;
  private work = false;
  private stopped = false;
  private scheduled = false;
  private notifyTimer?: NodeJS.Timeout;
  private offerTimer?: NodeJS.Timeout;
  private offerPath?: string;
  private offerKey?: string;
  private attempts = 0;
  private retryAt = 0;
  private dirty = false;

  constructor(root: string, from: ReleaseMarker, name: string, ops: OperationsCore, stop: () => never) {
    this.root = root;
    this.from = from;
    this.name = name;
    this.ops = ops;
    this.stop = stop;
    let config: { mode?: Mode; channel?: string; check_interval_hours?: number } | undefined;
    let channel = "latest";
    let configError: string | undefined;
    try {
      config = readOptional<{ update?: typeof config }>(path.join(root, "config.json"))?.update;
      if (config?.channel !== undefined && typeof config.channel !== "string") throw new Error("invalid channel");
      channel = npmSelector(config?.channel ?? "latest");
    } catch { configError = "invalid update configuration; registry access is disabled"; }
    const mode = process.env.JAXON_UPDATE ?? config?.mode ?? "auto";
    this.mode = configError || process.env.CI || !modes.includes(mode as Mode) ? "off" : mode as Mode;
    this.channel = channel;
    const hours = config?.check_interval_hours;
    const accelerated = Number(process.env.JAXON_UPDATE_CHECK_INTERVAL_MS);
    this.interval = Number.isInteger(accelerated) && accelerated >= 500 && accelerated <= day ? accelerated :
      typeof hours === "number" && Number.isFinite(hours) && hours > 0 ? Math.min(hours * 3_600_000, 0x7fffffff) : day;
    const saved = readOptional<{ choice?: Choice; hold?: boolean; owner?: string; latest?: string; last_check_at?: number }>(file(root, "update-state.json"));
    this.choice = saved?.owner === from.id && saved.choice && saved.choice.id !== from.id &&
      !failures(root).some(({ value }) => value.release === saved.choice!.id) ? saved.choice : null;
    this.state = { state: this.choice ? "staged" : "idle", target: this.choice?.id ?? null, tier: null, waiting_on: [], blocked_reason: null,
      hold: saved?.hold === true, last_error: configError ?? null, last_check_at: saved?.last_check_at ?? null, latest: saved?.latest ?? null };
    const failure = saved?.choice && failures(root).find(({ value }) => value.release === saved.choice!.id);
    if (failure && !this.choice && saved?.owner === from.id) this.update({ state: "failed", target: failure.value.release, last_error: failure.value.reason });
  }

  start() {
    if (this.mode !== "off") this.notify(Math.min(this.interval, 60_000 + Math.random() * 240_000));
    const poll = setInterval(() => this.schedule(), 1_000);
    poll.unref();
    this.schedule();
  }

  stopTimers() {
    this.stopped = true;
    clearTimeout(this.notifyTimer);
    clearTimeout(this.offerTimer);
  }

  status() {
    const { current } = readCurrent(this.root) ?? {};
    return { mode: "npm", data_root: this.root, release: this.from.id, version: this.from.version, node: this.from.node,
      runtime: this.from.runtime, previous: current?.previous ?? null,
      update: { ...this.state, mode: this.mode, channel: this.channel, waiting_on: this.state.state === "waiting_quiet" ? this.blockers() : this.state.waiting_on } };
  }

  get staged() { return this.choice?.id; }
  get outdated() { return this.choice !== null; }
  private blockers() { return [...this.ops.admission.waiting, ...(this.state.hold ? ["hold"] : [])]; }

  private update(patch: Partial<UpdateState>) {
    this.state = { ...this.state, ...patch };
    this.dirty = true;
  }

  private async persist() {
    if (!this.dirty) return;
    await storeLock(this.root, () => {
      if (!this.dirty) return;
      writeAtomic(file(this.root, "update-state.json"), { ...this.state, mode: this.mode, channel: this.channel, owner: this.from.id, choice: this.choice });
      this.dirty = false;
    });
  }

  nodeChanged() {
    if (!this.choice?.repair && !this.ops.admission.closed)
      this.update({ state: "blocked", blocked_reason: "NODE_RUNTIME_CHANGED", details: { pinned: this.from.node } });
    this.schedule();
  }

  private verify(to: Published & { id?: string }, allowMajor: boolean, allowDowngrade: boolean) {
    if (versionOrder(to.version, this.from.version) < 0 && !allowDowngrade) fail("DOWNGRADE_REFUSED");
    const result = releaseTier(this.from, to);
    if (result.tier === "T3" || result.tier === null || (result.tier === "T2" && !allowMajor)) {
      this.update({ state: "blocked", tier: result.tier, blocked_reason: result.reason, details: "details" in result ? result.details : undefined });
      return fail(result.reason);
    }
    return result.tier;
  }

  private async discover(selector: string): Promise<Published> {
    if (this.mode === "off") return fail("UPDATE_CHECK_FAILED", "registry access is disabled");
    try {
      const result = await npmQuery(["view", `${this.name}@${npmSelector(selector)}`, "version", "jaxon", "--json"], this.root);
      if (!runtimeValid(result?.jaxon?.runtime) || typeof result?.version !== "string" || result.jaxon?.packaged !== true)
        throw new Error("invalid metadata");
      versionOrder(result.version, result.version);
      this.update({ last_check_at: Date.now(), latest: result.version });
      return { version: result.version, runtime: result.jaxon.runtime };
    } catch { return fail("UPDATE_CHECK_FAILED", "registry did not return validated release metadata"); }
  }

  private choose(target: ReleaseMarker, tier: "T0" | "T1" | "T2", allowMajor: boolean, repair = false) {
    this.choice = tier === "T0" ? null : { id: target.id, allowMajor, repair };
    this.retryAt = 0;
    this.update({ state: this.choice ? "staged" : "idle", target: this.choice?.id ?? null, tier,
      blocked_reason: null, waiting_on: [], last_error: null, details: undefined });
    return this.choice?.id ?? target.id;
  }

  private async stage(input: { self: string } | { tarball: string } | { version: string }, allowMajor: boolean, allowDowngrade: boolean, expected?: Published) {
    assertRestartable(this.from.node);
    const done = this.ops.admission.enter("release_install");
    this.update({ state: "staging", blocked_reason: null, last_error: null });
    try {
      const target = await storeLock(this.root, async () => {
        const fromLock = runtimeLock(releasePath(this.root, this.from.id));
        const options = { approve: (to: Published, candidateRoot: string) => {
          if (expected && (to.version !== expected.version || JSON.stringify(to.runtime) !== JSON.stringify(expected.runtime)))
            fail("RELEASE_VERIFY_FAILED", "registry and archive metadata differ");
          this.verify(to, allowMajor, allowDowngrade);
          if (runtimeLock(candidateRoot) !== fromLock) {
            this.update({ state: "blocked", tier: "T3", blocked_reason: "RUNTIME_MAINTENANCE_UNAVAILABLE",
              details: { fields: ["runtime_lock"] } });
            fail("RUNTIME_MAINTENANCE_UNAVAILABLE", "locked Pi or PTY package changed");
          }
        } };
        return "self" in input ? installSelf(this.root, input.self, this.name, options)
          : installArchive(this.root, this.name, input, options);
      });
      if (failures(this.root).some(({ value }) => value.release === target.id && JSON.stringify(value.node) === JSON.stringify(target.node)))
        fail("RELEASE_PREVIOUSLY_FAILED", "use upgrade --retry to retry this release");
      const tier = this.verify(target, allowMajor, allowDowngrade);
      guardHandoff(this.from, target, "from");
      return this.choose(target, tier!, allowMajor);
    } finally { done(); }
  }

  private async run<T>(fn: () => Promise<T>) {
    if (this.work) return fail("UPDATE_BUSY", "another update operation is in progress", { retryable: true });
    const done = this.ops.admission.enter("op:upgrade");
    this.work = true;
    try { return await fn(); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith("NODE_RUNTIME_CHANGED")) this.nodeChanged();
      if (message.startsWith("STATE_SCHEMA_UNSUPPORTED")) this.update({ state: "blocked", blocked_reason: "STATE_SCHEMA_UNSUPPORTED" });
      if (this.state.state !== "blocked") this.update({ state: "failed", last_error: message });
      const code = /^(RELEASE_(?:VERIFY|INSTALL)_FAILED|STATE_SCHEMA_UNSUPPORTED|NODE_RUNTIME_(?:CHANGED|INCOMPATIBLE)|INVALID_UPGRADE_TARGET)(?::|$)/.exec(message)?.[1];
      if (code && !(error instanceof OpError)) throw new OpError(code, message, { retryable: code === "NODE_RUNTIME_CHANGED" });
      throw error;
    } finally {
      try { await this.persist(); }
      finally { this.work = false; done(); this.schedule(); }
    }
  }

  private notify(delay: number, failuresInRow = 0) {
    this.notifyTimer = setTimeout(() => {
      if (this.stopped) return;
      if (this.work || this.choice || this.ops.admission.closed) { this.notify(15_000, failuresInRow); return; }
      void this.run(async () => {
        this.update({ state: "checking" });
        const found = await this.discover(this.channel);
        if (versionOrder(found.version, this.from.version) <= 0 || failures(this.root).some(({ value }) => value.version === found.version)) {
          this.update({ state: "idle", blocked_reason: null, tier: null }); return;
        }
        try { this.verify(found, false, false); } catch (error) { if (error instanceof OpError && this.state.state === "blocked") return; throw error; }
        if (this.mode === "auto") await this.stage({ version: found.version }, false, false, found);
        else this.update({ state: "idle", tier: "T1", blocked_reason: null });
      }).then(() => this.notify(this.interval), () => this.notify(Math.min(day, 60_000 * 2 ** Math.min(failuresInRow, 11)), failuresInRow + 1));
    }, delay).unref();
  }

  offer(input: unknown) {
    if (!input || typeof input !== "object") return;
    const { package: dir, node } = input as { package?: unknown; node?: unknown };
    if (typeof node === "string" && path.isAbsolute(node)) this.offerNode = node;
    if (typeof dir !== "string" || !path.isAbsolute(dir) || this.ops.admission.closed) return;
    let key = dir;
    try {
      const stat = fs.lstatSync(path.join(dir, "package.json"), { throwIfNoEntry: false, bigint: true });
      key = `${dir}:${stat?.ino}:${stat?.mtimeNs}:${stat?.size}`;
    } catch { /* Incomplete installations can be retried. */ }
    if (this.offerKey === key) return;
    if (this.offerTimer) clearTimeout(this.offerTimer);
    this.offerPath = dir;
    this.offerKey = key;
    this.attempts = 0;
    this.tryOffer();
  }

  private tryOffer() {
    if (this.stopped || !this.offerPath) return;
    if (this.work || this.ops.admission.closed) { this.offerTimer = setTimeout(() => this.tryOffer(), 1_000).unref(); return; }
    const dir = this.offerPath;
    void this.run(async () => {
      const context = codeContext(pathToFileURL(path.join(dir, "dist/launcher.js")).href);
      if (context.mode !== "installed" || context.codeRoot !== dir || context.pkg.name !== this.name ||
          versionOrder(context.pkg.version, this.from.version) <= 0 || failures(this.root).some(({ value }) => value.version === context.pkg.version)) return;
      if (this.choice && versionOrder(context.pkg.version, releaseFor(this.root, this.choice.id).version) <= 0) return;
      await this.stage({ self: dir }, false, false);
    }).catch(() => {
      if (this.state.state !== "blocked" && ++this.attempts < 5) this.offerTimer = setTimeout(() => this.tryOffer(), 60_000).unref();
    });
  }

  async command(input: unknown, callerNode?: string) {
    if (!input || typeof input !== "object") return fail("INVALID_UPGRADE_OPTIONS");
    const q = input as UpdateRequest;
    if (!["check", "stage", "hold", "resume", "rollback", "retry", "repair"].includes(q.action) ||
        (q.selector !== undefined && typeof q.selector !== "string") || (q.node !== undefined && typeof q.node !== "string") ||
        [q.allowMajor, q.allowDowngrade, q.acceptNoRollback].some(flag => flag !== undefined && typeof flag !== "boolean")) return fail("INVALID_UPGRADE_OPTIONS");
    if (q.action === "repair" && !q.acceptNoRollback) return fail("ROLLBACK_UNAVAILABLE_REQUIRES_CONSENT");
    return this.run(async () => {
      if (q.action === "hold" || q.action === "resume") {
        this.update({ hold: q.action === "hold" });
        return this.status();
      }
      if (q.action === "rollback") {
        const prev = readCurrent(this.root)?.current.previous;
        if (!prev) return fail("NO_PREVIOUS_RELEASE");
        const target = releaseFor(this.root, prev);
        const tier = this.verify(target, q.allowMajor === true, true);
        guardHandoff(this.from, target, "from");
        const requested = this.choose(target, tier, q.allowMajor === true);
        return { ...this.status(), requested };
      }
      if (q.action === "repair") {
        const node = q.node ?? callerNode ?? this.offerNode;
        if (!node || !path.isAbsolute(node)) return fail("NODE_RUNTIME_INCOMPATIBLE", "specify an absolute Node path");
        const done = this.ops.admission.enter("release_install");
        try {
          const target = await storeLock(this.root, async () => {
            const target = await installSelf(this.root, releasePath(this.root, this.from.id), this.name, { executable: fs.realpathSync(node) });
            for (const entry of failures(this.root)) if (entry.value.release === target.id &&
              JSON.stringify(entry.value.node) === JSON.stringify(target.node)) fs.rmSync(entry.name, { force: true });
            return target;
          });
          if (target.id === this.from.id) return fail("NODE_RUNTIME_INCOMPATIBLE", "no distinct ABI variant to activate");
          guardHandoff(this.from, target, "none");
          const requested = this.choose(target, "T1", false, true);
          return { ...this.status(), requested };
        } finally { done(); }
      }
      if (q.action === "stage" && q.selector?.endsWith(".tgz")) {
        if (!path.isAbsolute(q.selector)) return fail("INVALID_UPGRADE_TARGET", "tarball path must be absolute");
        const requested = await this.stage({ tarball: q.selector }, q.allowMajor === true, q.allowDowngrade === true);
        return { ...this.status(), requested };
      }
      const selector = q.selector ?? this.channel;
      if (q.action === "retry") {
        versionOrder(selector, selector);
        await storeLock(this.root, () => {
          for (const entry of failures(this.root)) if (entry.value.version === selector) fs.rmSync(entry.name, { force: true });
        });
        this.offerPath = undefined;
        this.offerKey = undefined;
      }
      const found = await this.discover(selector);
      if (q.action === "check") {
        this.update({ state: this.choice ? "staged" : "idle", blocked_reason: null, last_error: null });
        if (versionOrder(found.version, this.from.version) > 0) {
          try { this.update({ tier: this.verify(found, false, false) }); }
          catch (error) { if (!(error instanceof OpError) || this.state.state !== "blocked") throw error; }
        }
        return this.status();
      }
      const requested = await this.stage({ version: found.version }, q.allowMajor === true, q.allowDowngrade === true && q.selector !== undefined, found);
      return { ...this.status(), requested };
    });
  }

  schedule() {
    if (this.stopped || this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      void this.tick().catch(console.error);
    });
  }

  private async tick() {
    if (this.work || this.ops.admission.closed || this.stopped) return;
    if (!this.choice || this.retryAt > Date.now()) { await this.persist(); return; }
    const choice = this.choice;
    const blockers = this.blockers();
    if (blockers.length) {
      if (this.state.state !== "waiting_quiet" || JSON.stringify(blockers) !== JSON.stringify(this.state.waiting_on))
        this.update({ state: "waiting_quiet", waiting_on: blockers });
      await this.persist();
      return;
    }
    let target: ReleaseMarker;
    let tier: "T1" | "T2";
    try {
      target = releaseFor(this.root, choice.id);
      const result = this.verify(target, choice.allowMajor, true);
      if (runtimeLock(releasePath(this.root, target.id)) !== runtimeLock(releasePath(this.root, this.from.id))) {
        this.choice = null;
        this.update({ state: "blocked", tier: "T3", blocked_reason: "RUNTIME_MAINTENANCE_UNAVAILABLE", details: { fields: ["runtime_lock"] } });
        await this.persist();
        return;
      }
      if (result !== "T1" && result !== "T2") return;
      tier = result;
      guardHandoff(this.from, target, choice.repair ? "none" : "from");
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("NODE_RUNTIME_CHANGED")) this.nodeChanged();
      else this.update({ state: "failed", last_error: error instanceof Error ? error.message : String(error) });
      this.retryAt = Date.now() + 30_000;
      await this.persist();
      return;
    }
    if (!this.ops.admission.close(tier === "T2" || choice.repair)) return;
    try {
      this.update({ state: tier === "T2" || choice.repair ? "maintenance" : "handing_off", waiting_on: [], blocked_reason: null });
      await this.persist();
      await this.ops.supervisor.hibernateIdle();
      await armHandoff(this.root, this.from, target, tier, choice.repair ? "none" : "from");
      this.stop();
    } catch (error) {
      this.ops.admission.reopen();
      this.retryAt = Date.now() + 30_000;
      this.update({ state: "waiting_quiet", last_error: error instanceof Error ? error.message : String(error) });
      await this.persist();
    }
  }
}
