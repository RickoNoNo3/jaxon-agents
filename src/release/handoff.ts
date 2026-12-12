import { readOpening } from "./opening-state.ts";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { acquireRootLock, readCurrent, writeCurrent, type ReleaseMarker } from "../launcher.ts";
import { platform } from "../platform/index.ts";
import { childMismatch, handoffEnvironmentEntry, registeredChildren, trackCandidate } from "../platform/children.ts";
import { assertRestartable, releaseTier, sameNode } from "./meta.ts";
import { attachBoot, file, forgetPending, isAlive, linkBootToHandoff, markBoot, pending, processIdentity, recordBoot, recordFailure, releaseFor,
  releasePath, sleep, storeLock, writeAtomic, type Pending, type ProcessIdentity } from "./store.ts";

const logPath = (root: string, id: string) => file(root, `logs/handoff-${id}.log`);
const defaultDeadline = 60_000;
const deadlineDuration = () => {
  const value = Number(process.env.JAXON_HANDOFF_DEADLINE_MS);
  return Number.isInteger(value) && value >= 1_000 && value <= defaultDeadline ? value : defaultDeadline;
};
export const transitionDeadline = (p: Pending) => p.deadline ?? p.started_at + 20_000;

function launch(command: string, args: string[], env: NodeJS.ProcessEnv, log: string) {
  platform.createPrivateDirectory(path.dirname(log));
  const fd = fs.openSync(log, "a", platform.privateFileMode);
  try {
    const child = platform.spawnDetached(command, args, { env, cwd: platform.systemRoot, stdio: ["ignore", fd, fd] });
    child.on("error", error => console.error(error.message));
    child.unref();
    return child;
  } finally { fs.closeSync(fd); }
}

function daemonEnv() {
  const env = { ...process.env };
  for (const key of ["NODE_OPTIONS", "NODE_PATH", "JAXON_HANDOFF_ID", "JAXON_BOOT_ID", "JAXON_PREFLIGHT", "JAXON_AGENTS_REEXEC", "JAXON_OFFER_NODE", "JAXON_OFFER_PACKAGE", "JAXON_DAEMON_PREFLIGHT"]) delete env[key];
  return env;
}

export function startReleaseDaemon(root: string, target: ReleaseMarker, boot: string, log = path.join(root, "state/logs/daemon.log"), nonce?: string) {
  const env = daemonEnv();
  env.JAXON_BOOT_ID = boot;
  if (nonce) env.JAXON_HANDOFF_ID = nonce;
  const child = launch(target.node.exec_path, [path.join(releasePath(root, target.id), "dist/daemon/main.js")], env, log);
  trackCandidate(path.join(root, "state"), child, nonce);
  attachBoot(root, boot, child.pid ? processIdentity(child.pid) : null);
  return child;
}

export function guardHandoff(from: ReleaseMarker, to: ReleaseMarker, rollback: Pending["rollback"]) {
  if (rollback === "from" && !sameNode(from.node, to.node)) throw new Error("NODE_RUNTIME_CHANGED: release pins differ");
  assertRestartable(to.node);
}

export async function armHandoff(root: string, from: ReleaseMarker, to: ReleaseMarker, tier: Pending["tier"], rollback: Pending["rollback"]) {
  const owner = processIdentity(process.pid);
  if (!owner) throw new Error("HANDOFF_STUCK: cannot read daemon identity");
  const id = randomUUID();
  const p: Pending = { handoff_id: id, from: from.id, to: to.id, tier, rollback, node: to.node, from_daemon: owner, state: "open", started_at: Date.now() };
  await storeLock(root, () => {
    if (pending(root) || readCurrent(root)?.marker.id !== from.id) throw new Error("HANDOFF_IN_PROGRESS");
    guardHandoff(from, to, rollback);
    writeAtomic(file(root, "pending.json"), p);
  });
  try {
    const child = launch(to.node.exec_path, [path.join(releasePath(root, from.id), "dist/daemon/handoff-watchdog.js"), id], daemonEnv(), logPath(root, id));
    const until = Date.now() + 5_000;
    while (child.exitCode === null && Date.now() < until) {
      const status = await storeLock(root, () => {
        const now = pending(root);
        if (now?.handoff_id !== id || now.state !== "open") return "aborted";
        if (now.watchdog?.pid !== child.pid || !isAlive(now.watchdog)) return "waiting";
        guardHandoff(from, to, rollback);
        now.retiring = true; // Only a drained old daemon can authorize its own retirement.
        writeAtomic(file(root, "pending.json"), now);
        markBoot(root, process.env.JAXON_BOOT_ID, from.id, "handed_off");
        return "armed";
      });
      if (status === "aborted") break;
      if (status === "armed") return;
      await sleep(50);
    }
    throw new Error("HANDOFF_WATCHDOG_UNAVAILABLE");
  } catch (error) {
    await storeLock(root, () => { if (pending(root)?.handoff_id === id) forgetPending(root); });
    throw error;
  }
}

function signal(identity: ProcessIdentity, sig: NodeJS.Signals) {
  if (!isAlive(identity)) return;
  try {
    if (platform.signalIdentifiedProcess && (sig === "SIGTERM" || sig === "SIGKILL")) platform.signalIdentifiedProcess(identity, sig);
    else platform.signalProcess(identity.pid, sig);
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
}

function candidateRegistrations(root: string, p: Pending) {
  return registeredChildren(path.join(root, "state")).filter(who => who.kind === "candidate" && who.handoff_id === p.handoff_id);
}

type CandidateRegistration = ReturnType<typeof candidateRegistrations>[number];
function candidateMismatch(who: CandidateRegistration, expected: Pending["candidate"]) {
  if (who.pid === expected?.pid && who.starttime !== expected.starttime)
    return processIdentity(who.pid) ? "pending_identity_mismatch" : "identity_unavailable";
  return childMismatch(who);
}

function logSkippedCandidate(root: string, id: string, pid: number, reason: string) {
  const log = logPath(root, id);
  const row = JSON.stringify({ event: "handoff_cleanup_skipped", handoff_id: id, pid, reason });
  try {
    platform.createPrivateDirectory(path.dirname(log));
    const { O_WRONLY, O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    const fd = fs.openSync(log, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK, platform.privateFileMode);
    try {
      if (!platform.isOwnedNonWritableFile(fs.fstatSync(fd))) throw new Error("Unexpected handoff log permissions or file type");
      fs.appendFileSync(fd, row + "\n");
    } finally { fs.closeSync(fd); }
  } catch (error) { console.warn("Could not append handoff cleanup diagnostic:", row, error); }
}

function markAborting(root: string, p: Pending) {
  if (p.state !== "aborting") {
    p.state = "aborting";
    writeAtomic(file(root, "pending.json"), p);
  }
  return p;
}

export async function abortHandoff(root: string, id: string, reason: string) {
  const abandoned = await storeLock(root, () => {
    if (readCurrent(root)?.current.handoff_id === id) return null;
    const p = pending(root);
    if (p?.handoff_id !== id || isAlive(p.from_daemon)) return null;
    return markAborting(root, p);
  });
  if (abandoned) await recoverAbortedHandoff(root, abandoned, reason);
}

async function recoverAbortedHandoff(root: string, abandoned: Pending, reason: string) {
  const id = abandoned.handoff_id;
  const warned = new Set<string>();
  const warn = (pid: number, reason: string) => {
    const key = `${pid}:${reason}`;
    if (warned.has(key)) return;
    warned.add(key);
    logSkippedCandidate(root, id, pid, reason);
  };
  const registrations = () => candidateRegistrations(root, abandoned);
  const signalCandidates = (sig: "SIGTERM" | "SIGKILL") => {
    const registered = registrations();
    const expected = abandoned.candidate;
    if (expected && !registered.some(who => who.pid === expected.pid && who.starttime === expected.starttime)) {
      const live = processIdentity(expected.pid);
      if (live) warn(expected.pid, live.starttime === expected.starttime ? "missing_registration" : "starttime_mismatch");
    }
    for (const who of registered) {
      const reason = candidateMismatch(who, expected);
      if (!reason) signal(who, sig);
      else if (reason !== "identity_unavailable") warn(who.pid, reason);
    }
    // Unregistered PIDs discovered by the marker are diagnostic-only, never signal targets.
    const registeredPids = new Set(registered.map(who => who.pid));
    try {
      for (const who of platform.processesWithEnvironmentEntry?.(handoffEnvironmentEntry(id)) ?? [])
        if (!registeredPids.has(who.pid)) warn(who.pid, "missing_registration");
    } catch (error) { console.warn("Could not inspect handoff environment markers:", error); }
  };
  signalCandidates("SIGTERM");
  const grace = Date.now() + 5_000;
  while (Date.now() < grace && registrations().some(who => !candidateMismatch(who, abandoned.candidate))) await sleep(100);
  signalCandidates("SIGKILL");
  let unlock: () => Promise<void>;
  try { unlock = await acquireRootLock(root, "host", 20_000); }
  catch {
    if (pending(root)?.handoff_id === id) {
      try { writeAtomic(file(root, "handoff-stuck.json"), { handoff_id: id }); } catch { /* still report the hard gate */ }
    }
    throw new Error(`HANDOFF_STUCK: could not release the candidate host lock (pid ${abandoned.candidate?.pid ?? "unknown"})`);
  }
  try {
    await storeLock(root, () => {
      const p = pending(root);
      if (p?.handoff_id !== id || readCurrent(root)?.current.handoff_id === id) return;
      let recover: ReleaseMarker | undefined;
      if (p.rollback === "from") {
        try { recover = releaseFor(root, p.from); assertRestartable(recover.node); }
        catch { recover = undefined; }
      }
      const failed = releaseFor(root, p.to);
      recordFailure(root, failed, reason, logPath(root, id));
      if (!recover && !readOpening(root)) writeAtomic(file(root, "recovery-blocked.json"), { release: p.from, reason: "NODE_RUNTIME_INCOMPATIBLE", handoff_id: id });
      forgetPending(root);
      if (recover) startReleaseDaemon(root, recover, recordBoot(root, recover.id));
    });
  } finally { await unlock(); }
}

export async function settleOutstandingHandoff(root: string, initialCall: boolean) {
  const decision = await storeLock(root, () => {
    const p = pending(root);
    if (!p) return { pending: false };
    if (readCurrent(root)?.current.handoff_id === p.handoff_id) {
      forgetPending(root);
      return { pending: false };
    }
    const now = Date.now(), deadline = transitionDeadline(p);
    // Keep the liveness decision and claim in the same store-lock section as
    // watchdog registration. An earlier snapshot can predate arming even
    // though the old daemon has since retired normally.
    if (!isAlive(p.from_daemon) && ((!isAlive(p.watchdog) &&
        (initialCall || now >= deadline || (!!p.candidate && !isAlive(p.candidate)))) || now >= deadline + 45_000))
      return { pending: true, abandoned: markAborting(root, p) };
    if (now >= deadline + 90_000) throw new Error("HANDOFF_STUCK: handoff did not release the old daemon");
    return { pending: true };
  });
  if (decision.abandoned) await recoverAbortedHandoff(root, decision.abandoned, "orphaned");
  return decision.pending;
}

export async function watchdog(root: string, id: string) {
  const self = processIdentity(process.pid);
  if (!self) throw new Error("HANDOFF_STUCK: watchdog identity unavailable");
  let p = await storeLock(root, () => {
    const p = pending(root);
    if (p?.handoff_id !== id || p.state !== "open" || !isAlive(p.from_daemon) || p.watchdog) return null;
    p.watchdog = self;
    writeAtomic(file(root, "pending.json"), p);
    return p;
  });
  if (!p) return;
  const until = Date.now() + 15_000;
  while (isAlive(p.from_daemon)) {
    const latest = await storeLock(root, () => pending(root));
    if (latest?.handoff_id !== id) return;
    if (Date.now() >= until) {
      if (!latest.retiring) return;
      let args: string[] = [];
      try { args = platform.processArgs(latest.from_daemon.pid); }
      catch { /* Cannot prove the old daemon is the recorded retiring process. */ }
      const entry = path.join(releasePath(root, latest.from), "dist/daemon/main.js");
      if (args[1] !== entry) throw new Error("HANDOFF_STUCK: retiring daemon identity unavailable");
      signal(latest.from_daemon, "SIGKILL");
      for (let i = 0; i < 20 && isAlive(latest.from_daemon); i++) await sleep(50);
      if (isAlive(latest.from_daemon)) throw new Error("HANDOFF_STUCK: old daemon did not exit after arming");
      break;
    }
    await sleep(50);
  }
  p = await storeLock(root, () => {
    const p = pending(root);
    if (p?.handoff_id !== id || p.state !== "open" || !p.retiring) return null;
    const target = releaseFor(root, p.to), from = releaseFor(root, p.from);
    guardHandoff(from, target, p.rollback);
    p.deadline = Date.now() + deadlineDuration();
    writeAtomic(file(root, "pending.json"), p);
    const child = startReleaseDaemon(root, target, recordBoot(root, target.id, id), logPath(root, id), id);
    p.candidate = child.pid ? processIdentity(child.pid) ?? undefined : undefined;
    writeAtomic(file(root, "pending.json"), p);
    return p;
  }).catch(async error => { console.error(error); await abortHandoff(root, id, "boot_failed"); return null; });
  if (!p) { await abortHandoff(root, id, "orphaned"); return; }
  for (;;) {
    const state = await storeLock(root, () => ({ p: pending(root), current: readCurrent(root)?.current }));
    if (state.current?.handoff_id === id || state.p?.handoff_id !== id) return;
    if (Date.now() >= p.deadline! || !isAlive(p.candidate) || state.p.state === "aborting") {
      await abortHandoff(root, id, state.p.state === "aborting" ? "self_abort" : Date.now() >= p.deadline! ? "handoff_timeout" : "boot_failed");
      return;
    }
    await sleep(100);
  }
}

export async function candidateHandoff(root: string, marker: ReleaseMarker, id: string) {
  return storeLock(root, () => {
    const p = pending(root);
    const identity = processIdentity(process.pid);
    if (p?.handoff_id !== id || p.to !== marker.id || p.state !== "open" || !p.deadline || !identity ||
        p.candidate?.pid !== identity.pid || p.candidate.starttime !== identity.starttime || readCurrent(root)?.marker.id !== p.from ||
        !sameNode(p.node, marker.node) || !isAlive(p.watchdog)) throw new Error("HANDOFF_NOT_AUTHORIZED");
    const from = releaseFor(root, p.from);
    const tier = releaseTier(from, marker);
    if (p.rollback === "from" ? tier.tier !== p.tier || !sameNode(from.node, marker.node) :
      from.version !== marker.version || from.content_hash !== marker.content_hash || tier.tier !== "T1") throw new Error("HANDOFF_NOT_AUTHORIZED");
    return p;
  });
}

export async function commitHandoff(root: string, expected: Pending) {
  await storeLock(root, () => {
    const p = pending(root);
    const current = readCurrent(root);
    if (p?.handoff_id !== expected.handoff_id || p.state !== "open" || p.candidate?.pid !== process.pid ||
      !p.deadline || Date.now() >= p.deadline || !current || current.marker.id !== p.from) throw new Error("HANDOFF_NOT_AUTHORIZED");
    guardHandoff(current.marker, releaseFor(root, p.to), p.rollback);
    if (Date.now() >= p.deadline) throw new Error("HANDOFF_NOT_AUTHORIZED");
    linkBootToHandoff(root, process.env.JAXON_BOOT_ID, p.handoff_id);
    writeCurrent(root, { release: p.to, previous: null, opening_previous: p.from, handoff_id: p.handoff_id, committed_at: new Date().toISOString() });
    forgetPending(root);
    if (!readOpening(root)) fs.rmSync(file(root, "recovery-blocked.json"), { force: true });
  });
}
