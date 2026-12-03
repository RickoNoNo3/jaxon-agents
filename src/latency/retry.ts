import { setTimeout as sleep } from "node:timers/promises";
import { performance } from "node:perf_hooks";

export const RETRIES = 5;
export const RETRY_BASE_MS = 1_000;

export async function retryBackoff(retry: number, signal?: AbortSignal) {
  const due = performance.now() + RETRY_BASE_MS * 2 ** (retry - 1);
  for (;;) {
    signal?.throwIfAborted();
    const remaining = due - performance.now();
    if (remaining <= 0) return;
    await sleep(Math.ceil(remaining), undefined, { signal });
  }
}
