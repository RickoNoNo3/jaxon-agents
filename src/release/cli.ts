import * as path from "node:path";
import { DATA_ROOT, PACKAGE } from "../root.ts";
import { callDaemon } from "../daemon/client.ts";
import { readCurrent } from "../launcher.ts";
import { coldRepairNode, coldRollback, coldStart } from "./cold-start.ts";
import { failures, file, pending, readOptional, sleep } from "./store.ts";

type Action = "check" | "plan" | "stage" | "hold" | "resume" | "rollback" | "retry" | "repair";

export async function upgradeCli(args: string[]) {
  let action: Action = "stage", explicitAction = false;
  let selector: string | undefined, node: string | undefined;
  const present = new Set<string>();
  const choose = (value: Action) => {
    if (explicitAction) throw new Error("INVALID_UPGRADE_OPTIONS: specify one upgrade action");
    action = value;
    explicitAction = true;
  };
  const reserved = args.find(arg => arg === "--restore-state" || arg === "--allow-runtime-change");
  if (reserved) throw new Error(reserved === "--restore-state" ? "STATE_RESTORE_UNAVAILABLE" : "RUNTIME_MAINTENANCE_UNAVAILABLE");
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (present.has(arg)) throw new Error("INVALID_UPGRADE_OPTIONS: duplicate option");
    present.add(arg);
    switch (arg) {
      case "--check": case "--plan": case "--hold": case "--resume": case "--rollback": choose(arg.slice(2) as Action); break;
      case "--repair-node": choose("repair"); break;
      case "--retry": choose("retry"); // fall through to the version selector
      case "--to":
        if (selector || !args[i + 1] || args[i + 1].startsWith("-")) throw new Error("INVALID_UPGRADE_OPTIONS: expected a version, tag or tarball");
        selector = args[++i];
        break;
      case "--node":
        if (!args[i + 1] || args[i + 1].startsWith("-")) throw new Error("INVALID_UPGRADE_OPTIONS: expected a Node path");
        node = path.resolve(args[++i]);
        break;
      case "--allow-major": case "--allow-downgrade": case "--accept-no-rollback": case "--wait": case "--json": break;
      default: throw new Error("INVALID_UPGRADE_OPTIONS");
    }
  }
  const selectedAction = action as Action;
  const has = (arg: string) => present.has(arg);
  if ((selector && !["plan", "stage", "retry"].includes(selectedAction)) || (node !== undefined && selectedAction !== "repair") ||
      (has("--allow-downgrade") && (selectedAction !== "stage" || !selector)) ||
      (has("--accept-no-rollback") && selectedAction !== "repair") ||
      (has("--wait") && !["stage", "retry", "rollback", "repair"].includes(selectedAction)) ||
      (has("--allow-major") && !["stage", "retry", "rollback"].includes(selectedAction))) throw new Error("INVALID_UPGRADE_OPTIONS");
  if (selectedAction === "repair" && !has("--accept-no-rollback")) throw new Error("ROLLBACK_UNAVAILABLE_REQUIRES_CONSENT");
  if (selectedAction === "stage" && selector?.endsWith(".tgz")) selector = path.resolve(selector);
  const repair = selectedAction === "repair"
    ? await coldRepairNode(DATA_ROOT, PACKAGE.name, node ?? process.env.JAXON_OFFER_NODE ?? process.execPath) : null;
  let result;
  if (repair) {
    if (has("--wait")) {
      const status = await callDaemon("agent", "service_status", {});
      if (status.runtime?.release !== repair.id) throw new Error("UPGRADE_SUPERSEDED");
      result = status.runtime;
    } else {
      await coldStart(DATA_ROOT, PACKAGE.name);
      result = { release: repair.id, version: repair.version };
    }
  } else try {
    result = await callDaemon("agent", "upgrade", { action: selectedAction, selector, node,
      allowMajor: has("--allow-major"), allowDowngrade: has("--allow-downgrade"), acceptNoRollback: has("--accept-no-rollback") },
      { explicitRollback: selectedAction === "rollback" });
  } catch (error) {
    const downgrade = selectedAction === "stage" && selector && has("--allow-downgrade") ? { packageName: PACKAGE.name, selector } : undefined;
    if ((selectedAction !== "rollback" && !downgrade) || (error as { code?: string }).code !== "CRASH_LOOP_NEEDS_ROLLBACK") throw error;
    const target = await coldRollback(DATA_ROOT, has("--allow-major"), downgrade);
    if (has("--wait")) {
      const status = await callDaemon("agent", "service_status", {}, { observe: true });
      if (status.runtime?.release !== target.id || readCurrent(DATA_ROOT)?.marker.id !== target.id)
        throw new Error("UPGRADE_FAILED: rollback target did not stay active");
      result = status.runtime;
    } else result = { release: target.id, version: target.version };
  }
  if (has("--wait") && result.requested) {
    const target = result.requested;
    const final: string | undefined = result.final;
    const journey: string | undefined = result.journey;
    for (;;) {
      const selected = readCurrent(DATA_ROOT);
      if (selected && (final ? selected.marker.version === final : selected.marker.id === target)) {
        const status = await callDaemon("agent", "service_status", {});
        if (final ? status.runtime?.version !== final : status.runtime?.release !== target) throw new Error("UPGRADE_FAILED: target did not stay active");
        result = status.runtime;
        break;
      }
      const failed = !journey && failures(DATA_ROOT).find(({ value }) => value.release === target);
      if (failed) throw new Error(`UPGRADE_FAILED: ${failed.value.reason}`);
      const next = readOptional<{ choice?: { id: string }; journey?: { id: string }; state?: string; blocked_reason?: string; last_error?: string }>(file(DATA_ROOT, "update-state.json"));
      const p = pending(DATA_ROOT);
      if (p) {
        // Keep a control client available for orphan recovery while the daemon is offline.
        const status = await callDaemon("agent", "service_status", {});
        if (final ? status.runtime?.version === final : status.runtime?.release === target) { result = status.runtime; break; }
      } else if (journey ? next?.journey?.id !== journey : next?.choice?.id !== target) throw new Error("UPGRADE_SUPERSEDED");
      else if (next?.state === "blocked" && next.blocked_reason && next.blocked_reason !== "CATALOG_MISMATCH") throw new Error(next.blocked_reason);
      else if (next?.state === "failed" && !next.choice && next.last_error) throw new Error(next.last_error);
      await sleep(500);
    }
  }
  if (has("--json")) console.log(JSON.stringify(result, null, 2));
  else {
    const update = result.update;
    console.log([`JaXon ${result.version} (${result.release})`, update?.latest && `latest ${update.latest}`, update?.state,
      update?.target, update?.blocked_reason, update?.waiting_on?.join(", ")].filter(Boolean).join(" · "));
    if (update?.plan) {
      for (const h of update.plan.hops) console.log(`${h.from} → ${h.to} · ${h.edge} · ${h.tier ?? "blocked"}${h.consent ? " · needs consent" : ""}${h.reason ? ` · ${h.reason}` : ""}`);
      if (update.plan.blocked_reason) for (const d of update.plan.diagnostics) console.log([d.from, d.to, d.reason, d.detail].filter(Boolean).join(" · "));
    }
  }
}
