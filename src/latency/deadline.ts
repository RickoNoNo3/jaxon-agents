import { performance } from "node:perf_hooks";
import { fail } from "../ops/errors.ts";

export function within<T>(deadline: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const expire = () => {
      reject(Object.assign(new Error("timeout"), { code: "timeout" }));
      controller.abort();
    };
    const left = deadline - performance.now();
    if (left <= 0) { expire(); return; }
    let timer: ReturnType<typeof setTimeout>;
    const onTimer = () => {
      const remaining = deadline - performance.now();
      if (remaining <= 0) expire();
      else timer = setTimeout(onTimer, Math.ceil(remaining));
    };
    timer = setTimeout(onTimer, Math.ceil(left));
    Promise.resolve().then(() => {
      if (performance.now() >= deadline || controller.signal.aborted) fail("timeout");
      return run(controller.signal);
    }).then(result => {
      if (performance.now() >= deadline || controller.signal.aborted) expire();
      else resolve(result);
    }, error => {
      if (performance.now() >= deadline) expire();
      else reject(error);
    }).finally(() => clearTimeout(timer));
  });
}
