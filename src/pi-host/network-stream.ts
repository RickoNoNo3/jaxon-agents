import { performance } from "node:perf_hooks";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { AttemptBudget, NETWORK_BACKOFF_MS, NETWORK_CONNECT_MAX_MS, isNetworkFailure, networkFailureReason,
  type AttemptClaim, type NetworkFailureReason } from "../latency/network.ts";
import { NETWORK_LATENCY_PREFIX, type LatencyLearning } from "../latency/learning.ts";

const RETRY_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
const FAILURE_TOKEN: Record<NetworkFailureReason, string> = {
  network: "JAXON_NETWORK",
  network_connect_timeout: "JAXON_NETWORK_CONNECT_TIMEOUT",
  network_resume_timeout: "JAXON_NETWORK_RESUME_TIMEOUT",
  network_resume_mismatch: "JAXON_NETWORK_RESUME_MISMATCH",
};

function failureMessage(model: any, reason: NetworkFailureReason | "network_unresumable" | "budget_exhausted" | "aborted") {
  const token = reason === "network_unresumable" ? "JAXON_NETWORK_UNRESUMABLE" : reason === "aborted" ? "AbortError"
    : reason === "budget_exhausted" ? "JAXON_ATTEMPT_BUDGET_EXHAUSTED" : FAILURE_TOKEN[reason];
  return {
    role: "assistant", content: [], api: model?.api ?? "unknown", provider: model?.provider ?? "unknown", model: model?.id ?? "unknown",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: reason === "aborted" ? "aborted" : "error", errorMessage: token, timestamp: Date.now(),
  };
}

type Current = { claim: AttemptClaim; sawStream: boolean; started: number };
export type ManagedRetryPlan = {
  reason: "network_connect" | "non_network";
  attempt: number;
  max_attempts: 5;
  delay_ms: number;
  network_attempt?: number;
};

/**
 * Pi 1.6 has no provider-neutral block cursor. This wrapper therefore permits automatic
 * reconnection only before the first stream event. Once streaming started it fails closed
 * instead of replaying a request or a tool action (PLAN §28.3/§28.4).
 */
export class ChatNetworkRecovery {
  readonly budget = new AttemptBudget();
  private retries = 0;
  private current?: Current;
  private pendingNetwork = false;

  private readonly sourceKey: string;
  private readonly latency: LatencyLearning;
  private readonly emit: (type: string, data: Record<string, unknown>) => void;

  constructor(sourceKey: string, latency: LatencyLearning, emit: (type: string, data: Record<string, unknown>) => void) {
    this.sourceKey = sourceKey;
    this.latency = latency;
    this.emit = emit;
  }

  get retryCount() { return this.retries; }
  get sawStream() { return this.current?.sawStream ?? false; }

  stream(original: (...args: any[]) => any, model: any, context: any, options: any): any {
    const networkRecovery = this.pendingNetwork;
    this.pendingNetwork = false;
    const claim = this.budget.claim(networkRecovery ? "network_recovery" : "model");
    if (!claim) {
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "error", error: failureMessage(model, "budget_exhausted") } as any);
      return stream;
    }
    const current: Current = { claim, sawStream: false, started: performance.now() };
    this.current = current;
    const output = createAssistantMessageEventStream();
    const controller = new AbortController();
    const outer = options?.signal as AbortSignal | undefined;
    const abort = () => controller.abort();
    if (outer?.aborted) controller.abort();
    else outer?.addEventListener("abort", abort, { once: true });
    let connected = false;
    let connectExpired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clear = () => { if (timer) clearTimeout(timer); timer = undefined; };
    const pushFailure = (reason: NetworkFailureReason | "network_unresumable" | "aborted") => {
      clear();
      output.push({ type: "error", error: failureMessage(model, reason) } as any);
    };

    void Promise.resolve().then(async () => {
      // The claim is already fixed; a slow diagnostic read can never create another attempt.
      const tolerance = await this.latency.peekNetworkTolerance(`${NETWORK_LATENCY_PREFIX}${this.sourceKey}`).catch(() => NETWORK_CONNECT_MAX_MS);
      current.started = performance.now();
      this.emit("network_attempt_start", { attempt: claim.attempt,
        ...(claim.network_attempt === undefined ? {} : { network_attempt: claim.network_attempt }), tolerance_ms: tolerance });
      timer = setTimeout(() => {
        if (connected) return;
        if (outer?.aborted) { pushFailure("aborted"); return; }
        connectExpired = true;
        controller.abort();
        pushFailure("network_connect_timeout");
      }, Math.max(1, Math.min(NETWORK_CONNECT_MAX_MS, tolerance)));
      try {
        // JaXon owns every real outbound attempt; provider/SDK retry loops must not dial behind this counter.
        const source = await original(model, context, { ...options, signal: controller.signal, maxRetries: 0,
          ...(model?.api === "openai-codex-responses" ? { transport: "sse" } : {}) });
        for await (const event of source) {
          if (connectExpired) break;
          if (!connected) {
            connected = true;
            clear();
            if (event.type !== "error") {
              const elapsed = Math.max(0, performance.now() - current.started);
              this.emit("network_first_event", { attempt: claim.attempt, elapsed_ms: elapsed,
                network_key: `${NETWORK_LATENCY_PREFIX}${this.sourceKey}` });
            }
          }
          if (event.type !== "error" && event.type !== "done") current.sawStream = true;
          if (event.type === "error" && isNetworkFailure(event.error)) {
            if (current.sawStream) {
              event.error.errorMessage = "JAXON_NETWORK_UNRESUMABLE";
            }
          }
          output.push(event);
        }
        if (!connected && !connectExpired) {
          // A stream that ends without any protocol event is an interrupted connection, not an empty answer.
          pushFailure("network");
        }
      } catch (error) {
        if (connectExpired) return;
        if (outer?.aborted) { pushFailure("aborted"); return; }
        if (isNetworkFailure(error)) {
          pushFailure(current.sawStream ? "network_unresumable" : networkFailureReason(error));
        } else {
          clear();
          const message = failureMessage(model, "network");
          message.errorMessage = error instanceof Error ? error.message : String(error);
          output.push({ type: "error", error: message } as any);
        }
      } finally {
        clear();
        outer?.removeEventListener("abort", abort);
      }
    }).catch(error => {
      clear();
      const message = failureMessage(model, "network");
      message.errorMessage = error instanceof Error ? error.message : String(error);
      output.push({ type: "error", error: message } as any);
    });
    return output;
  }

  canRetry(error: unknown): boolean {
    if (this.retries >= 5 || this.budget.exhausted ||
      String((error as { errorMessage?: unknown })?.errorMessage ?? "").includes("JAXON_NETWORK_UNRESUMABLE")) return false;
    const network = isNetworkFailure(error) || isNetworkFailure((error as { errorMessage?: unknown })?.errorMessage);
    return !network || !this.sawStream;
  }

  planRetry(error: unknown): ManagedRetryPlan | undefined {
    if (!this.canRetry(error)) return undefined;
    const network = isNetworkFailure(error) || isNetworkFailure((error as { errorMessage?: unknown })?.errorMessage);
    if (network) {
      // No stable block/offset cursor is exposed by Pi. Never turn a started stream into a full-request replay.
      const next = this.budget.nextNetworkDelay();
      if (!next) return undefined;
      this.pendingNetwork = true;
      return { reason: "network_connect", attempt: this.retries + 1, max_attempts: 5,
        delay_ms: NETWORK_BACKOFF_MS[next.network_attempt - 1]!, network_attempt: next.network_attempt };
    }
    this.pendingNetwork = false;
    return { reason: "non_network", attempt: this.retries + 1, max_attempts: 5, delay_ms: RETRY_BACKOFF_MS[this.retries]! };
  }

  committedRetry() { this.retries++; }
}
