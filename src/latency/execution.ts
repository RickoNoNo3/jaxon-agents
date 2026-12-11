import * as fs from "node:fs/promises";
import * as path from "node:path";
import { STATE } from "../root.ts";

export const CHAT_EXECUTION_MS = 86_400_000;
export const CLERK_EXECUTION_MS = 60_000;
export const monotonicMs = () => Number(process.hrtime.bigint()) / 1e6;

type Execution = {
  path: "chat" | "dispatch" | "topic" | "prompt_review";
  execution_budget_ms: number;
  started_at: number;
  deadline_at: number;
  start: number;
  deadline: number;
  network_recovery_unverified?: true;
};
type Result = "completed" | "failed" | "cancelled" | "deadline_exceeded" | "not_delivered";

export class ExecutionDiagnostics {
  private readonly recent: Record<string, unknown>[] = [];

  start(path: Execution["path"], start = monotonicMs(), started_at = Date.now()): Execution {
    const execution_budget_ms = path === "chat" ? CHAT_EXECUTION_MS : CLERK_EXECUTION_MS;
    return { path, execution_budget_ms, started_at, deadline_at: started_at + execution_budget_ms,
      start, deadline: start + execution_budget_ms };
  }

  finish(execution: Execution, outcome: Result, retries: number | null, end = monotonicMs()) {
    const { start, deadline: _deadline, ...diagnostic } = execution;
    this.recent.push({ ...diagnostic, elapsed_ms: Math.max(0, Math.ceil(end - start)), retries, outcome });
    if (this.recent.length > 128) this.recent.shift();
  }

  async snapshot() {
    let agents: unknown[] = [];
    try {
      const history = JSON.parse(await fs.readFile(path.join(STATE, "agent-latency.json"), "utf8"));
      agents = Object.entries(history?.identities ?? {}).map(([agent_key, value]) => ({ agent_key, ...(value as object) }));
    } catch { /* Historical diagnostics cannot prevent access to the current execution records. */ }
    return { agents, recent_executions: this.recent.slice() };
  }
}
