import { performance } from 'node:perf_hooks';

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

export interface WaitOptions {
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
