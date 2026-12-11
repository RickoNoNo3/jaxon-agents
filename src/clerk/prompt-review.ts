import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { platform } from "../platform/index.ts";
import { atomic } from "../stations/station-store.ts";
import { fail } from "../ops/errors.ts";
import { PROMPT_REVIEW_SYSTEM } from "./prompt-review-prompt.ts";
import { resolveClerk, type ClerkRuntime } from "./runtime.ts";

const finding = z.strictObject({
  category: z.enum(["contradiction", "unresolved_reference", "ambiguity", "lost_constraint", "opaque_abbreviation"]),
  location: z.string().trim().min(1).max(240),
  correction: z.string().trim().min(1).max(600),
});
const verdict = z.discriminatedUnion("result", [
  z.strictObject({ result: z.literal("pass") }),
  z.strictObject({ result: z.literal("flagged"), findings: z.array(finding).min(1).max(12) }),
]);
const digest = (v: string) => createHash("sha256").update(v).digest("hex");
const retention = 30 * 24 * 60 * 60 * 1000;
export const promptReviewWarning = { code: "PROCESS_NOT_COMPLETED", source: "prompt_review", message: "Process not completed." } as const;
export const promptReviewWarningSchema = z.object({ code: z.literal(promptReviewWarning.code), source: z.literal(promptReviewWarning.source), message: z.literal(promptReviewWarning.message) });
const reviewTarget = z.enum(["station_md", "local_prompt", "master_board", "member_board"]);
export type ReviewCandidate = { target: { field: z.infer<typeof reviewTarget>; owner?: string; session_id?: string }; candidate: string };
type ReviewScope = { station_id: string; config_version: string; context_version: string; source: "master" | "member" | "jaxon" | "console_api" | "console_browser" };
type Audit = ReviewScope & { at: number; target: ReviewCandidate["target"]; candidate_sha256: string;
  result: "pass" | "flagged" | "fault"; findings?: { category: z.infer<typeof finding>["category"]; location_sha256: string }[] };
type Decision = { findings: (z.infer<typeof finding> & { target: ReviewCandidate["target"] })[]; fault: boolean };

export class PromptReview {
  private readonly clerk: ClerkRuntime;
  private readonly directory: string;
  constructor(clerk: ClerkRuntime, directory: string) {
    this.clerk = clerk;
    this.directory = directory;
    this.sweep();
    const timer = setInterval(() => this.sweep(), 3_600_000);
    timer.unref();
  }

  private file(station: string) { return path.join(this.directory, `${station}.jsonl`); }

  private sweep() {
    try {
      if (!fs.existsSync(this.directory)) return;
      for (const file of fs.readdirSync(this.directory)) {
        if (!/^stn_[a-f0-9]{32}\.jsonl$/.test(file)) continue;
        const filename = path.join(this.directory, file);
        const { rows, dropped } = this.readFile(filename);
        if (!rows.length) fs.rmSync(filename, { force: true });
        else if (dropped) atomic(filename, rows.map(row => JSON.stringify(row) + "\n").join(""));
      }
    } catch (error) { console.error("prompt_review_audit_sweep", (error as NodeJS.ErrnoException)?.code); }
  }

  private readFile(file: string) {
    let text: string;
    try { text = fs.readFileSync(file, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { rows: [], dropped: false }; throw error; }
    const cutoff = Date.now() - retention;
    const lines = text.split("\n").filter(Boolean);
    const rows = lines.flatMap(line => {
      try { const row = JSON.parse(line) as Audit; return row.at > cutoff ? [row] : []; }
      catch { return []; }
    });
    return { rows, dropped: rows.length !== lines.length };
  }

  list(station: string) { return this.readFile(this.file(station)).rows; }

  private append(row: Audit) {
    try {
      platform.createPrivateDirectory(this.directory);
      fs.appendFileSync(this.file(row.station_id), JSON.stringify(row) + "\n", { mode: platform.privateFileMode, flush: true });
    } catch (error) { console.error("prompt_review_audit_append", (error as NodeJS.ErrnoException)?.code); }
  }

  async check(scope: ReviewScope, candidates: ReviewCandidate[], context: (target: ReviewCandidate["target"]) => unknown,
    signal?: AbortSignal): Promise<Decision> {
    const decision: Decision = { findings: [], fault: false };
    for (const { target, candidate } of candidates) {
      signal?.throwIfAborted();
      const common = { ...scope, at: Date.now(), target, candidate_sha256: digest(candidate) };
      const input = JSON.stringify({ target, candidate, context: context(target) });
      try {
        const result = await this.clerk.run(resolveClerk(), PROMPT_REVIEW_SYSTEM, input, 1200, () => {}, text => {
          const value = verdict.safeParse(JSON.parse(text));
          if (!value.success) return fail("invalid_json");
          return value.data;
        }, { path: "prompt_review", signal });
        this.clerk.mark(true);
        if (result.result === "pass") this.append({ ...common, result: "pass" });
        else {
          decision.findings.push(...result.findings.map(item => ({ ...item, target })));
          this.append({ ...common, result: "flagged", findings: result.findings.map(({ category, location }) => ({ category, location_sha256: digest(location) })) });
        }
      } catch {
        signal?.throwIfAborted();
        decision.fault = true;
        this.clerk.mark(false);
        this.append({ ...common, result: "fault" });
      }
    }
    return decision;
  }
}

export function enforceReview(decision?: Decision) {
  if (decision?.findings.length) fail("PROMPT_REVIEW_FLAGGED", "", { findings: decision.findings });
}

export function withReviewWarning<T extends Record<string, any>>(result: T, decision?: Decision) {
  if (!decision?.fault) return result;
  const { warning, warnings = [] } = result;
  return { ...result, warning: promptReviewWarning.message, warnings: [...warnings, ...(warning ? [warning] : []), promptReviewWarning] };
}
