import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { platform } from "../platform/index.ts";
import type { BackendFailure, BackendSessionState, DispatchState, FinalResult, NativeCliKind, NormalizedEvent } from "./contract.ts";

export interface RecordState {
  execution_id: string;
  session_id: string;
  turn_id: string;
  backend_session_id?: string;
  session_state: BackendSessionState;
  account_marker?: string;
  dispatch: DispatchState;
  failure?: BackendFailure;
  result?: FinalResult;
  events?: NormalizedEvent[];
}

export class ExecutionJournal {
  private readonly directory: string;
  private readonly kind: NativeCliKind;

  constructor(directory: string, kind: NativeCliKind) {
    this.directory = directory;
    this.kind = kind;
    platform.createPrivateDirectory(directory);
    platform.assertPrivateDirectory(directory);
  }

  private get prefix() { return `${this.kind}-`; }
  private file(sessionId: string) {
    return `${this.prefix}${createHash("sha256").update(sessionId).digest("hex")}.json`;
  }
  private read(name: string): RecordState | undefined {
    try { return JSON.parse(readFileSync(join(this.directory, name), "utf8")) as RecordState; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }

  session(sessionId: string) { return this.read(this.file(sessionId)); }

  execution(id: string) {
    for (const file of readdirSync(this.directory)) {
      if (file.startsWith(this.prefix) && file.endsWith(".json")) {
        const record = this.read(file);
        if (record?.execution_id === id) return record;
      }
    }
  }

  save(record: RecordState) {
    const file = join(this.directory, this.file(record.session_id));
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(record), { mode: platform.privateFileMode, flag: "wx", flush: true });
      renameSync(temp, file);
    } finally { rmSync(temp, { force: true }); }
  }
}
