import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { assistantText } from "../pi-host/history-reader.ts";
import { DATA_ROOT } from "../root.ts";
import type { BoardStore } from "../stations/boards.ts";
import type { StationRef } from "../stations/station-store.ts";
import type { DispatchInput, DispatchReference } from "./envelope.ts";
import { referenceLabel } from "./envelope.ts";
import type { DispatchFinding } from "./rules.ts";
import { fail } from "../ops/errors.ts";

export type SessionSources = ReadonlyMap<string, {
  meta: { agent: string; station?: { station_id: string }; status?: string; cue_new_pending?: boolean; active_turn_id?: string | null; queue?: { turn_id: string }[] };
  file(name: string): string;
}>;

const inside = (root: string, child: string) => {
  const relative = path.relative(root, child);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};
const missing = (error: unknown) => ["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "");

function localReference(workspace: string, requested: string, independent: boolean) {
  try {
    const base = fs.realpathSync(workspace);
    const lexical = path.resolve(base, requested);
    const filename = fs.realpathSync(lexical);
    if (!fs.statSync(filename).isFile()) return;
    fs.accessSync(filename, fs.constants.R_OK);
    if (!independent) return { filename, independent: false };
    let root = base;
    let repository = false;
    for (let dir = base;; dir = path.dirname(dir)) {
      const marker = fs.lstatSync(path.join(dir, ".git"), { throwIfNoEntry: false });
      if (marker?.isDirectory() || marker?.isFile()) { repository = true; root = dir; break; }
      if (dir === path.dirname(dir)) break;
    }
    // An independent size source must
    // be within the target repository, not its Git metadata or an escaping link.
    // Source installs share a checkout with data that master tools can generate.
    // Treat references into those data trees as data, not as independent repo files.
    const dataRoot = fs.existsSync(DATA_ROOT) ? fs.realpathSync(DATA_ROOT) : path.resolve(DATA_ROOT);
    const appData = ["agents", "stations", "state", "runtime"].some(dir => inside(path.join(dataRoot, dir), filename));
    const relative = repository && inside(root, lexical) ? path.relative(root, lexical).split(path.sep).join("/") : "";
    let tracked = false;
    if (relative && !relative.split("/").includes(".git")) {
      try {
        execFileSync("git", ["-C", root, "ls-files", "--error-unmatch", "--", relative],
          { stdio: "ignore", timeout: 5000 });
        tracked = true;
      } catch { /* Untracked or outside-index files are not independent sources. */ }
    }
    return { filename, independent: !appData && tracked && inside(root, filename) &&
      !path.relative(root, filename).split(path.sep).includes(".git") };
  } catch (error) { if (!missing(error)) throw error; }
}

async function fileDigest(filename: string) {
  try {
    const hash = createHash("sha256");
    const fd = await fs.promises.open(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      if (!(await fd.stat()).isFile()) return;
      for await (const chunk of fd.createReadStream({ autoClose: false })) hash.update(chunk as Buffer);
      return hash.digest("hex");
    } finally { await fd.close(); }
  } catch (error) { if (!missing(error)) throw error; }
}

/** Leaf IDs are Pi entry IDs, not client-supplied paths. Inspect the authoritative history. */
async function hasLeaf(filename: string, wanted: string) {
  try {
    const file = await fs.promises.open(filename, "r");
    try {
      for await (const line of file.readLines()) {
        try { const entry = JSON.parse(line); if (entry.type !== "session" && entry.id === wanted) return true; }
        catch { /* A partial record is not a referent. */ }
      }
    } finally { await file.close(); }
  } catch (error) { if (!missing(error)) throw error; }
  return false;
}

/** No URL fetches; only the object type and syntax are checked for URL references. */
export async function checkReferences(input: DispatchInput, workspace: string, ref: StationRef | undefined,
  boards: BoardStore, sessions: SessionSources, checkForm = true): Promise<DispatchFinding[]> {
  const digests = new Map<string, Promise<string | undefined>>();
  const digest = (file: string) => {
    const cached = digests.get(file) ?? fileDigest(file);
    digests.set(file, cached);
    return cached;
  };
  async function reason(item: DispatchReference, independent: boolean) {
    if ("board" in item) {
      const [owner, version] = item.board.split("@");
      const board = ref && boards.dispatchBoard(ref, owner, version === undefined ? undefined : Number(version));
      if (!board) return "reference_not_found";
      if (independent && owner.toLowerCase() === "master") return "size_source_not_independent";
      if (independent && board.version === 0 && !board.content.trim()) return "size_source_not_independent";
      if (independent && board.updated_by?.kind === "master") return "size_source_not_independent";
    } else if ("file" in item) {
      const local = localReference(workspace, item.file, independent);
      if (!local) return "reference_not_found";
      if (item.sha256 && await digest(local.filename) !== item.sha256.toLowerCase()) return "sha256_mismatch";
      if (independent && !local.independent) return "size_source_not_independent";
    } else {
      if ("session" in item) {
        const source = sessions.get(item.session);
        if (!source || source.meta.cue_new_pending || (item.leaf && !await hasLeaf(source.file("session.jsonl"), item.leaf))) return "reference_not_found";
      }
      if (independent) return "size_source_not_independent";
    }
  }
  const findings: DispatchFinding[] = [];
  const add = (span: string, reason: string) => findings.push({ rule: "S4", span, reason });
  for (const item of input.refs ?? []) {
    const problem = await reason(item, false);
    if (!problem) continue;
    const details = { ref: item, reason: problem };
    if ("board" in item) {
      const [owner, version] = item.board.split("@");
      if (version !== undefined && owner !== "master" && !/^([A-Za-z0-9_-]+\/)?ses_[A-Za-z0-9_-]+$/.test(owner!))
        fail("INVALID_ARGUMENT", problem, details);
      fail("BOARD_NOT_FOUND", problem, details);
    }
    fail(problem === "sha256_mismatch" ? "INVALID_ARGUMENT" : "NOT_FOUND", problem, details);
  }
  const size = input.limits?.size;
  if (checkForm && size) {
    if (!size.source) add("limits.size.source", "size_source_not_independent");
    else {
      const problem = await reason(size.source, true);
      if (problem) add(referenceLabel(size.source), "size_source_not_independent");
    }
  }
  return findings;
}

function tailAssistantText(filename: string, length: number) {
  const texts: string[] = [];
  const fd = fs.openSync(filename, "r");
  try {
    // Read backward in byte chunks, retaining fragments until a full JSON line is available.
    const chunk = Buffer.allocUnsafe(32 * 1024);
    let partial: Buffer[] = [];
    let terminated = false;
    const row = (head: Buffer) => {
      if (terminated) {
        const complete = partial.length ? Buffer.concat([head, ...partial.reverse()]) : head;
        try {
          const entry = JSON.parse(complete.toString("utf8"));
          if (entry.type === "message" && entry.message?.role === "assistant") {
            const text = assistantText(entry.message);
            if (text.trim()) texts.push(text);
          }
        } catch { /* Skip empty or invalid history records. */ }
      }
      partial = [];
      terminated = true;
    };
    for (let cursor = length; cursor && texts.length < 20;) {
      const count = Math.min(chunk.length, cursor);
      cursor -= count;
      const n = fs.readSync(fd, chunk, 0, count, cursor);
      let end = n;
      for (let i = n - 1; i >= 0 && texts.length < 20; i--) {
        if (chunk[i] === 10) { row(chunk.subarray(i + 1, end)); end = i; }
      }
      if (end && texts.length < 20) partial.push(Buffer.from(chunk.subarray(0, end)));
    }
    if (texts.length < 20) row(Buffer.alloc(0));
  } finally { fs.closeSync(fd); }
  return texts.filter(Boolean);
}

export class DispatchOutputIndex {
  private readonly index = new WeakMap<object, { key: string; texts: string[] }>();

  otherRoleTexts(ref: StationRef | undefined, target: string, sessions: SessionSources) {
    if (!ref) return [];
    const texts: string[] = [];
    for (const session of sessions.values()) {
      if (session.meta.station?.station_id !== ref.station_id || session.meta.agent === target) continue;
      try {
        const filename = session.file("session.jsonl");
        const stat = fs.statSync(filename, { throwIfNoEntry: false });
        if (!stat?.isFile()) continue;
        const key = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
        let cached = this.index.get(session);
        if (cached?.key !== key) {
          cached = { key, texts: tailAssistantText(filename, stat.size) };
          this.index.set(session, cached);
        }
        for (const text of cached.texts) texts.push(text);
      } catch (error) { if (!missing(error)) throw error; }
    }
    return texts;
  }
}
