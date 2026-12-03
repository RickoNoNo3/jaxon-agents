import { fail } from "../ops/errors.ts";

/** The event loop is the admission lock: checking and closing never yield. */
export class ActivityRegistry {
  private readonly leases = new Map<symbol, string>();
  private gate: "quiet" | "maintenance" | null = null;
  private readonly gateListeners = new Set<(phase: "open" | "quiet" | "maintenance") => void>();
  onChange?: () => void;

  get closed() { return this.gate !== null; }
  get phase() { return this.gate ?? "open"; }
  observeGate(listener: (phase: typeof this.phase) => void) {
    this.gateListeners.add(listener);
    return () => { this.gateListeners.delete(listener); };
  }

  get waiting() { return [...this.leases.values()].sort(); }

  tryEnter(name: string) {
    if (this.closed) return null;
    const lease = Symbol(name);
    this.leases.set(lease, name);
    return () => { if (this.leases.delete(lease)) this.onChange?.(); };
  }

  assertOpen() {
    if (this.closed) fail(this.gate === "maintenance" ? "MAINTENANCE_IN_PROGRESS" : "DAEMON_RESTARTED",
      "retry after the daemon handoff", { retryable: true, retry_after_ms: 500, outcome: "not_executed" });
  }

  enter(name: string) {
    this.assertOpen();
    return this.tryEnter(name)!;
  }

  close(maintenance = false) {
    if (this.closed || this.leases.size) return false;
    this.gate = maintenance ? "maintenance" : "quiet";
    for (const listener of this.gateListeners) listener(this.gate);
    return true;
  }

  reopen() {
    if (!this.gate) return;
    this.gate = null;
    for (const listener of this.gateListeners) listener("open");
  }
}
