import { fail } from "../ops/errors.ts";

/** The event loop is the admission lock: checking and closing never yield. */
export class ActivityRegistry {
  private readonly leases = new Map<symbol, string>();
  private gate: "quiet" | "maintenance" | null = null;
  onChange?: () => void;

  get closed() { return this.gate !== null; }
  get waiting() { return [...this.leases.values()].sort(); }

  tryEnter(name: string) {
    if (this.closed) return null;
    const lease = Symbol(name);
    this.leases.set(lease, name);
    return () => { if (this.leases.delete(lease)) this.onChange?.(); };
  }

  enter(name: string) {
    const leave = this.tryEnter(name);
    if (!leave) return fail(this.gate === "maintenance" ? "MAINTENANCE_IN_PROGRESS" : "DAEMON_RESTARTED",
      "retry after the daemon handoff", { retryable: true, retry_after_ms: 500 });
    return leave;
  }

  close(maintenance = false) {
    if (this.closed || this.leases.size) return false;
    this.gate = maintenance ? "maintenance" : "quiet";
    return true;
  }

  reopen() { this.gate = null; }
}
