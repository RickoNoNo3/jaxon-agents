import { performance } from "node:perf_hooks";

export const SESSION_LIST_NOTICE = "Run session_list() without filters to refresh the full session snapshot.";
const READ_RECENT_MS = 600_000;
const FULL_LIST_DUE_MS = 600_000;
const FULL_LIST_REQUIRED_MS = 1_800_000;

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export type SupervisionAdmission = {
  name: string;
  fullSnapshot: boolean;
  notice: boolean;
};

export type SupervisionDecision =
  | { admission: SupervisionAdmission; rejection?: never }
  | { admission?: never; rejection: Record<string, unknown> };

function requiredResult() {
  const error = {
    code: "SESSION_FULL_LIST_REQUIRED",
    message: SESSION_LIST_NOTICE,
    outcome: "not_executed",
  };
  const structuredContent = { error };
  return {
    content: [{ type: "text", text: JSON.stringify(structuredContent, null, 2) }],
    structuredContent,
    isError: true,
  };
}

function noticedError(error: Record<string, unknown>) {
  const data = error.data;
  return {
    ...error,
    data: {
      ...(object(data) ? data : data === undefined ? {} : { original_data: data }),
      session_list_notice: SESSION_LIST_NOTICE,
    },
  };
}

function noticedToolResult(result: Record<string, unknown>) {
  const structuredContent = object(result.structuredContent)
    ? { ...result.structuredContent, session_list_notice: SESSION_LIST_NOTICE }
    : result.structuredContent;
  const content = Array.isArray(result.content) ? result.content : [];
  return {
    ...result,
    content: [...content, { type: "text", text: SESSION_LIST_NOTICE }],
    ...(structuredContent === undefined ? {} : { structuredContent }),
  };
}

/** Per-stdio-frontend state. Backend reconnects reuse this object; a new frontend creates a new one. */
export class SupervisionGuard {
  private startedAt?: number;
  private lastReadAt?: number;
  private lastFullListAt?: number;
  private readonly now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  admit(name: string, args: unknown): SupervisionDecision {
    const t = this.now();
    this.startedAt ??= t;
    const fullSnapshot = name === "session_list" && (args === undefined || object(args) && Object.keys(args).length === 0);
    const recentRead = this.lastReadAt !== undefined && t - this.lastReadAt < READ_RECENT_MS;
    let notice = false;
    if (recentRead) {
      const baseline = this.lastFullListAt ?? this.startedAt;
      if (t - baseline >= FULL_LIST_REQUIRED_MS) {
        if (!fullSnapshot) return { rejection: requiredResult() };
        notice = true;
      } else if (this.lastFullListAt === undefined || t - this.lastFullListAt >= FULL_LIST_DUE_MS) {
        notice = true;
      }
    }
    return { admission: { name, fullSnapshot, notice } };
  }

  /** Commit and decorate a final response immediately before it is returned to the MCP client. */
  complete(admission: SupervisionAdmission, response: any) {
    const success = object(response) && !response.error && object(response.result) && response.result.isError !== true;
    const t = this.now();
    if (success && admission.name === "session_read") this.lastReadAt = t;
    if (success && admission.fullSnapshot) {
      this.lastFullListAt = t;
      return response;
    }
    if (!admission.notice || !object(response)) return response;
    if (object(response.error)) return { ...response, error: noticedError(response.error) };
    return object(response.result) ? { ...response, result: noticedToolResult(response.result) } : response;
  }

  /** Preserve a relay-generated JSON-RPC error while adding the admission-time reminder. */
  disconnected(admission: SupervisionAdmission, error: Record<string, unknown>) {
    return admission.notice ? noticedError(error) : error;
  }
}
