import { promiseRequired } from "./promise.ts";
import { fail } from "./errors.ts";

interface ScopeLookups {
  stationId: (selector: string) => string;
  sessionStation: (sessionId: string) => string | undefined;
  abortSession: (abortId: string) => string | undefined;
  assertSourceReadable: (selector: string) => void;
}

export function separatePromise(name: string, args: Record<string, unknown>) {
  const hasKey = Object.hasOwn(args, "promise_key");
  const hasSourceKey = Object.hasOwn(args, "source_promise_key");
  if (hasSourceKey && name !== "station_duplicate") return fail("INVALID_ARGUMENT", "", { field: "source_promise_key" });
  if (hasKey && !promiseRequired.has(name)) return fail("INVALID_ARGUMENT", "", { field: "promise_key" });
  const { promise_key: key, source_promise_key: sourceKey, ...params } = args;
  return { params, key, sourceKey };
}

export function changesPreset(params: Record<string, unknown>) {
  return ["patch", "description", "instructions", "connection", "session_switch", "from_revision"].some(field => params[field] !== undefined);
}

export function requirePromiseScope(name: string, params: Record<string, unknown>, scope: string, lookups: ScopeLookups) {
  const expect = (target: string) => { if (target !== scope) fail("PROMISE_SCOPE_MISMATCH"); };
  const text = (key: string) => {
    const value = params[key];
    return typeof value === "string" && value.trim() ? value : fail("INVALID_ARGUMENT", "", { field: key });
  };
  switch (name) {
    case "session_start":
      return expect(params.station === undefined ? "global" : lookups.stationId(text("station")));
    case "session_duplicate":
      return expect(lookups.sessionStation(text("source")) ?? "global");
    case "session_send": case "session_reply": case "session_interrupt": case "session_close":
      return expect(lookups.sessionStation(text("session_id")) ?? "global");
    case "session_abort_resolve": {
      const ids = params.abort_ids;
      if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => typeof id !== "string" || !id.trim()))
        return fail("INVALID_ARGUMENT", "", { field: "abort_ids" });
      for (const id of new Set<string>(ids)) {
        const session = lookups.abortSession(id);
        if (session !== undefined) expect(lookups.sessionStation(session) ?? "global");
      }
      return;
    }
    case "station_update": case "station_delete": case "board_write": case "board_clear":
      return expect(lookups.stationId(text("station")));
    case "station_duplicate":
      expect("global");
      return lookups.assertSourceReadable(text("source"));
    case "agent_update":
      if (changesPreset(params)) return expect("global");
      if (scope !== "global" && params.apply_to_sessions !== "none" && !Array.isArray(params.apply_to_sessions))
        fail("PROMISE_SCOPE_MISMATCH");
      return;
    case "station_create": case "agent_create": case "agent_test": case "agent_duplicate": case "agent_delete":
      return expect("global");
    default:
      return fail("UNKNOWN_OPERATION", name);
  }
}
