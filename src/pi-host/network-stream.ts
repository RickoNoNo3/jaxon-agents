import { performance } from "node:perf_hooks";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { NETWORK_BACKOFF_MS, NETWORK_CONNECT_MAX_MS, isNetworkFailure, networkFailureReason,
  type NetworkFailureReason } from "../latency/network.ts";
import { NETWORK_LATENCY_PREFIX, type LatencyLearning } from "../latency/learning.ts";

const RETRY_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
const FAILURE_TOKEN: Record<NetworkFailureReason, string> = {
  network: "JAXON_NETWORK",
  network_connect_timeout: "JAXON_NETWORK_CONNECT_TIMEOUT",
  network_resume_timeout: "JAXON_NETWORK_RESUME_TIMEOUT",
  network_resume_mismatch: "JAXON_NETWORK_RESUME_MISMATCH",
};

function failureMessage(model: any, reason: NetworkFailureReason | "network_unresumable" | "aborted") {
  const token = reason === "network_unresumable" ? "JAXON_NETWORK_UNRESUMABLE" : reason === "aborted" ? "AbortError"
    : FAILURE_TOKEN[reason];
  return {
    role: "assistant", content: [], api: model?.api ?? "unknown", provider: model?.provider ?? "unknown", model: model?.id ?? "unknown",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: reason === "aborted" ? "aborted" : "error", errorMessage: token, timestamp: Date.now(),
  };
}

type Current = { sawStream: boolean; started: number };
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
  private requests = 0;
  private retries = 0;
  private networkRetries = 0;
  private current?: Current;
  private pendingRetry?: ManagedRetryPlan;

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
    const current: Current = { sawStream: false, started: performance.now() };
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
      const retry = this.pendingRetry;
      this.pendingRetry = undefined;
      const networkAttempt = retry?.network_attempt;
      const tolerance = networkAttempt === undefined
        ? await this.latency.peekNetworkTolerance(`${NETWORK_LATENCY_PREFIX}${this.sourceKey}`).catch(() => NETWORK_CONNECT_MAX_MS)
        : NETWORK_CONNECT_MAX_MS;
      if (outer?.aborted) {
        outer.removeEventListener("abort", abort);
        pushFailure("aborted");
        return;
      }
      const attempt = ++this.requests;
      if (retry) this.retries++;
      if (networkAttempt !== undefined) this.networkRetries++;
      current.started = performance.now();
      const connectDeadline = current.started + tolerance;
      this.emit("network_attempt_start", { attempt,
        ...(networkAttempt === undefined ? {} : { network_attempt: networkAttempt }), tolerance_ms: tolerance });
      const expire = () => {
        connectExpired = true;
        controller.abort();
        pushFailure("network_connect_timeout");
      };
      timer = setTimeout(() => {
        if (connected) return;
        if (outer?.aborted) { pushFailure("aborted"); return; }
        expire();
      }, Math.max(1, Math.ceil(connectDeadline - performance.now())));
      try {
        // JaXon owns every real outbound attempt; provider/SDK retry loops must not dial behind this counter.
        const source = await original(model, context, { ...options, signal: controller.signal, maxRetries: 0,
          ...(model?.api === "openai-codex-responses" ? { transport: "sse" } : {}) });
        for await (const event of source) {
          if (connectExpired) break;
          if (!connected) {
            if (performance.now() >= connectDeadline && !outer?.aborted) { expire(); break; }
            connected = true;
            clear();
            if (event.type !== "error") {
              const elapsed = Math.max(0, performance.now() - current.started);
              this.emit("network_first_event", { attempt, elapsed_ms: elapsed,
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
    if (this.retries >= NETWORK_BACKOFF_MS.length ||
      String((error as { errorMessage?: unknown })?.errorMessage ?? "").includes("JAXON_NETWORK_UNRESUMABLE")) return false;
    const network = isNetworkFailure(error) || isNetworkFailure((error as { errorMessage?: unknown })?.errorMessage);
    return !network || !this.sawStream;
  }

  planRetry(error: unknown): ManagedRetryPlan | undefined {
    if (!this.canRetry(error)) return undefined;
    const network = isNetworkFailure(error) || isNetworkFailure((error as { errorMessage?: unknown })?.errorMessage);
    if (network) {
      // No stable block/offset cursor is exposed by Pi. Never turn a started stream into a full-request replay.
      const networkAttempt = this.networkRetries + 1;
      return { reason: "network_connect", attempt: this.retries + 1, max_attempts: 5,
        delay_ms: NETWORK_BACKOFF_MS[this.networkRetries]!, network_attempt: networkAttempt };
    }
    return { reason: "non_network", attempt: this.retries + 1, max_attempts: 5, delay_ms: RETRY_BACKOFF_MS[this.retries]! };
  }

  armRetry(plan: ManagedRetryPlan) { this.pendingRetry = plan; }
}
