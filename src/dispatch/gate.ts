import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { ClerkRuntime, resolveClerk, type ClerkBinding, type ClerkTiming } from "../clerk/runtime.ts";
import { DISPATCH_PROMPT } from "../clerk/dispatch-prompt.ts";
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
const ALLOWED = "goal (text), user_mandates (explicit human instructions only), refs, done_when, limits (size needs an independent source).";
const FIX = "state the outcome you want in text and observable criteria in done_when; put literal human-user mandates in user_mandates; the member chooses the method and writes it on its own board.";
const MESSAGE = "this dispatch decides how the member should do the work.";
const files = {
  rejected: path.join(dispatchDirectory, "rejections.jsonl"),
  passed: path.join(dispatchDirectory, "dispatches.jsonl"),
  approved: path.join(dispatchDirectory, "approvals.jsonl"),
  window: path.join(dispatchDirectory, "window.json"),
  usage: path.join(dispatchDirectory, "clerk-usage.jsonl"),
};

export type DispatchClient = { name: string; version: string };
export type DispatchTarget = { agent: string; description: string; workspace: string; station?: StationRef; sessionId?: string };
type ClerkRun = { id: string; timing: ClerkTiming; result: Promise<DispatchFinding[]> };
type ClerkDecision = { cached: boolean; run?: ClerkRun; result: Promise<DispatchFinding[]> };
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

function verdict(text: string): DispatchFinding[] {
  const body = text.trim();
  const fenced = /^```(?:json)?[^\S\r\n]*\r?\n([\s\S]*?)\r?\n```$/i.exec(body);
  let value: any;
  try { value = JSON.parse(fenced?.[1] ?? body); }
  catch { return fail("invalid_json"); }
  if (typeof value?.pass !== "boolean" || !Array.isArray(value.findings) || value.pass !== (value.findings.length === 0) ||
    !value.findings.every((item: any) => item && typeof item.class === "string" && /^D[1-4]$/.test(item.class) &&
      (item.rule === undefined || item.rule === `CLERK_${item.class}`) && typeof item.span === "string" && item.span.trim()))
    return fail("invalid_json");
  return value.findings.map(({ class: category, span, reason }: { class: ClerkClass; span: string; reason?: unknown }): DispatchFinding =>
    ({ class: category, rule: `CLERK_${category}`, span, ...(typeof reason === "string" ? { reason } : {}) }));
}

export class DispatchGateService {
  private readonly outputs = new DispatchOutputIndex();
  private readonly cache = new Map<string, DispatchFinding[]>();
  private readonly deciding = new Map<string, ClerkRun>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private accepted?: WindowItem[];
  private lastSweep = -Infinity;

  private readonly boards: BoardStore;
  private readonly sessions: SessionSources;
  private readonly clerk: ClerkRuntime;

  constructor(boards: BoardStore, sessions: SessionSources, clerk: ClerkRuntime) {
    this.boards = boards;
    this.sessions = sessions;
    this.clerk = clerk;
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
    for (const filename of [files.rejected, files.passed, files.approved]) {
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

  private decide(binding: ClerkBinding, fp: string, payload: object, target: DispatchTarget): ClerkDecision {
    const cached = this.cache.get(fp);
    if (cached) {
      this.cache.delete(fp);
      this.cache.set(fp, cached);
      return { cached: true, result: Promise.resolve(cached) };
    }
    const existing = this.deciding.get(fp);
    if (existing) return { cached: false, run: existing, result: existing.result };
    const timing: ClerkTiming = { budget_ms: CLERK_TIMEOUT_MS };
    const result = this.clerk.run(binding, DISPATCH_PROMPT, JSON.stringify(payload), 160, CLERK_TIMEOUT_MS, (model, usage) => {
      append(files.usage, { at: Date.now(), agent: "JaXon", task_id: "dispatch-gate", station_id: target.station?.station_id, model, ...usage });
    }, timing).then(response => {
      const findings = verdict(response.text);
      if (findings.length) {
        this.cache.set(fp, findings);
        if (this.cache.size > 1024) this.cache.delete(this.cache.keys().next().value!);
      }
      this.clerk.mark(binding, true);
      return findings;
    }).catch(error => { this.clerk.mark(binding, false); throw error; }).finally(() => this.deciding.delete(fp));
    const run = { id: randomUUID(), timing, result };
    this.deciding.set(fp, run);
    return { cached: false, run, result };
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
      request_id: input.client_request_id, mode, ruleset_version: DISPATCH_RULESET_VERSION,
      target: { agent: target.agent, station_id: target.station?.station_id, station_revision: target.station?.revision,
        session_id: target.sessionId } };
    const summary = () => ({ ...base, check_ms: performance.now() - started });
    const prior = this.prior(target, now);
    const priorTexts = prior.map(row => row.text);
    const mandates = input.user_mandates ?? [];
    const doneWhen = input.done_when ?? [];
    const findings: DispatchFinding[] = [];
    let clerkCached = false, clerkFingerprint: string | undefined, clerkFailure: string | undefined;
    let clerkRun: ClerkRun | undefined;
    if (mode !== "off") {
      findings.push(...inspectStructure({ text: input.prompt, doneWhen, mandates, rendered, priorTexts, corpus: () => target.station ? [
        ...this.boards.dispatchBoardTexts(target.station, target.agent, now - DAY),
        ...this.outputs.otherRoleTexts(target.station, target.agent, this.sessions),
      ] : [] }));
      if (!findings.length && (input.refs?.length || input.limits?.size))
        findings.push(...await checkReferences(input, target.workspace, target.station, this.boards, this.sessions));
      if (input.attachments?.some(item => item.type === "text_file"))
        findings.push({ rule: "S4", span: "attachments.text_file", reason: "use_file_reference" });
      if (!findings.length) {
        try {
          const binding = resolveClerk();
          const norm = (value: string) => normalizeDispatchText(value).flat;
          const payload = { target_role: { agent: target.agent, description: target.description },
            active_turn_prior_texts: priorTexts.map(norm), dispatch: { text: norm(input.prompt), done_when: doneWhen.map(norm),
              user_mandates: [], has_independent_size_limit: Boolean(input.limits?.size?.source) } };
          clerkFingerprint = sha(JSON.stringify([binding.id, payload]));
          const decision = this.decide(binding, clerkFingerprint, payload, target);
          clerkCached = decision.cached;
          clerkRun = decision.run;
          findings.push(...await decision.result);
        } catch (error) {
          const code = (error as { code?: string })?.code;
          clerkFailure = code && ["NEEDS_HUMAN_AUTH", "timeout", "invalid_json", "unparseable"].includes(code) ? code : "clerk_unavailable";
        }
      }
    }
    const auditedFindings = findings.map(item => mandates.length && (item.rule === "S2" || item.span.startsWith("user_mandates "))
      ? { ...item, span: "" } : item);
    const checked = { ...summary(), clerk_cached: clerkCached, clerk_fingerprint: clerkFingerprint };
    const audit = { ...checked, clerk_run_id: clerkRun?.id, clerk_timing: clerkRun?.timing,
      original, active_turn_prior_texts: priorTexts,
      attachment_types: input.attachments?.map(item => item.type), mandate_count: mandates.length,
      mandate_sha256: mandates.length ? sha(JSON.stringify(mandates)) : undefined };
    if (clerkFailure) {
      const code = "DISPATCH_CLERK_UNAVAILABLE";
      append(files.rejected, { ...audit, code, clerk_degraded: true, reason: clerkFailure });
      fail(code, clerkFailure, { reason: clerkFailure, retryable: true });
    }
    if (findings.length) {
      const code = "DISPATCH_PRESCRIPTIVE";
      append(files.rejected, { ...audit, code, findings: auditedFindings });
      fail(code, MESSAGE, { findings, allowed: ALLOWED, fix: FIX });
    }
    append(files.approved, audit);
    const result = await call(prompt);
    if (result.delivery === "not_delivered") return result;
    const sessionId = result.session_id ?? target.sessionId;
    try {
      append(files.passed, { ...checked, target: { ...base.target, session_id: sessionId }, turn_id: result.turn_id,
        text_chars: Array.from(input.prompt).length, ref_count: input.refs?.length ?? 0,
        done_when_count: doneWhen.length, limit_count: Object.keys(input.limits ?? {}).length, clerk_degraded: false });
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
