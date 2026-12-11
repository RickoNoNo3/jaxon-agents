import type { JaXonCaller } from "./promise.ts";
import { performance } from 'node:perf_hooks';
import type { BlockedWarningObserver } from '../dispatch/blocked-observation.ts';

/** Node timers above signed 32-bit range fire after 1 ms instead. */
export function deadline(ms: number, done: () => void) {
  const start = performance.now();
  let timer: NodeJS.Timeout;
  function arm() {
    const remaining = ms - (performance.now() - start);
    if (remaining <= 0) done();
    else timer = setTimeout(arm, Math.min(Math.ceil(remaining), 0x7fffffff));
  }
  timer = setTimeout(arm, Math.min(Math.ceil(ms), 0x7fffffff));
  return () => clearTimeout(timer);
}

export type CheckpointEvent = { seq: number; sessionId?: string; agent?: string } & (
  | { kind: 'board_update'; board: { owner: string; version: number; updated_by: unknown } }
  | { kind: 'cue'; cue: { from: unknown; to: unknown; session_id?: string; delivery: string; reason?: string; message?: string } }
  | { kind: 'cue_exhaustion'; journalEnd: number }
  | { kind: 'session_change'; sessionId: string; agent: string; status: string; last_turn_outcome?: string; turnEnd?: boolean }
  | { kind: 'external_intervention'; sessionId: string; agent: string; human: boolean; preview?: string }
);

export interface WaitOptions {
  /** Identifies the MCP connection for per-caller activity watermarks and dispatch provenance. */
  callerId?: string;
  trustedMaster?: boolean;
  jaxonCaller?: JaXonCaller;
  attachmentPrincipal?: string;
  observationRequestId?: string;
  blockedWarningObserver?: BlockedWarningObserver;
  checkpointFeed?: { cursor(): number; subscribe(notify: () => void): () => void; since(cursor: number): readonly CheckpointEvent[] };
  /** Covers unread durable Station events that predate the current wait/feed. */
  hasPendingStationEvents?: () => boolean;
  signal?: AbortSignal;
  progress?: (elapsed: number, summary: unknown) => void;
  counted?: <T>(read: () => T) => T;
}

export type Subscribe = (notify: () => void) => () => void;

export function waitForChange<T>(ms: number, subscribe: Subscribe, check: () => T | undefined,
  summarize: () => unknown, options: WaitOptions): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const cleanup = () => {
      unsubscribe();
      cancelTimer();
      clearInterval(progress);
      options.signal?.removeEventListener('abort', abort);
    };
    const finish = (value?: T) => { cleanup(); resolve(value); };
    const failed = (error: unknown) => { cleanup(); reject(error); };
    const abort = () => failed(options.signal?.reason);
    const unsubscribe = subscribe(() => {
      try {
        const result = check();
        if (result !== undefined) finish(result);
      } catch (e) { failed(e); }
    });
    const cancelTimer = deadline(ms, finish);
    const progress = options.progress && setInterval(() => {
      try { options.progress!(Math.round(performance.now() - start), summarize()); }
      catch (e) { failed(e); }
    }, 15_000);
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
  });
}
