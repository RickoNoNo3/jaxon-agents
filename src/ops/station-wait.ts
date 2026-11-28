import type { CheckpointEvent } from './wait.ts';

/** Keeps the discriminated union when the feed assigns the sequence number. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type CheckpointPublish = DistributiveOmit<CheckpointEvent, 'seq'>;

/**
 * Server-side checkpoint feed for one scope (a Station, or a Station-less session).
 *
 * The feed is written only by `OperationsCore` from authoritative state — board versions, cue
 * deliveries, supervisor status and dispatch provenance — never from caller-supplied values. Reads
 * are cheap and side-effect free, so waiters can call `cursor()` / `since()` on every wakeup.
 */
export class CheckpointFeed {
  private readonly events: CheckpointEvent[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly limit: number;
  private sequence = 0;

  readonly scope: string;

  constructor(scope: string, limit = 256) {
    this.scope = scope;
    this.limit = Math.max(16, limit);
  }

  /** High-water mark: everything published after this value is returned by `since`. */
  cursor() {
    return this.sequence;
  }

  since(cursor: number) {
    // A cursor from an earlier connection or a trimmed log still yields the retained events.
    if (!Number.isFinite(cursor) || cursor < 0) return [...this.events];
    return this.events.filter((event) => event.seq > cursor);
  }

  subscribe(notify: () => void) {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  }

  publish(event: CheckpointPublish) {
    const seq = ++this.sequence;
    this.events.push({ ...event, seq } as CheckpointEvent);
    if (this.events.length > this.limit) this.events.splice(0, this.events.length - this.limit);
    for (const listener of [...this.listeners]) {
      // A waiter must never break the operation that published the event.
      try { listener(); } catch { /* the waiter reports its own failure */ }
    }
  }

  get size() {
    return this.events.length;
  }
}

/** One-line server fact for a checkpoint payload; control characters are removed and the tail cut. */
export function previewLine(value: unknown, limit = 160) {
  const text = String(value ?? '').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/gu, ' ').trim();
  const points = [...text];
  return points.length > limit ? points.slice(0, limit - 1).join('') + '…' : text;
}
