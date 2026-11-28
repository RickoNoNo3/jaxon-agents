import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { fail } from "../ops/errors.ts";
import { platform } from "../platform/index.ts";
import type { BoardStore } from "../stations/boards.ts";
import { atomic, type StationRef } from "../stations/station-store.ts";
import { dispatchDirectory, dispatchGate } from "./settings.ts";
import { renderDispatch, type DispatchInput } from "./envelope.ts";
import { DISPATCH_RULESET_VERSION, blocksDispatch, inspectDispatch, type DispatchFinding } from "./rules.ts";
import { checkReferences, DispatchOutputIndex, type SessionSources } from "./references.ts";

const DAY = 24 * 60 * 60 * 1000;
const WINDOW = 10 * 60 * 1000;
const RETENTION = 7 * DAY;
const ALLOWED = "goal (text), refs, done_when, limits (size needs an independent source).";
const FIX = "state the outcome you want and how you will judge it; the member chooses the method and writes it on its own board.";
const MESSAGE = "this dispatch decides how the member should do the work.";
const files = {
  rejected: path.join(dispatchDirectory, "rejections.jsonl"),
  passed: path.join(dispatchDirectory, "dispatches.jsonl"),
  window: path.join(dispatchDirectory, "window.json"),
};

export type DispatchClient = { name: string; version: string };
export type DispatchTarget = { agent: string; workspace: string; station?: StationRef; sessionId?: string };
type WindowItem = { sessionId: string; at: number; text: string };
type Rejected = { at: number; request_key: string; request_sha: string; hard_only?: true; findings: DispatchFinding[] };
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

function read(filename: string) {
  try { return fs.readFileSync(filename, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; }
}

function append(filename: string, record: object) {
  platform.createPrivateDirectory(dispatchDirectory);
  fs.appendFileSync(filename, JSON.stringify(record) + "\n", { mode: platform.privateFileMode });
}

export class DispatchGateService {
  private readonly outputs = new DispatchOutputIndex();
  private accepted?: WindowItem[];
  private readonly pending = new Set<WindowItem>();
  private readonly rejected = new Map<string, Rejected>();
  private lastSweep = -Infinity;

  private readonly boards: BoardStore;
  private readonly sessions: SessionSources;

  constructor(boards: BoardStore, sessions: SessionSources) {
    this.boards = boards;
    this.sessions = sessions;
    const timer = setInterval(() => {
      try { this.sweep(Date.now()); }
      catch (error) { console.error("Unable to prune dispatch records:", error); }
    }, 60 * 60 * 1000);
    timer.unref();
  }

  private window() {
    if (this.accepted === undefined) {
      const data = read(files.window);
      this.accepted = data ? JSON.parse(data) : [];
    }
    return this.accepted!;
  }

  private saveWindow(value: WindowItem[]) {
    platform.createPrivateDirectory(dispatchDirectory);
    atomic(files.window, JSON.stringify(value));
    this.accepted = value;
  }

  private sweep(now: number) {
    // Logical checks filter on every use. Compact the physical files periodically.
    if (now - this.lastSweep < 60 * 60 * 1000) return;
    for (const filename of [files.rejected, files.passed]) {
      const old = read(filename);
      if (!old) continue;
      if (filename === files.rejected) this.rejected.clear();
      const kept = old.split("\n").filter(line => {
        try {
          const row = JSON.parse(line);
          if (row.at <= now - RETENTION || typeof row.at !== "number") return false;
          if (filename === files.rejected && row.request_key && row.request_sha) this.rejected.set(row.request_key, row);
          return true;
        } catch { return false; }
      });
      const next = kept.length ? kept.join("\n") + "\n" : "";
      if (next !== old) atomic(filename, next);
    }
    const old = this.window();
    const next = old.filter(item => item.at > now - WINDOW);
    if (next.length !== old.length) this.saveWindow(next);
    this.lastSweep = now;
  }

  async apply(input: DispatchInput & { attachments?: readonly { type: string }[]; client_request_id?: string }, target: DispatchTarget,
    op: string, client: DispatchClient | undefined, call: (rendered?: string) => Promise<any>) {
    const started = performance.now();
    const mode = dispatchGate();
    this.sweep(Date.now());
    const { client_request_id, ...args } = input;
    const retry = client_request_id ? { request_key: sha(client_request_id), request_sha: sha(op + "\0" + JSON.stringify(args)) } : undefined;
    const previous = retry && this.rejected.get(retry.request_key);
    if (mode === "enforce" && target.station && previous && previous.at > Date.now() - RETENTION) {
      if (previous.request_sha !== retry!.request_sha) fail("REQUEST_ID_CONFLICT", client_request_id);
      if (previous.hard_only) fail("DISPATCH_PRESCRIPTIVE", MESSAGE, { findings: previous.findings, allowed: ALLOWED, fix: FIX });
    }
    const rendered = renderDispatch(input);
    const prompt = target.station || input.refs?.length || input.done_when?.length || input.limits ? rendered : undefined;
    if (mode === "off") return call(prompt);
    const refs = await checkReferences(input, target.workspace, target.station, this.boards, this.sessions);
    // In-band text files would turn references back into pasted instructions. Images are unaffected.
    if (target.station && input.attachments?.some(item => item.type === "text_file"))
      refs.push({ rule: "R8", span: "attachments.text_file", reason: "use_file_reference" });
    const now = Date.now();
    const priorTexts = target.sessionId ? [...this.window(), ...this.pending]
      .filter(item => item.sessionId === target.sessionId && item.at > now - WINDOW).map(item => item.text) : [];
    const otherRoleTexts = target.station ? [
      ...this.boards.dispatchBoardTexts(target.station, target.agent, now - DAY),
      ...this.outputs.otherRoleTexts(target.station, target.agent, this.sessions),
    ] : [];
    const findings: DispatchFinding[] = [...inspectDispatch({ text: input.prompt, rendered, doneWhen: input.done_when ?? [],
      priorTexts, otherRoleTexts }, true), ...refs];
    const summary = { at: now, source: "master", ...(client ? { client } : {}), op, ruleset_version: DISPATCH_RULESET_VERSION,
      check_ms: performance.now() - started,
      target: { agent: target.agent, station_id: target.station?.station_id, session_id: target.sessionId } };
    const advice = { findings, allowed: ALLOWED, fix: FIX };
    if (mode === "enforce" && target.station) {
      const blocking = findings.filter(blocksDispatch);
      if (blocking.length) {
        const { prompt: text, refs, done_when, limits } = input;
        const rejected = { hard_only: true as const, findings: blocking };
        append(files.rejected, { ...summary, ...retry, ...rejected, original: { text, refs, done_when, limits } });
        if (retry) this.rejected.set(retry.request_key, { at: now, ...retry, ...rejected });
        fail("DISPATCH_PRESCRIPTIVE", MESSAGE, { ...advice, findings: blocking });
      }
    }
    const advisory = findings.length ? { code: "DISPATCH_PRESCRIPTIVE", ...advice } : undefined;
    const pending = target.sessionId ? { sessionId: target.sessionId, at: now, text: input.prompt } : undefined;
    if (pending) this.pending.add(pending);
    try {
      const result = await call(prompt);
      const sessionId = result.session_id ?? target.sessionId;
      try {
        append(files.passed, { ...summary,
          target: { agent: target.agent, station_id: target.station?.station_id, session_id: sessionId },
          text_chars: Array.from(input.prompt).length, ref_count: input.refs?.length ?? 0,
          done_when_count: input.done_when?.length ?? 0, limit_count: Object.keys(input.limits ?? {}).length,
          ...(advisory ? { advisory: findings.map(({ rule, reason }) => ({ rule, reason })) } : {}) });
      } catch (error) {
        // Allocation already happened; do not turn this into a false delivery failure.
        console.error("Unable to persist dispatch acceptance:", error);
      }
      if (sessionId && result.turn_id && result.delivery !== "not_delivered") {
        const at = Date.now();
        try { this.saveWindow([...this.window().filter(item => item.at > at - WINDOW), { sessionId, at, text: input.prompt }]); }
        catch (error) {
          // Do not report failure to a caller after the turn has already been allocated.
          this.window().push({ sessionId, at, text: input.prompt });
          console.error("Unable to persist dispatch window:", error);
        }
      }
      return advisory ? { ...result, advisory } : result;
    } finally { if (pending) this.pending.delete(pending); }
  }
}
