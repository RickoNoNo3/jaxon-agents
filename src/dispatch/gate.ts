import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { within } from "../latency/deadline.ts";
import { ClerkRuntime, resolveClerk, type ClerkBinding } from "../clerk/runtime.ts";
import { DISPATCH_PROMPT } from "../clerk/dispatch-prompt.ts";
import { parseJsonCandidates } from "../clerk/json-output.ts";
import { fail } from "../ops/errors.ts";
import { platform } from "../platform/index.ts";
import type { BoardStore } from "../stations/boards.ts";
import { atomic, type StationRef } from "../stations/station-store.ts";
import { dispatchDirectory, dispatchGate } from "./settings.ts";
import { renderDispatch, type DispatchInput } from "./envelope.ts";
import { DISPATCH_RULESET_VERSION, inspectStructure, normalizeDispatchText, type DispatchFinding, type ClerkClass } from "./rules.ts";
import { checkReferences, DispatchOutputIndex, type SessionSources } from "./references.ts";

const DAY = 86_400_000;
const WINDOW = 600_000;
const RETENTION = 7 * DAY;
const CLERK_TIMEOUT_MS = 3000;
const CLERK_TOTAL_MS = 6500;
const CLERK_RETURN_MARGIN_MS = 100;
const CLERK_MAX_ATTEMPTS = 2;
const ALLOWED = "goal (text), user_mandates (explicit human instructions only), refs, done_when, limits (size needs an independent source).";
const FIX = "state the outcome you want in text and observable criteria in done_when; put literal human-user mandates in user_mandates; the member chooses the method and writes it on its own board.";
const MESSAGE = "this dispatch decides how the member should do the work.";
const files = {
  rejected: path.join(dispatchDirectory, "rejections.jsonl"),
  passed: path.join(dispatchDirectory, "dispatches.jsonl"),
  window: path.join(dispatchDirectory, "window.json"),
  usage: path.join(dispatchDirectory, "clerk-usage.jsonl"),
};

export type DispatchClient = { name: string; version: string };
export type DispatchTarget = { agent: string; description: string; workspace: string; station?: StationRef; sessionId?: string };
type Verdict = { rejected: boolean; findings: DispatchFinding[] };
type ClerkDecision = { cached: boolean; result: Promise<Verdict> };
type WindowItem = { sessionId: string; turnId: string; at: number; text: string; retry?: true };
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const BUSY = new Set(["starting", "running", "waiting_input", "stopping"]);

function read(filename: string) {
  try { return fs.readFileSync(filename, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; }
}
function rows(filename: string) {
  return read(filename).split("\n").flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}
function append(filename: string, record: object) {
  platform.createPrivateDirectory(dispatchDirectory);
  fs.appendFileSync(filename, JSON.stringify(record) + "\n", { mode: platform.privateFileMode });
}

export const dispatchAudit = (stationId: string) => ({
  accepted: rows(files.passed).filter(row => row.target?.station_id === stationId && row.at > Date.now() - RETENTION),
  rejected: rows(files.rejected).filter(row => row.target?.station_id === stationId && row.at > Date.now() - RETENTION && row.kind !== "clerk_degraded"),
});

function verdict(text: string): Verdict {
  let passed = false;
  for (const value of parseJsonCandidates(text)) {
    if (typeof value?.pass !== "boolean" || !Array.isArray(value.findings) ||
      !value.findings.every((item: any) => item && typeof item.class === "string" && /^D[1-4]$/.test(item.class) &&
        (item.rule === undefined || item.rule === `CLERK_${item.class}`) && typeof item.span === "string" && item.span.trim())) continue;
    if (!value.pass || value.findings.length) {
      const findings = value.findings.map(({ class: category, span, reason }: { class: ClerkClass; span: string; reason?: unknown }): DispatchFinding =>
        ({ class: category, rule: `CLERK_${category}`, span, ...(typeof reason === "string" ? { reason } : {}) }));
      return { rejected: true, findings };
    }
    passed = true;
  }
  return passed ? { rejected: false, findings: [] } : fail("invalid_json");
}

function clerkFailureReason(error: unknown) {
  const code = (error as { code?: unknown })?.code;
  switch (code) {
    case "NEEDS_HUMAN_AUTH": return "auth_required";
    case "CLERK_NOT_READY": case "PRESET_NOT_FOUND": return "not_ready";
    case "timeout": return "timeout";
    case "invalid_json": return "invalid_output";
    default: return "error";
  }
}

export class DispatchGateService {
  private readonly outputs = new DispatchOutputIndex();
  private readonly cache = new Map<string, Verdict>();
  private readonly deciding = new Map<string, Promise<Verdict>>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private accepted?: WindowItem[];
  private lastSweep = -Infinity;

  private readonly boards: BoardStore;
  private readonly sessions: SessionSources;
  private readonly clerk: ClerkRuntime;
  private readonly recoveryUrl: (reason: "auth_required" | "not_ready") => string;

  constructor(boards: BoardStore, sessions: SessionSources, clerk: ClerkRuntime,
    recoveryUrl: (reason: "auth_required" | "not_ready") => string =
      reason => reason === "auth_required" ? "/connections" : "/settings") {
    this.boards = boards;
    this.sessions = sessions;
    this.clerk = clerk;
    this.recoveryUrl = recoveryUrl;
    const timer = setInterval(() => {
      try { this.sweep(Date.now()); }
      catch (error) { console.error("Unable to prune dispatch records:", error); }
    }, 3_600_000);
    timer.unref();
  }

  private window() {
    if (!this.accepted) {
      const data = read(files.window);
      this.accepted = data ? (JSON.parse(data) as WindowItem[]).filter(item => typeof item.turnId === "string") : [];
    }
    return this.accepted;
  }

  private saveWindow(value: WindowItem[]) {
    platform.createPrivateDirectory(dispatchDirectory);
    this.accepted = value;
    atomic(files.window, JSON.stringify(value));
  }

  private sweep(now: number) {
    if (now - this.lastSweep < 3_600_000) return;
    for (const filename of [files.rejected, files.passed]) {
      const old = read(filename);
      if (!old) continue;
      const kept = old.split("\n").filter(line => {
        try { return JSON.parse(line).at > now - RETENTION; } catch { return false; }
      });
      const next = kept.length ? kept.join("\n") + "\n" : "";
      if (next !== old) atomic(filename, next);
    }
    const old = this.window();
    const next = old.filter(item => this.keepWindowItem(item, now));
    if (next.length !== old.length) this.saveWindow(next);
    this.lastSweep = now;
  }

  private unfinished(item: WindowItem) {
    const meta = this.sessions.get(item.sessionId)?.meta;
    return !!(meta?.queue?.some(row => row.turn_id === item.turnId) ||
      (meta?.active_turn_id === item.turnId && meta.status && BUSY.has(meta.status)));
  }

  private keepWindowItem(item: WindowItem, now: number) {
    return item.at > now - WINDOW || (!item.retry && this.unfinished(item));
  }

  private prior(target: DispatchTarget, now: number) {
    if (!target.sessionId) return [];
    return this.window().filter(item => item.sessionId === target.sessionId &&
      (!item.retry || item.at > now - WINDOW) && this.unfinished(item));
  }

  private decide(binding: ClerkBinding, fp: string, payload: object, target: DispatchTarget, deadline: number): ClerkDecision {
    if (performance.now() >= deadline) fail("timeout");
    const cached = this.cache.get(fp);
    if (cached) {
      this.cache.delete(fp);
      this.cache.set(fp, cached);
      return { cached: true, result: Promise.resolve(cached) };
    }
    const existing = this.deciding.get(fp);
    if (existing) return { cached: false, result: existing };
    const result = within(deadline - CLERK_RETURN_MARGIN_MS, signal => this.runClerk(binding, JSON.stringify(payload), target, deadline, signal)).then(decision => {
      if (performance.now() >= deadline) fail("timeout");
      this.cache.set(fp, decision);
      if (this.cache.size > 1024) this.cache.delete(this.cache.keys().next().value!);
      this.clerk.mark(true);
      return decision;
    }).finally(() => this.deciding.delete(fp));
    this.deciding.set(fp, result);
    return { cached: false, result };
  }

  private async runClerk(binding: ClerkBinding, payload: string, target: DispatchTarget, deadline: number, signal: AbortSignal): Promise<Verdict> {
    for (let attempt = 1; ; attempt++) {
      if (performance.now() >= deadline || signal.aborted) fail("timeout");
      try {
        const response = await this.clerk.run(binding, DISPATCH_PROMPT, payload, 160, CLERK_TIMEOUT_MS, (model, usage) => {
          append(files.usage, { at: Date.now(), agent: "JaXon", task_id: "dispatch-gate", station_id: target.station?.station_id, model, ...usage });
        }, { deadline, totalTimeout: CLERK_TOTAL_MS, signal });
        const decision = verdict(response.text);
        if (signal.aborted || performance.now() >= deadline) fail("timeout");
        return decision;
      } catch (error) {
        const code = (error as { code?: unknown })?.code;
        if (attempt === CLERK_MAX_ATTEMPTS || (code !== "timeout" && code !== "clerk_transport" && code !== "invalid_json")) throw error;
      }
    }
  }

  apply(input: DispatchInput & { attachments?: readonly { type: string }[]; client_request_id?: string }, target: DispatchTarget,
    op: string, client: DispatchClient | undefined, call: (rendered?: string) => Promise<any>) {
    const invoke = () => this.checkAndDeliver(input, target, op, client, call);
    const key = target.sessionId;
    if (!key) return invoke();
    const previous = this.locks.get(key);
    const next = previous ? previous.then(invoke, invoke) : invoke();
    this.locks.set(key, next);
    return next.finally(() => { if (this.locks.get(key) === next) this.locks.delete(key); });
  }

  private async checkAndDeliver(input: Parameters<DispatchGateService["apply"]>[0], target: DispatchTarget,
    op: string, client: DispatchClient | undefined, call: (rendered?: string) => Promise<any>) {
    const started = performance.now(), now = Date.now();
    const mode = dispatchGate();
    const rendered = renderDispatch(input);
    const prompt = target.station || input.user_mandates || input.refs?.length || input.done_when?.length || input.limits ? rendered : undefined;
    const original = { text: input.prompt, refs: input.refs, done_when: input.done_when, limits: input.limits };
    const base = { at: now, decision_id: randomUUID(), source: "master", ...(client ? { client } : {}), op,
      request_id: input.client_request_id, gate_mode: mode, ruleset_version: DISPATCH_RULESET_VERSION,
      target: { agent: target.agent, station_id: target.station?.station_id, station_revision: target.station?.revision,
        session_id: target.sessionId } };
    const summary = () => ({ ...base, check_ms: performance.now() - started });
    const prior = this.prior(target, now);
    const priorTexts = prior.map(row => row.text);
    const mandates = input.user_mandates ?? [];
    const doneWhen = input.done_when ?? [];
    const findings: DispatchFinding[] = [];
    let clerkRejected = false, clerkCached = false, clerkFingerprint: string | undefined;
    let clerkFailure: ReturnType<typeof clerkFailureReason> | undefined;
    if (mode !== "off") {
      const renderedWithoutMandates = mandates.length ? renderDispatch({ ...input, user_mandates: undefined }) : rendered;
      findings.push(...inspectStructure({ text: input.prompt, doneWhen, mandates, renderedWithoutMandates, priorTexts, corpus: () => target.station ? [
        ...this.boards.dispatchBoardTexts(target.station, target.agent, now - DAY),
        ...this.outputs.otherRoleTexts(target.station, target.agent, this.sessions),
      ] : [] }));
      if (!findings.length && (input.refs?.length || input.limits?.size))
        findings.push(...await checkReferences(input, target.workspace, target.station, this.boards, this.sessions));
      if (!findings.length) {
        try {
          const deadline = performance.now() + CLERK_TOTAL_MS;
          const binding = resolveClerk();
          const norm = (value: string) => normalizeDispatchText(value).flat;
          const payload = { target_role: { agent: target.agent, description: target.description },
            active_turn_prior_texts: priorTexts.map(norm), dispatch: { text: norm(input.prompt), done_when: doneWhen.map(norm),
              user_mandates: mandates.map(norm), has_independent_size_limit: Boolean(input.limits?.size?.source) } };
          clerkFingerprint = sha(JSON.stringify([binding.id, payload]));
          const decision = this.decide(binding, clerkFingerprint, payload, target, deadline);
          clerkCached = decision.cached;
          const judged = await decision.result;
          if (performance.now() >= deadline) fail("timeout");
          clerkRejected = judged.rejected;
          findings.push(...judged.findings);
        } catch (error) {
          this.clerk.mark(false);
          clerkFailure = clerkFailureReason(error);
        }
      }
    }
    const auditedFindings = findings.map(item => mandates.length && (item.rule === "S2" || item.rule.startsWith("CLERK_") ||
      item.span.startsWith("user_mandates ")) ? { class: item.class, rule: item.rule, span: "" } : item);
    const checked = { ...summary(), clerk_cached: clerkCached, clerk_fingerprint: clerkFingerprint };
    const audit = { ...checked, original, active_turn_prior_texts: priorTexts, user_mandates_count: mandates.length };
    if (clerkFailure) {
      const code = "DISPATCH_GATE_UNAVAILABLE";
      const reason = clerkFailure;
      const needsHuman = reason === "auth_required" || reason === "not_ready";
      append(files.rejected, { ...audit, code, clerk_degraded: true, reason });
      fail(code, `semantic dispatch check failed because JaXon's clerk is unavailable (${reason}); the dispatch was not delivered.`,
        { reason, retryable: !needsHuman, ...(needsHuman ? { console_url: this.recoveryUrl(reason) } : {}) });
    }
    if (clerkRejected || findings.length) {
      const code = "DISPATCH_PRESCRIPTIVE";
      append(files.rejected, { ...audit, code, findings: auditedFindings });
      fail(code, MESSAGE, { findings, allowed: ALLOWED, fix: FIX });
    }
    const result = await call(prompt);
    if (result.delivery === "not_delivered") return result;
    const sessionId = result.session_id ?? target.sessionId;
    try {
      append(files.passed, { ...checked, target: { ...base.target, session_id: sessionId }, turn_id: result.turn_id,
        text_chars: Array.from(input.prompt).length, ref_count: input.refs?.length ?? 0,
        done_when_count: doneWhen.length, limit_count: Object.keys(input.limits ?? {}).length,
        user_mandates_count: mandates.length, clerk_degraded: false });
      if (sessionId && result.turn_id) {
        const at = Date.now();
        this.saveWindow([...this.window().map((item): WindowItem =>
          item.sessionId === sessionId && result.steered_turn_id === item.turnId && result.steered_turn_outcome === "aborted"
            ? { ...item, turnId: result.turn_id, retry: true, at: item.retry ? item.at : at } : item)
          .filter(item => this.keepWindowItem(item, at)), { sessionId, turnId: result.turn_id, at, text: input.prompt }]);
      }
      this.sweep(Date.now());
    } catch (error) { console.error("Unable to persist dispatch acceptance:", error); }
    return result;
  }

  usage() {
    const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } };
    for (const row of rows(files.usage)) {
      for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) total[key] += row[key] ?? 0;
      total.totalTokens += row.totalTokens ?? ((row.input ?? 0) + (row.output ?? 0) + (row.cacheRead ?? 0) + (row.cacheWrite ?? 0));
      total.cost.total += row.cost?.total ?? 0;
    }
    return total;
  }
}
