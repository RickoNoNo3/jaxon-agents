import type { ClaudeCodeAdapter, ClaudeSendRequest } from "../native-cli/claude-code.ts";
import { fail } from "../ops/errors.ts";

// This is a reservation, not a registration. There is no runtime path from a
// preset, an environment variable or a saved source to the binding factory.
export const claudeCodeSource = Object.freeze({
  kind: "claude_code",
  bind(adapter: ClaudeCodeAdapter, session: { id: string; workspace: string; model?: string }) {
    const { id, workspace, model } = session;
    const request = (turn: Pick<ClaudeSendRequest, "turn_id" | "input" | "client_request_id">): ClaudeSendRequest => ({
      jaxon_session_id: id, working_directory: workspace, model,
      turn_id: turn.turn_id, input: turn.input, client_request_id: turn.client_request_id,
    });
    return Object.freeze({
      probeAuthentication: () => adapter.probeAuthentication(workspace),
      send: (turn: Parameters<typeof request>[0]) => adapter.send(request(turn)),
      resume: (turn: Parameters<typeof request>[0], backendSessionId: string) =>
        adapter.resume({ ...request(turn), backend_session_id: backendSessionId }),
      observe: (executionId: string) => adapter.observe(id, executionId),
      stop: (executionId: string) => adapter.stop(id, executionId),
    });
  },
});

type SourceSelection = { backend_kind?: unknown; provider?: unknown; defaultProvider?: unknown };

export function isPiSessionSource(selection: SourceSelection | null | undefined): boolean {
  const reserved = (value: unknown) => typeof value === "string" && value.trim() === claudeCodeSource.kind;
  return !reserved(selection?.provider) && !reserved(selection?.defaultProvider) &&
    (selection?.backend_kind === undefined || selection.backend_kind === "pi");
}

export function requirePiSessionSource(selection: SourceSelection | null | undefined): void {
  if (!isPiSessionSource(selection)) fail("BACKEND_UNAVAILABLE");
}
