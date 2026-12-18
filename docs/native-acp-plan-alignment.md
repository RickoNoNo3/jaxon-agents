# Native ACP plan alignment (Antigravity)

## Plan basis

The relevant plan for this path is `plan-archive/next/v0.9.0-architecture-and-native-alignment.md`:

- §3.5 Antigravity: ACP v1, `session/new.params._meta.antigravity.systemPrompt.append`,
  `session/new/load/resume` with `mcpServers`, `session/set_config_option` for
  model/thinking switching, tool calls identified by the protocol `name`.
- §7.4: Antigravity is a complete member host only when it receives the fixed
  system prefix plus the current context blocks and can call the member tools.

`PLAN.md` at the repository root still describes the released hotfix.2 product,
where Antigravity had no system channel and no member tools. It is not the plan
for this native path; that gap is recorded here instead of rewriting a released
plan.

## Verified agy 1.6.0 findings

1. `initialize` identity is `Antigravity ACP Server`; `--version` prints a bare
   `1.6.0`. Both are accepted by the compatibility adapter.
2. The ACP-standard `session/new.systemPrompt` object is accepted but ignored.
   The vendor extension `_meta.antigravity.systemPrompt.append` (string) is the
   working system-prompt channel. The adapter prefers the advertised vendor
   extension and keeps the standard field only as a fallback.
3. `initialize` does not report authentication. A `session/new` followed by
   `session/close` proves the CLI can create a session without sending a model
   prompt; this is the readiness/auth probe.
4. `session/set_model` accepts model ids and `session/set_config_option` with
   `thought_level` accepts low/medium/high/xhigh.
   `session/set_config_option` with `configId: "model"` rejects the same model
   ids (`Unknown model ID`). Therefore this build keeps `set_model` for model
   selection and uses `set_config_option` only for thinking. The 0.9.0 plan's
   model/thinking sentence needs that correction in the next version.
5. MCP stdio injection works: `session/new.mcpServers` launches
   `station-member-mcp.entry.js`, the model sees `board_read`/`board_write`/
   `cue`/`abort`, and `session/request_permission` must select an offered
   `allow_once` or the call is cancelled.
6. A real Station turn (`ses_ed02733ed2e5`) wrote `AGY_STANDARD_OK` to its board
   (version 1) and read it back through the injected tools.

## Current scope

The merged code implements the 0.9.0 Antigravity system-prompt and MCP member
tool path for the tools this release has (4). The remaining 0.9.0 items are
deferred to the next version:

- six `station_note_*` member tools (the standard injection list expands with
  them; no transport change is needed);
- context-block change detection that forces a new backend session;
- the plan-text correction for model selection (`set_model`, not
  `set_config_option`).