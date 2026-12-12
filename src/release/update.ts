import { readOpening } from "./opening-state.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { codeContext, installSelf, readCurrent, readJson, type ReleaseMarker, type RuntimeMeta } from "../launcher.ts";
import { fail, OpError } from "../ops/errors.ts";
import type { OperationsCore } from "../ops/core.ts";
import { armHandoff, guardHandoff } from "./handoff.ts";
import { MigrationError, runMigration, type MigrationFailure } from "./migration.ts";
import { inspectPackage, installArchive, npmSelector } from "./download.ts";
import { canonical, edges, plan, type Plan, type Release, type Hop } from "../upgrade/graph.ts";
import { appVersion } from "../upgrade/semver.ts";
import { catalogSource, fileCatalog, fileTarget, httpsCatalog, localTarball, npmCatalog, registryTarget, type Catalog } from "../upgrade/catalog.ts";
import { assertRestartable, releaseTier, versionOrder } from "./meta.ts";
import { failures, file, pending, readOptional, releaseFor, releasePath, storeLock, writeAtomic } from "./store.ts";

interface Choice { id: string; allowMajor: boolean; repair: boolean; hop?: Hop; migrationFailure?: MigrationFailure }
type Input = { self: string } | { tarball: string; integrity?: string } | { version: string; integrity?: string };
interface Journey { id: string; target: string; remaining: number; consent: string[]; override?: { release: Release; input: Input } }
const consentKey = (hop: Hop) => canonical({ edge: hop.edge, from: hop.from, declaration: hop.declaration });
interface UpdateRequest { action: "check" | "plan" | "stage" | "hold" | "resume" | "rollback" | "retry" | "repair"; selector?: string;
  allowMajor?: boolean; allowDowngrade?: boolean; acceptNoRollback?: boolean; node?: string }
const modes = ["auto", "notify", "off"] as const;
type Mode = typeof modes[number];
interface UpdateState {
  state: string; target: string | null; tier: string | null; waiting_on: string[]; blocked_reason: string | null;
  details?: unknown; plan?: Plan; hold: boolean; last_error: string | null; last_check_at: number | null; latest: string | null;
}
export interface UpdateNotice {
  current: string;
  latest: string;
  state: string;
  tier: "T1" | "T2" | "T3" | null;
  blocked_reason: string | null;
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
  private readonly source?: ReturnType<typeof catalogSource>;
  private readonly catalogError?: Error;
  private journey: Journey | null = null;
  private readonly ops: OperationsCore;
  private readonly root: string;
  private readonly from: ReleaseMarker;
  private readonly stop: () => never;
  private state: UpdateState;
  private choice: Choice | null;
  private targetVersion: string | undefined;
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
    let config: { mode?: Mode; channel?: string; check_interval_hours?: number; catalog?: unknown } | undefined;
    let channel = "latest";
    let configError: string | undefined;
    try {
      config = readOptional<{ update?: typeof config }>(path.join(root, "config.json"))?.update;
      if (config?.channel !== undefined && typeof config.channel !== "string") throw new Error("invalid channel");
      channel = npmSelector(config?.channel ?? "latest");
      this.source = catalogSource(config?.catalog, root);
    } catch (error) {
      this.catalogError = error as Error;
      configError = "invalid or unsupported update configuration; discovery is disabled";
    }
    const mode = process.env.JAXON_UPDATE ?? config?.mode ?? "auto";
    this.mode = configError || process.env.CI || !modes.includes(mode as Mode) ? "off" : mode as Mode;
    this.channel = channel;
    const hours = config?.check_interval_hours;
    const accelerated = Number(process.env.JAXON_UPDATE_CHECK_INTERVAL_MS);
    this.interval = Number.isInteger(accelerated) && accelerated >= 500 && accelerated <= day ? accelerated :
      typeof hours === "number" && Number.isFinite(hours) && hours > 0 ? Math.min(hours * 3_600_000, 0x7fffffff) : day;
    const saved = readOptional<{ choice?: Choice; hold?: boolean; owner?: string; latest?: string; last_check_at?: number; journey?: Journey; last_error?: string; blocked_reason?: string }>(file(root, "update-state.json"));
    this.choice = saved?.owner === from.id && saved.choice && saved.choice.id !== from.id &&
      !failures(root).some(({ value }) => value.release === saved.choice!.id) ? saved.choice : null;
    this.state = { state: this.choice ? "staged" : "idle", target: this.choice?.id ?? null, tier: null, waiting_on: [], blocked_reason: null,
      hold: saved?.hold === true, last_error: configError ?? null, last_check_at: saved?.last_check_at ?? null, latest: saved?.latest ?? null };
    if (this.choice) {
      try { this.targetVersion = releaseFor(root, this.choice.id).version; }
      catch { /* The existing handoff path handles an invalid saved release. */ }
    }
    const current = readCurrent(root)?.current;
    const advanced = saved?.choice?.id === from.id && current?.previous === saved?.owner && Boolean(saved?.choice?.hop);
    if (saved?.journey && (saved.owner === from.id || advanced)) {
      this.journey = { ...saved.journey, remaining: saved.journey.remaining - Number(advanced) };
      this.dirty = advanced;
    }
    if (this.catalogError) this.update({ state: "blocked", blocked_reason: this.catalogError.message.split(":")[0] });
    else if (this.choice?.migrationFailure || (saved?.owner === from.id && saved.blocked_reason === "UPGRADE_UNSUPPORTED"))
      this.update({ state: "blocked", blocked_reason: this.choice?.migrationFailure ?? "UPGRADE_UNSUPPORTED", last_error: saved?.last_error ?? null });
    const failure = saved?.choice && failures(root).find(({ value }) => value.release === saved.choice!.id);
    if (failure && !this.choice && saved?.owner === from.id)
      this.update({ state: "failed", target: failure.value.release, last_error: failure.value.reason }, failure.value.version);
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
      runtime: this.from.runtime, previous: current?.previous ?? null, journey: this.journey?.id,
      update: { ...this.state, mode: this.mode, channel: this.channel, waiting_on: this.state.state === "waiting_quiet" ? this.blockers() : this.state.waiting_on } };
  }

  get staged() { return this.choice?.id; }
  get outdated() { return this.choice !== null; }
  availableUpdate(): UpdateNotice | undefined {
    const { target, latest: discovered, state, tier, blocked_reason } = this.state;
    const current = this.from.version;
    const latest = target === null ? discovered : this.targetVersion;
    if (!latest) return;
    try { if (versionOrder(latest, current) <= 0) return; }
    catch { return; }
    return { current, latest, state, tier: tier === "T1" || tier === "T2" || tier === "T3" ? tier : null, blocked_reason };
  }
  private blockers() { return [...this.ops.admission.waiting, ...(this.state.hold ? ["hold"] : [])]; }

  private update(patch: Partial<UpdateState>, targetVersion?: string) {
    if ("target" in patch) this.targetVersion = targetVersion;
    this.state = { ...this.state, ...patch };
    this.dirty = true;
  }

  private async persist() {
    if (!this.dirty) return;
    await storeLock(this.root, () => {
      if (!this.dirty) return;
      writeAtomic(file(this.root, "update-state.json"), { ...this.state, mode: this.mode, channel: this.channel, owner: this.from.id, choice: this.choice, journey: this.journey });
      this.dirty = false;
    });
  }

  nodeChanged() {
    if (!this.choice?.repair && !this.ops.admission.closed)
      this.update({ state: "blocked", blocked_reason: "NODE_RUNTIME_CHANGED", details: { pinned: this.from.node } });
    this.schedule();
  }

  private verify(to: Published & { id?: string }, allowMajor: boolean, allowDowngrade: boolean) {
    if (versionOrder(to.version, this.from.version) < 0) {
      if (!allowDowngrade) fail("DOWNGRADE_REFUSED");
      if (readOpening(this.root)) fail("CRASH_LOOP_NEEDS_ROLLBACK");
    }
    const result = releaseTier(this.from, to);
    if (result.tier === "T3" || result.tier === null || (result.tier === "T2" && !allowMajor)) {
      this.update({ state: "blocked", tier: result.tier, blocked_reason: result.reason, details: "details" in result ? result.details : undefined });
      return fail(result.reason);
    }
    return result.tier;
  }

  private async route(selector: string, override?: Journey["override"], maxHops?: number) {
    if (this.catalogError) throw this.catalogError;
    let catalog: Catalog = { format: "jaxon-upgrade-catalog/1", package: this.name, releases: [] };
    let target: string;
    if (this.source?.kind === "file") {
      catalog = fileCatalog(this.source.path, this.name);
      target = override?.release.version ?? fileTarget(catalog, selector, this.channel);
      // The file source never turns npm references into network requests.
      catalog.releases = catalog.releases.filter(r => r.tarball !== undefined);
    } else if (this.source?.kind === "https") {
      if (this.mode === "off") {
        if (!override) return fail("UPDATE_CHECK_FAILED", "HTTPS catalog access is disabled");
        target = override.release.version;
      } else {
        catalog = await httpsCatalog(this.source.url, this.name);
        target = override?.release.version ?? fileTarget(catalog, selector, this.channel);
      }
    } else if (override && versionOrder(override.release.version, this.from.version) > 0 &&
      edges(this.from, override.release).some(hop => hop.available)) target = override.release.version;
    else if (this.mode !== "off") {
      try {
        target = override?.release.version ?? await registryTarget(this.name, this.root, selector);
        catalog = await npmCatalog(this.name, this.root, target, versionOrder(target, this.from.version) < 0 ? undefined : this.from.version);
      } catch (error) {
        if (!override || (error as { code?: string }).code === "CATALOG_INVALID") throw error;
        target = override.release.version; // A verified direct offer can work without a registry.
      }
    } else if (override) target = override.release.version;
    else return fail("UPDATE_CHECK_FAILED", "registry access is disabled");
    if (override) {
      const declared = catalog.releases.find(r => r.version === target);
      if (declared && ((override.release.integrity && declared.integrity !== override.release.integrity) ||
        canonical(declared.runtime) !== canonical(override.release.runtime) || canonical(declared.upgrade) !== canonical(override.release.upgrade))) {
        await this.rejectHop(target, "catalog_mismatch");
        return fail("CATALOG_MISMATCH", "local offer and configured catalog disagree");
      }
      const effective = this.source?.kind === "https" && declared ? declared : { ...override.release, deprecated: declared?.deprecated };
      catalog.releases = [...catalog.releases.filter(r => r.version !== target), effective];
    }
    const failed = failures(this.root).filter(({ value }) => canonical(value.node) === canonical(this.from.node)).map(({ value }) => value.version);
    const result = plan(catalog, this.from, target, { channel: this.channel, failed, maxHops });
    const diagnostic = result.diagnostics.find(d => d.from === this.from.version && d.to === target && d.detail !== "farthest reachable version");
    const blocked = versionOrder(target, this.from.version) === 0 ? null : result.blocked_reason ?
      (result.blocked_reason === "UPGRADE_UNSUPPORTED" ? result.blocked_reason :
        result.hops.some(h => h.kind === "migrate") ? "MIGRATION_UNAVAILABLE" : diagnostic?.detail ?? result.blocked_reason) :
      result.hops.some(h => h.consent) ? "MAJOR_UPGRADE_REQUIRES_CONSENT" : null;
    const shownBlock = this.choice?.migrationFailure ?? (this.choice ? null : blocked);
    this.update({ plan: result, latest: target, last_check_at: Date.now(), state: shownBlock ? "blocked" : this.choice ? "staged" : "idle",
      blocked_reason: shownBlock, details: blocked ? result.diagnostics : undefined });
    return { catalog, result, target, blocked };
  }

  private async rejectHop(version: string, reason: string) {
    const key = createHash("sha256").update(canonical({ version, node: this.from.node })).digest("hex");
    await storeLock(this.root, () => writeAtomic(file(this.root, `failed/catalog-${key}.json`),
      { release: "", version, node: this.from.node, reason, at: Date.now() }));
  }

  private async beginJourney(route: Awaited<ReturnType<UpdateService["route"]>>, allowMajor: boolean, override?: Journey["override"]) {
    const { result, target, blocked } = route;
    if (target === this.from.version) return this.from.id;
    if (versionOrder(target, this.from.version) < 0) return fail("DOWNGRADE_REFUSED");
    if (result.blocked_reason || (blocked && !allowMajor)) return fail(blocked ?? result.blocked_reason ?? "NO_UPGRADE_PATH");
    this.choice = null;
    this.journey = { id: randomUUID(), target, remaining: 8, consent: allowMajor ? result.hops.filter(h => h.consent).map(consentKey) : [], override };
    return await this.advance(route) ?? this.from.id;
  }

  private async advance(route?: Awaited<ReturnType<UpdateService["route"]>>) {
    const journey = this.journey;
    if (!journey || this.choice) return;
    if (journey.target === this.from.version) {
      this.journey = null;
      this.update({ state: "idle", blocked_reason: null, last_error: null, target: null });
      return;
    }
    const selected = route ?? await this.route(journey.target, journey.override, journey.remaining);
    const { result, catalog } = selected;
    if (result.blocked_reason || result.hops.length > journey.remaining || !result.hops.length) {
      this.update({ state: "blocked", blocked_reason: selected.blocked ?? "NO_UPGRADE_PATH" });
      return fail(selected.blocked ?? "NO_UPGRADE_PATH");
    }
    if (result.hops.some(h => h.consent && !journey.consent.includes(consentKey(h)))) {
      this.update({ state: "blocked", blocked_reason: "MAJOR_UPGRADE_REQUIRES_CONSENT" });
      return fail("MAJOR_UPGRADE_REQUIRES_CONSENT");
    }
    const hop = result.hops[0];
    const node = catalog.releases.find(r => r.version === hop.to)!;
    const local = journey.override?.release.version === hop.to && !(this.source?.kind === "https" && node.npm) ? journey.override.input : undefined;
    try {
      const source = local ?? (this.source?.kind === "file" ? { tarball: localTarball(this.source.path, node.tarball!), integrity: node.integrity } :
        { version: node.version, integrity: node.integrity });
      return await this.stage(source, hop.consent, false, { node, hop });
    } catch (error) {
      const message = (error as Error).message;
      const code = (error as { code?: string }).code;
      if (code === "CATALOG_MISMATCH") {
        await this.rejectHop(hop.to, "catalog_mismatch");
        this.update({ state: "blocked", blocked_reason: "CATALOG_MISMATCH", last_error: message });
      } else if (code === "RELEASE_PREVIOUSLY_FAILED" || /^(RELEASE_|STATE_SCHEMA_UNSUPPORTED|RUNTIME_MAINTENANCE_UNAVAILABLE)/.test(message)) {
        await this.rejectHop(hop.to, message.startsWith("RELEASE_INSTALL_FAILED") ? "install_failed" : "verify_failed");
      }
      this.retryAt = Date.now() + 1_000;
      throw error;
    }
  }

  private choose(target: ReleaseMarker, tier: "T0" | "T1" | "T2", allowMajor: boolean, repair = false) {
    this.choice = tier === "T0" ? null : { id: target.id, allowMajor, repair };
    this.retryAt = 0;
    this.update({ state: this.choice ? "staged" : "idle", target: this.choice?.id ?? null, tier,
      blocked_reason: null, waiting_on: [], last_error: null, details: undefined }, this.choice ? target.version : undefined);
    return this.choice?.id ?? target.id;
  }

  private async stage(input: Input, allowMajor: boolean, allowDowngrade: boolean, expected?: { node: Release; hop: Hop }) {
    assertRestartable(this.from.node);
    const done = this.ops.admission.enter("release_install");
    this.update({ state: "staging", blocked_reason: null, last_error: null });
    try {
      const target = await storeLock(this.root, async () => {
        const fromLock = runtimeLock(releasePath(this.root, this.from.id));
        const options = { offline: this.source?.kind === "file", approve: (to: Published & Pick<Release, "upgrade">, candidateRoot: string) => {
          if (expected && (to.version !== expected.node.version || canonical(to.runtime) !== canonical(expected.node.runtime) ||
            !to.upgrade.from.some(e => canonical(e) === canonical(expected.hop.declaration))))
            fail("CATALOG_MISMATCH", "expected edge or runtime does not match the verified package");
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
      const requested = this.choose(target, tier, allowMajor);
      if (this.choice && expected) this.choice.hop = expected.hop;
      return requested;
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
      const code = /^(MIGRATION_SCRIPT_MISSING|RELEASE_(?:VERIFY|INSTALL)_FAILED|STATE_SCHEMA_UNSUPPORTED|NODE_RUNTIME_(?:CHANGED|INCOMPATIBLE)|INVALID_UPGRADE_TARGET|UPDATE_CHECK_FAILED|CATALOG_INVALID|CATALOG_MISMATCH|CATALOG_SOURCE_UNSUPPORTED|NO_UPGRADE_PATH)(?::|$)/.exec(message)?.[1];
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
      if (this.work || this.choice || this.journey || this.ops.admission.closed) { this.notify(15_000, failuresInRow); return; }
      void this.run(async () => {
        this.update({ state: "checking" });
        const route = await this.route(this.channel);
        if (this.mode === "auto" && !route.blocked && versionOrder(route.target, this.from.version) > 0) await this.beginJourney(route, false);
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
      if (this.journey) return;
      const input = { self: dir };
      const release = await inspectPackage(this.name, input);
      const override = { release: { version: release.version, upgrade: release.upgrade, runtime: release.runtime }, input };
      const route = await this.route(release.version, override);
      if (!route.blocked) await this.beginJourney(route, false, override);
    }).catch(() => {
      if (!this.journey && this.state.state !== "blocked" && ++this.attempts < 5) this.offerTimer = setTimeout(() => this.tryOffer(), 60_000).unref();
    });
  }

  async command(input: unknown, callerNode?: string) {
    if (!input || typeof input !== "object") return fail("INVALID_UPGRADE_OPTIONS");
    const q = input as UpdateRequest;
    if (!["check", "plan", "stage", "hold", "resume", "rollback", "retry", "repair"].includes(q.action) ||
        (q.selector !== undefined && typeof q.selector !== "string") || (q.node !== undefined && typeof q.node !== "string") ||
        [q.allowMajor, q.allowDowngrade, q.acceptNoRollback].some(flag => flag !== undefined && typeof flag !== "boolean")) return fail("INVALID_UPGRADE_OPTIONS");
    if (q.action === "repair" && !q.acceptNoRollback) return fail("ROLLBACK_UNAVAILABLE_REQUIRES_CONSENT");
    return this.run(async () => {
      if (q.action === "hold" || q.action === "resume") {
        this.update({ hold: q.action === "hold" });
        return this.status();
      }
      if (q.action === "rollback") {
        if (readOpening(this.root)) fail("CRASH_LOOP_NEEDS_ROLLBACK");
        const prev = readCurrent(this.root)?.current.previous;
        if (!prev) return fail("NO_PREVIOUS_RELEASE");
        const target = releaseFor(this.root, prev);
        const tier = this.verify(target, q.allowMajor === true, true);
        guardHandoff(this.from, target, "from");
        this.journey = null;
        const requested = this.choose(target, tier, q.allowMajor === true);
        return { ...this.status(), requested };
      }
      if (q.action === "repair") {
        const node = q.node ?? callerNode ?? this.offerNode;
        if (!node || !path.isAbsolute(node)) return fail("NODE_RUNTIME_INCOMPATIBLE", "specify an absolute Node path");
        const done = this.ops.admission.enter("release_install");
        try {
          const target = await storeLock(this.root, async () => {
            const target = await installSelf(this.root, releasePath(this.root, this.from.id), this.name, { executable: fs.realpathSync(node), offline: this.source?.kind === "file" });
            for (const entry of failures(this.root)) if (entry.value.release === target.id &&
              JSON.stringify(entry.value.node) === JSON.stringify(target.node)) fs.rmSync(entry.name, { force: true });
            return target;
          });
          if (target.id === this.from.id) return fail("NODE_RUNTIME_INCOMPATIBLE", "no distinct ABI variant to activate");
          guardHandoff(this.from, target, "none");
          this.journey = null;
          const requested = this.choose(target, "T1", false, true);
          return { ...this.status(), requested };
        } finally { done(); }
      }
      if (q.action === "stage" && q.selector?.endsWith(".tgz")) {
        if (!path.isAbsolute(q.selector)) return fail("INVALID_UPGRADE_TARGET", "tarball path must be absolute");
        const release = await inspectPackage(this.name, { tarball: q.selector });
        const input = { tarball: q.selector, integrity: release.integrity };
        if (versionOrder(release.version, this.from.version) < 0 && q.allowDowngrade) {
          const requested = await this.stage(input, q.allowMajor === true, true);
          this.journey = null;
          return { ...this.status(), requested };
        }
        const override = { release: { version: release.version, runtime: release.runtime, upgrade: release.upgrade, integrity: release.integrity }, input };
        const requested = await this.beginJourney(await this.route(release.version, override), q.allowMajor === true, override);
        return { ...this.status(), requested, final: release.version };
      }
      const selector = q.selector ?? this.channel;
      if (q.action === "retry") {
        appVersion(selector);
        await storeLock(this.root, () => {
          for (const entry of failures(this.root)) if (entry.value.version === selector) fs.rmSync(entry.name, { force: true });
        });
        this.offerPath = undefined;
        this.offerKey = undefined;
      }
      const retryOverride = q.action === "retry" && this.journey?.target === selector ? this.journey.override : undefined;
      const route = await this.route(selector, retryOverride);
      if (q.action === "check" || q.action === "plan") return this.status();
      if (q.action === "stage" && q.allowDowngrade && q.selector && versionOrder(route.target, this.from.version) < 0) {
        const node = route.catalog.releases.find(r => r.version === route.target);
        const source = this.source?.kind === "file" ? (node?.tarball ? { tarball: localTarball(this.source.path, node.tarball), integrity: node.integrity } : null) :
          { version: route.target, integrity: node?.integrity };
        if (!node || !source) return fail("NO_UPGRADE_PATH", "downgrade target is unavailable");
        this.verify(node, q.allowMajor === true, true);
        const requested = await this.stage(source, q.allowMajor === true, true);
        this.journey = null;
        return { ...this.status(), requested };
      }
      const requested = await this.beginJourney(route, q.allowMajor === true, retryOverride);
      return { ...this.status(), requested, final: route.target };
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
    if (!this.choice && this.journey && Date.now() >= this.retryAt) {
      try { await this.run(() => this.advance()); }
      catch { this.retryAt = Date.now() + 30_000; }
      return;
    }
    if (!this.choice || this.choice.migrationFailure || this.retryAt > Date.now()) { await this.persist(); return; }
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
      if (choice.hop?.declaration.kind === "script")
        await runMigration(this.root, this.from, target, choice.hop.declaration.script);
      await armHandoff(this.root, this.from, target, tier, choice.repair ? "none" : "from");
      this.stop();
    } catch (error) {
      this.ops.admission.reopen();
      this.retryAt = Date.now() + 30_000;
      if (error instanceof MigrationError) {
        choice.migrationFailure = error.code;
        this.update({ state: "blocked", blocked_reason: error.code, last_error: error.message });
      } else this.update({ state: "waiting_quiet", last_error: error instanceof Error ? error.message : String(error) });
      await this.persist();
    }
  }
}
