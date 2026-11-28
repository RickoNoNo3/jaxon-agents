/**
 * Session continuity (PLAN §22.8–22.14): deterministic facts, signals and advice for reusing an
 * existing session, the checkpoint on `session_send`, the ledger and its metrics.
 *
 * Pure except for the ledger and the gate configuration: no model, no network, no history reads.
 * The caller supplies facts it can observe (usage, queue, work set, tiers).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { DATA_ROOT, STATE } from "../root.ts";
import { platform } from "../platform/index.ts";
import { isSessionSwitch, type SessionSwitch } from "../agents/session-switch.ts";

export type ContinuityGate = "enforce" | "advisory" | "off";
export type ContinuityAdvice = "continue" | "check" | "replace";
export type ContinuitySignalCode =
  | "exhausted" | "many_versions" | "window_high" | "task_delivered" | "follow_chain" | "new_task" | "unrelated_goal";

export const continuityGates: readonly ContinuityGate[] = ["enforce", "advisory", "off"];

export interface ContinuityConfig {
  gate: ContinuityGate;
  window_high: { eager: number; balanced: number };
  exhausted: { window_pct: number; post_compaction_pct: number; recover_failures: number };
  many_versions: number;
  proceed_quota: number;
  follow_chain: { strictly_eager: number; eager: number; balanced: number };
  linger_ms: number;
  cache_ttl_ms: number;
  retention_ms: number;
}

export const CONTINUITY_DEFAULTS: ContinuityConfig = {
  gate: "enforce",
  window_high: { eager: 30, balanced: 50 },
  exhausted: { window_pct: 95, post_compaction_pct: 80, recover_failures: 2 },
  many_versions: 3,
  proceed_quota: 2,
  follow_chain: { strictly_eager: 4, eager: 8, balanced: 8 },
  linger_ms: 60 * 60 * 1000,
  cache_ttl_ms: 5 * 60 * 1000,
  retention_ms: 30 * 24 * 60 * 60 * 1000,
};

/** The observable facts of one session (`load`, §22.9.1). */
export interface ContinuityLoad {
  tokens?: number;
  estimated?: boolean;
  window_pct?: number;
  dispatches: number;
  queued_dispatches: number;
  compactions: number;
  post_compaction_pct?: number;
  idle_ms?: number;
  cache_warm?: boolean;
  recover_failures: number;
  follow_chain: number;
  versions: Record<string, number>;
}

export interface ContinuityFacts {
  load: ContinuityLoad;
  /** The most recent master dispatch's turn finished and nothing is queued (`task_delivered`). */
  last_dispatch_completed: boolean;
}

/** The dispatch being evaluated at the checkpoint. */
export interface ContinuityDispatch {
  follows: boolean;
  /** Object ids the dispatch references; empty when it carries no `refs`. */
  refs: readonly string[];
  /** Object ids in this session's work set. */
  work: readonly string[];
  /** `window_high` holds for this session (30/50 by tier); needed by `unrelated_goal`. */
  windowHigh: boolean;
}

export interface ContinuitySignal {
  code: ContinuitySignalCode;
  fact: string;
  advice: "replace" | "check";
  blocking: boolean;
}

export interface ContinuityEvaluation {
  advice: ContinuityAdvice;
  signals: ContinuitySignal[];
  blocking: ContinuitySignal[];
}

const round = (value: number) => Math.round(value);

export function windowHighFor(tier: SessionSwitch, load: ContinuityLoad, config: ContinuityConfig = CONTINUITY_DEFAULTS) {
  if (tier !== "eager" && tier !== "balanced") return false;
  if (load.window_pct === undefined) return false;
  return load.window_pct >= config.window_high[tier];
}

function manyVersions(load: ContinuityLoad, config: ContinuityConfig) {
  const entries = Object.entries(load.versions).filter(([, count]) => count >= config.many_versions);
  if (!entries.length) return undefined;
  const [object, count] = entries.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]!;
  return { object, count };
}

function exhausted(load: ContinuityLoad, config: ContinuityConfig) {
  if (load.window_pct !== undefined && load.window_pct >= config.exhausted.window_pct)
    return `window_pct ${round(load.window_pct)}`;
  if (load.compactions >= 1 && load.post_compaction_pct !== undefined && load.post_compaction_pct >= config.exhausted.post_compaction_pct)
    return `compactions ${load.compactions}, post_compaction_pct ${round(load.post_compaction_pct)}`;
  if (load.recover_failures >= config.exhausted.recover_failures)
    return `recover_failures ${load.recover_failures}`;
  return undefined;
}

/**
 * Signals of §22.9.2/22.9.3. State signals always apply; dispatch signals only at the checkpoint.
 * `blocking` marks the signals that must be healed before a dispatch may enter this session.
 */
export function evaluateContinuity(input: {
  tier: SessionSwitch; facts: ContinuityFacts; dispatch?: ContinuityDispatch; config?: ContinuityConfig;
}): ContinuityEvaluation {
  const config = input.config ?? CONTINUITY_DEFAULTS;
  const tier = input.tier;
  const { load, last_dispatch_completed } = input.facts;
  const signals: ContinuitySignal[] = [];

  const spent = exhausted(load, config);
  if (spent) signals.push({ code: "exhausted", fact: spent, advice: "replace", blocking: true });

  // `conservative` keeps only `exhausted` (§22.9.3 note).
  const many = tier === "conservative" ? undefined : manyVersions(load, config);
  if (many) signals.push({ code: "many_versions", fact: `${many.count} versions of ${many.object}`,
    advice: tier === "balanced" ? "replace" : "check", blocking: tier === "balanced" });

  if (tier === "eager" || tier === "balanced") {
    if (windowHighFor(tier, load, config))
      signals.push({ code: "window_high", fact: `window_pct ${round(load.window_pct!)}`, advice: "check", blocking: false });
  }

  if (tier === "strictly_eager" && last_dispatch_completed)
    signals.push({ code: "task_delivered", fact: `dispatches ${load.dispatches}, queued 0`, advice: "replace", blocking: false });

  if (tier !== "conservative" && tier !== "strictly_eager" || tier === "strictly_eager") {
    const threshold = tier === "strictly_eager" ? config.follow_chain.strictly_eager
      : tier === "eager" || tier === "balanced" ? config.follow_chain[tier] : undefined;
    if (threshold !== undefined && load.follow_chain >= threshold)
      signals.push({ code: "follow_chain", fact: `follow_chain ${load.follow_chain}`, advice: "check", blocking: false });
  }

  const dispatch = input.dispatch;
  const existing = load.dispatches + load.queued_dispatches;
  if (dispatch) {
    if (tier === "strictly_eager" && existing >= 1 && !dispatch.follows)
      signals.push({ code: "new_task", fact: `${existing} dispatches to this session, this one has no follows`, advice: "replace", blocking: true });

    if (tier === "eager" || tier === "balanced") {
      const unrelated = existing >= 1 && !dispatch.follows && dispatch.windowHigh &&
        (dispatch.refs.length === 0 || !dispatch.refs.some((object) => dispatch.work.includes(object)));
      if (unrelated)
        signals.push({ code: "unrelated_goal", fact: `${existing} dispatches to this session, this one shares no object with its ${dispatch.work.length} objects`,
          advice: "replace", blocking: true });
    }
  }

  const advice: ContinuityAdvice = signals.some((signal) => signal.advice === "replace") ? "replace"
    : signals.some((signal) => signal.advice === "check") ? "check" : "continue";
  return { advice, signals, blocking: signals.filter((signal) => signal.blocking) };
}

/** A state-only advice for `session_list` / `session_start` / limits, where no dispatch is checked. */
export function stateAdvice(input: { tier: SessionSwitch; facts: ContinuityFacts; config?: ContinuityConfig }): ContinuityEvaluation {
  return evaluateContinuity(input);
}

export function isHealableByFollows(code: ContinuitySignalCode) {
  return code === "new_task" || code === "unrelated_goal";
}

export function isHealableByProceed(code: ContinuitySignalCode) {
  return code === "unrelated_goal" || code === "many_versions";
}

/** `proceed` only accepts these names; anything else is ignored (no quota use). */
export function allowedProceedCodes(codes: readonly ContinuitySignalCode[]) {
  return codes.filter(isHealableByProceed);
}

export interface ContinuityHeal {
  /** Signals healed by `follows`. */
  follows: ContinuitySignalCode[];
  /** Signals healed by `proceed` (each costs one quota). */
  proceed: ContinuitySignalCode[];
  /** Signals that could not be healed. */
  unresolved: ContinuitySignalCode[];
}

/** Which blocking signals the supplied options heal (quota is not deducted here). */
export function healBlocking(input: {
  blocking: readonly ContinuitySignal[];
  follows?: boolean;
  proceed?: readonly string[];
  quotas: Readonly<Record<string, number>>;
  quota: number;
}): ContinuityHeal {
  const valid = new Set(input.proceed ?? []);
  const healed: ContinuityHeal = { follows: [], proceed: [], unresolved: [] };
  for (const signal of input.blocking) {
    const used = input.quotas[signal.code] ?? 0;
    if (input.follows && isHealableByFollows(signal.code)) healed.follows.push(signal.code);
    else if (valid.has(signal.code) && isHealableByProceed(signal.code) && used < input.quota) healed.proceed.push(signal.code);
    else healed.unresolved.push(signal.code);
  }
  return healed;
}

/** The fixed English error text of §22.11.4, byte for byte. */
export function sessionReplaceRequired(input: {
  signals: readonly ContinuitySignal[];
  proceedCodes: readonly string[];
}): string {
  const lines = [
    "SESSION_REPLACE_REQUIRED: this session's history is a poor fit for this dispatch.",
    `signals: [${input.signals.map((signal) => `{ code: "${signal.code}", fact: "${signal.fact}" }`).join(", ")}]`,
    "options (only those that apply):",
  ];
  // `exhausted` cannot be healed: then only `on_replace` applies.
  const healable = !input.signals.some((signal) => signal.code === "exhausted");
  if (healable) {
    lines.push('  follows: "<turn_id>"                this dispatch continues that turn of this session');
    if (input.proceedCodes.length)
      lines.push('  proceed: ["' + input.proceedCodes.join('", "') + '"]            send into this session anyway (2 per signal per session)');
  }
  lines.push('  on_replace: "start_new"             deliver to a new session of the same role; the old one stays open');
  lines.push('  on_replace: "start_new_close_old"   the same, and close the old session if it is idle');
  return lines.join("\n");
}

// ---------------------------------------------------------------- work set (§22.9.4)

const MAX_OBJECTS = 200;
const MAX_VERSIONS_PER_OBJECT = 20;

export const fileObject = (workspace: string, file: string) => `file:${path.resolve(workspace, file)}`;
export const boardObject = (owner: string) => `board:${owner}`;
export const sessionObject = (id: string) => `session:${id}`;
export function urlObject(value: string) {
  try {
    const url = new URL(value);
    return `url:${url.protocol}//${url.host.toLowerCase()}${url.pathname}`;
  } catch { return `url:${value}`; }
}

/** Object ids of one dispatch's refs. Board refs keep their `@version` out of the object id. */
export function dispatchObjects(workspace: string, refs: readonly any[]): string[] {
  const objects: string[] = [];
  for (const ref of refs ?? []) {
    if (!ref || typeof ref !== "object") continue;
    if (typeof ref.file === "string" && ref.file) objects.push(fileObject(workspace, ref.file));
    else if (typeof ref.board === "string" && ref.board) objects.push(boardObject(String(ref.board).split("@")[0]!));
    else if (typeof ref.session === "string" && ref.session) objects.push(sessionObject(ref.session));
    else if (typeof ref.url === "string" && ref.url) objects.push(urlObject(ref.url));
  }
  return objects;
}

/** Record one observation of an object's version; only objects in the work set count. */
export function recordVersion(work: Record<string, string[]>, object: string, version: string | undefined) {
  if (!object) return;
  if (!(object in work)) {
    if (Object.keys(work).length >= MAX_OBJECTS) return;
    work[object] = [];
  }
  if (!version) return;
  const versions = work[object]!;
  if (versions.includes(version)) return;
  if (versions.length >= MAX_VERSIONS_PER_OBJECT) versions.shift();
  versions.push(version);
}

export function versionCounts(work: Record<string, string[]>) {
  const counts: Record<string, number> = {};
  for (const [object, versions] of Object.entries(work)) counts[object] = versions.length;
  return counts;
}

/** Objects shared by a dispatch and a session's work set, ignoring `master` and the role's own board. */
export function sharedObjects(refs: readonly string[], work: readonly string[], agent: string): string[] {
  const excluded = new Set([boardObject("master"), boardObject(agent)]);
  const known = new Set(work.filter((object) => !excluded.has(object)));
  return [...new Set(refs)].filter((object) => known.has(object));
}

// ---------------------------------------------------------------- configuration (human only)

export const continuityConfigFile = () => path.join(DATA_ROOT, "config.json");

const bounded = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : fallback;

let configCache: { at: number; value: ContinuityConfig } | undefined;
const CONFIG_TTL_MS = 1000;

/** Read `config.continuity` on use (cached for a second) so edits apply without a restart. */
export function readContinuityConfig(): ContinuityConfig {
  const now = Date.now();
  if (configCache && now - configCache.at < CONFIG_TTL_MS) return configCache.value;
  const value = loadContinuityConfig();
  configCache = { at: now, value };
  return value;
}

function loadContinuityConfig(): ContinuityConfig {
  let raw: any = null;
  try { raw = JSON.parse(fs.readFileSync(continuityConfigFile(), "utf8"))?.continuity; } catch { /* defaults */ }
  const base = CONTINUITY_DEFAULTS;
  if (!raw || typeof raw !== "object") return { ...base };
  const windowHigh = raw.window_high && typeof raw.window_high === "object" ? raw.window_high : {};
  const exhaustedRaw = raw.exhausted && typeof raw.exhausted === "object" ? raw.exhausted : {};
  const chain = raw.follow_chain && typeof raw.follow_chain === "object" ? raw.follow_chain : {};
  return {
    gate: continuityGates.includes(raw.gate) ? raw.gate : base.gate,
    window_high: {
      eager: bounded(windowHigh.eager, base.window_high.eager, 1, 100),
      balanced: bounded(windowHigh.balanced, base.window_high.balanced, 1, 100),
    },
    exhausted: {
      window_pct: bounded(exhaustedRaw.window_pct, base.exhausted.window_pct, 1, 100),
      post_compaction_pct: bounded(exhaustedRaw.post_compaction_pct, base.exhausted.post_compaction_pct, 1, 100),
      recover_failures: bounded(exhaustedRaw.recover_failures, base.exhausted.recover_failures, 1, 100),
    },
    many_versions: bounded(raw.many_versions, base.many_versions, 2, 100),
    proceed_quota: bounded(raw.proceed_quota, base.proceed_quota, 0, 100),
    follow_chain: {
      strictly_eager: bounded(chain.strictly_eager, base.follow_chain.strictly_eager, 1, 1000),
      eager: bounded(chain.eager, base.follow_chain.eager, 1, 1000),
      balanced: bounded(chain.balanced, base.follow_chain.balanced, 1, 1000),
    },
    linger_ms: bounded(raw.linger_ms, base.linger_ms, 0, 7 * 24 * 60 * 60 * 1000),
    cache_ttl_ms: bounded(raw.cache_ttl_ms, base.cache_ttl_ms, 0, 24 * 60 * 60 * 1000),
    retention_ms: bounded(raw.retention_ms, base.retention_ms, 60 * 60 * 1000, 365 * 24 * 60 * 60 * 1000),
  };
}

export function continuityGate(config = readContinuityConfig()): ContinuityGate {
  return config.gate;
}

/** Console (human) only: writes the shared `config.json` entry. No MCP operation reaches this. */
export function setContinuityGate(next: ContinuityGate, actor: string) {
  if (!continuityGates.includes(next)) throw new Error("INVALID_ARGUMENT: unknown continuity gate mode");
  const file = continuityConfigFile();
  let config: any = {};
  try { config = JSON.parse(fs.readFileSync(file, "utf8")) ?? {}; } catch { /* first write */ }
  if (!config || typeof config !== "object" || Array.isArray(config)) config = {};
  const previous = continuityGates.includes(config.continuity?.gate) ? config.continuity.gate : CONTINUITY_DEFAULTS.gate;
  if (next === previous) return previous;
  config.continuity = { ...(config.continuity ?? {}), gate: next };
  platform.createPrivateDirectory(path.dirname(file));
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(config, null, 2) + "\n", { mode: platform.privateFileMode });
  fs.renameSync(`${file}.tmp`, file);
  continuityLedger.record({ kind: "gate_change", actor, previous, gate: next });
  return next;
}

// ---------------------------------------------------------------- ledger (§22.12)

export interface ContinuityEvent {
  at: number;
  kind: "check" | "blocked" | "healed" | "replaced" | "reuse_candidates" | "tier_change" | "gate_change" | "released_by_human";
  station_id?: string;
  agent?: string;
  session_id?: string;
  tier?: SessionSwitch;
  gate?: ContinuityGate;
  signals?: { code: string; fact: string }[];
  via?: string;
  actor?: string;
  [key: string]: unknown;
}

export class ContinuityLedger {
  readonly file = path.join(STATE, "continuity", "events.jsonl");
  private lastPrune = 0;

  record(event: Omit<ContinuityEvent, "at">) {
    try {
      platform.createPrivateDirectory(path.dirname(this.file));
      fs.appendFileSync(this.file, JSON.stringify({ at: Date.now(), ...event }) + "\n", { mode: platform.privateFileMode });
    } catch (error) { console.error("Writing continuity ledger", error); }
    this.prune();
  }

  /** Keep the 30-day window; runs at most once an hour. */
  private prune() {
    const now = Date.now();
    if (now - this.lastPrune < 60 * 60 * 1000) return;
    this.lastPrune = now;
    try {
      if (!fs.existsSync(this.file)) return;
      const cutoff = now - readContinuityConfig().retention_ms;
      const kept: string[] = [];
      for (const line of fs.readFileSync(this.file, "utf8").split("\n")) {
        if (!line) continue;
        try { if (JSON.parse(line).at >= cutoff) kept.push(line); } catch { /* drop corrupt rows */ }
      }
      fs.writeFileSync(`${this.file}.tmp`, kept.length ? kept.join("\n") + "\n" : "", { mode: platform.privateFileMode });
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (error) { console.error("Pruning continuity ledger", error); }
  }

  /** Read events at or after `since` (console and metrics). */
  read(since = 0): ContinuityEvent[] {
    try {
      return fs.readFileSync(this.file, "utf8").split("\n").flatMap((line) => {
        if (!line) return [];
        try { const row: ContinuityEvent = JSON.parse(line); return typeof row?.at === "number" && row.at >= since ? [row] : []; } catch { return []; }
      });
    } catch { return []; }
  }

  /** Counters of §22.12 over a window; the console renders them. */
  metrics(since = Date.now() - 7 * 24 * 60 * 60 * 1000) {
    const events = this.read(since);
    const dispatches = events.filter((event) => event.kind === "check").length;
    const blocked = events.filter((event) => event.kind === "blocked");
    const resolved_by: Record<string, number> = { follows: 0, proceed: 0, replace: 0, released_by_human: 0, abandoned: 0 };
    for (const event of events) if (event.kind === "healed" && typeof event.via === "string")
      resolved_by[event.via] = (resolved_by[event.via] ?? 0) + 1;
    for (const event of events) if (event.kind === "replaced") resolved_by.replace++;
    const over = events.filter((event) => event.kind === "check" && event.advice === "replace" &&
      ["proceed", "advisory", "off", "released_by_human"].includes(String(event.via))).length;
    return {
      dispatches_to_existing: dispatches,
      blocked_by_signal: blocked.length,
      resolved_by,
      over_reuse_rate: dispatches ? over / dispatches : 0,
      lingering_sessions: events.filter((event) => event.kind === "check" && event.lingering === true).length,
      reuse_missed: events.filter((event) => event.kind === "reuse_candidates").length,
      tier_loosened_after_block: events.filter((event) => event.kind === "tier_change" && event.loosened_after_block === true).length,
      follow_chain_sessions: new Set(events.filter((event) => Number(event.follow_chain ?? 0) >= 4).map((event) => event.session_id)).size,
    };
  }
}

export const continuityLedger = new ContinuityLedger();

/** Tier order from strictest to loosest; a move towards `conservative` is a loosening. */
const TIER_ORDER: readonly SessionSwitch[] = ["strictly_eager", "eager", "balanced", "conservative"];
export const loosened = (before: SessionSwitch, after: SessionSwitch) =>
  TIER_ORDER.indexOf(after) > TIER_ORDER.indexOf(before) && isSessionSwitch(after);
