<div align="center">
  <img src="assets/jaxon-logo.svg" width="72" height="72" alt="JaXon Agents Logo" />
  <h1>JaXon Agents</h1>
  <p><strong>Your coding agent is the lead. JaXon runs the station.</strong></p>
  <p>
    🌐 <strong>English (current)</strong> · <a href="./README.zh-CN.md">简体中文版 (<code>README.zh-CN.md</code>)</a> · ⚡ <a href="#quick-start"><strong>Quick Start</strong></a> · 📦 <a href="./examples/"><strong>Examples</strong></a> · 🤖 <a href="./README.agent.md"><strong>Manual for Master Agents (<code>README.agent.md</code>)</strong></a>
  </p>
</div>

## Abstract

Single-agent coding sessions degrade quickly when one context window has to plan, edit dozens of files, and review its own work—yet most multi-agent frameworks overcorrect by forcing you to wire up static workflow graphs (DAGs) or rigid DSLs before a single line of code is inspected.

**JaXon Agents** takes a fundamentally different approach: it turns the coding CLI you already use (**Claude Code**, **Codex**, or **OpenCode**) into the lead of a persistent agent crew backed by a local singleton daemon—hosting isolated `Pi` sessions (automatically stripping bulky `thinking` noise on `session_read`), serving a live `127.0.0.1` Web Console, and providing a built-in **`JaXon`** quartermaster (`ask_jaxon`) that scaffolds roles and stations from plain language. By design, a JaXon **Station** provides no executable graph and never compiles natural language into a hidden scheduler. Instead, roles establish clear boundaries up front (`STATION.md`), synchronize conclusions on auto-injected **Markdown Boards**, and operate with full-stack independence across **Model — Prompt — Tools — Skills — Memory** (freely mixing subscription OAuth, built-in APIs, OpenAI/Anthropic/Google-compatible custom endpoints, and zero-auth local models)—so your lead agent can judge new findings as they emerge and decide every next move live.

<p align="center">
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="Illustrative demo: role-driven collaboration through the JaXon station hub — planner, coders (with a temporary helper joining mid-run and stepping out when done), and reviewer coordinate on boards while the lead agent decides each next step live." />
</p>
<p align="center">
  <sub><em><strong>Illustrative Demo</strong> (abstract animation, not a screen recording): Role-driven teamwork across the <strong>JaXon</strong> X-hub—<code>planner</code>, <code>coder</code>, a temporary coding helper joining mid-run and leaving cleanly when done, and <code>reviewer</code> hand off work on boards while your lead agent decides every move live. Shows one run's trajectory after the fact, not a user-definable workflow graph.</em></sub>
</p>

### Key Concepts in 30 Seconds

- **Lead Agent / Master Agent (`master`)**: The coding CLI you already use (**Claude Code**, **Codex**, or **OpenCode**). *Lead Agent* and *Master Agent* refer to the same role: it posts goals on the `master` board, dispatches work to members, and decides every next step.
- **Daemon & `Pi` Sessions**: A singleton local background service (`127.0.0.1` Web Console) that runs each sub-agent inside an isolated **`Pi`** coding-agent session (`session.jsonl`), keeping member workspaces and history alive even if your CLI terminal restarts.
- **MCP (Model Context Protocol)**: The open protocol that connects your coding CLI to the JaXon daemon (and connects sub-agents to external tool servers).
- **Station & Equal Member Sessions**: A **Station** pairs plain-language team rules (`STATION.md`) with a role roster (`station.json`). Each role can run one or more equal persistent sessions (`session_start` to open a fresh session, `session_send` to continue, or `session_duplicate` to fork context—all sharing the role's board), and live sessions can switch model/connection sources in place when their preset is updated (`agent_update`).
- **Board vs. `cue`**: Each role (plus `master`) maintains a Markdown **Board** injected into `system` every turn—writing to a board passively records conclusions and never auto-triggers workflow steps. A **`cue`** is an explicit peer reminder a member sends after updating its board, waking an idle colleague to read and align on the new notes.
- **`JaXon` (`ask_jaxon`)**: The built-in quartermaster preset that creates and updates role presets and Stations from plain-language requests.

---

## Core Principles: Why JaXon Is Built This Way

### 1. There Is No Eden in Real Work: New Knowledge Has the Right to Redraw Boundaries

Real work never unfolds in a frictionless Eden: plans rarely survive contact with reality, work itself generates new knowledge, and **that new knowledge has every right to redefine the original boundaries of the job**. Pre-drawn workflow graphs—even cyclic ones—fail in practice because they lock down pipeline topologies and arrows before work begins. Chasing that kind of rigid SOP and KPI pipeline only produces a brittle pseudo-fluency that derails at the first real exception.

Consider what happens when a **`reviewer`** raises an objection or a task uncovers an unexpected constraint. Only after reading what the work actually brought to light can the lead agent judge which next move holds:

1. **A straightforward implementation slip** → send the session back to **`coder`** to patch the code in place.
2. **A flawed design in `PLAN.md`** → bouncing back to `coder` would loop forever; route back to **`planner`** to revise the spec first.
3. **A sudden parallel module or heavy lift** → update the station roster to bring in a **temporary `coder` helper** mid-run, then remove the helper cleanly once active turns finish.
4. **An explainable convention or a newly exposed product ambiguity** → either clarify directly on the board and proceed, or pause and hand the decision to the **human**.

**JaXon** refuses predetermined pipeline topologies and hardwired arrows: **writing to a Board only records conclusions and status without auto-triggering workflow steps**, while members can explicitly send a peer **`cue`** to wake an idle colleague to check updated board notes, and the lead agent stays focused on **understanding the goal, judging new developments, and adjusting course—which is what real intelligence is for**.

![Live Station activity graph in the Web Console showing member nodes shaded by activity, one-line session topics, and time-decaying dispatch, report, and cue links](docs/assets/station-activity.png)

Above is a **Station Activity Graph** running live in the Web Console: each member appears as a node whose brightness reflects current activity, listing one-line topics for its sessions (`-ing` while running, past tense once finished). Dispatch, report, and peer `cue` links between members fade over time, with the observation window switchable across `1m / 10m / 1h / 1d`.

### 2. The Lead Is the Lead; The Crew Is the Crew: Seats Are Earned by Continuity

In a real team, the lead can change while the crew keeps moving steadily forward. A member truly holds a **seat** at the station when they take on a clear responsibility, carry an unbroken working history, keep a record on their desk, and respond to teammates' expectations over time.

**JaXon** uses a **lead-agnostic, always-on MCP architecture**: the background daemon keeps every station active so you can connect with whichever interactive coding client you prefer (**Claude Code**, **Codex**, or **OpenCode**) and even switch lead terminals mid-project. Any sub-agent workspace can pick up and continue at any time—each member retains its persistent `Pi` session transcript (`session.jsonl`), its desk record on `<your_board>`, and its own sub-workspace (such as a dedicated directory or `git worktree`) without losing context or momentum.

### 3. Three Cobblers Outwit a Mastermind: Full-Stack Freedom Lets Intelligence Grow

True collective intelligence is never created by pinning three different job titles onto the same brain. It requires giving every role room to grow independently—absorbing different knowledge, wielding fitting tools, and forming its own judgment.

To make that real, **JaXon** opens the full **Model — Prompt — Tools — Skills — Memory** chain for every sub-agent:

- **Model**: assign each role its best-fit model and billing path in the same Station—freely mixing **subscription OAuth** *(Anthropic, OpenAI, OpenAI Codex)*, **built-in provider APIs** *(Claude, GPT, Gemini, OpenRouter, DeepSeek, xAI, Groq, etc.)*, **any OpenAI-, Anthropic-, or Google-compatible custom endpoint** *(`baseUrl` + `modelId` for third-party relays, self-hosted routers, or enterprise gateways)*, and **zero-auth local `127.0.0.1` models** *(Ollama / vLLM)*. Credentials stay in the local daemon’s data directory (`NEEDS_HUMAN_AUTH` when missing) and never enter model context.
- **Prompt & Tools**: give each preset its own versioned system instructions (`APPEND_SYSTEM.md`), default toolset (`settings.json`), and dedicated external MCP servers (`mcp.json`).
- **Skills & Memory**: attach role-specific skill directories (`skills/`) while preserving long-lived session transcripts and self-maintained board conclusions (`<your_board>`) across turns.

> 💡 **Author's Field Note**: From my own hands-on experience, exercise caution before using **GPT-6 and newer models** for work outside **code implementation and mathematical analysis**—and especially avoid putting them in the lead agent seat, where they tend to leave the workspace increasingly tangled.

---

<h2 id="quick-start">⚡ Quick Start</h2>

> **Requirements:** Linux, macOS (Apple Silicon/arm64 or Intel/x64), or native Windows x64, on an OS release from **2022 or later**, with **Node.js `>= 22.19.0`** including npm. macOS needs **Xcode Command Line Tools** (`xcode-select --install`). Windows needs NTFS, Windows PowerShell, .NET Framework 4, Git and the built-in `tar.exe`; enable Developer Mode or grant the file symbolic-link privilege so sessions can share credentials.

### 1. Build & Start the Background Daemon

```bash
git clone https://github.com/RickoNoNo3/jaxon-agents.git
cd jaxon-agents
./init.sh
```

`./init.sh` checks Node.js, installs dependencies (`npm ci --include=dev`), atomically builds `dist/`, starts the singleton background daemon (seeding the unconfigured built-in `JaXon` preset), and **prints the local Web Console URL** to your terminal (starting from `http://127.0.0.1:7391` and choosing the first available loopback port; it prints the URL without auto-opening a browser).

On macOS, either `./init.sh` or `node scripts/init.mjs` performs the same ordinary `npm ci`, build, and daemon startup—no platform override is needed. Application data lives under `~/Library/Application Support/jaxon-agents`, and short IPC sockets under `~/Library/Caches/jaxon-agents/r`.

On Windows, use `node scripts/init.mjs` or `.\init.cmd` in PowerShell. The script installs dependencies, builds and starts the source daemon, then prints its local console URL. Source mode stores data in the checkout; the npm-installed launcher defaults to `%LOCALAPPDATA%\jaxon-agents` (overridable with `JAXON_HOME`) and uses authenticated named pipes for IPC. A standalone clone on Windows keeps Git metadata local to that operating system.

Windows data files inherit access from their containing directory. Release publication uses an atomic directory rename; the Windows adapter does not apply custom ACLs or recursively make releases read-only. A small process helper provides creation-time identity and termination of the same process handle for reliable restart and orphan cleanup.

Open that printed URL in your browser to inspect the console. *(On a remote Linux host, forward the printed port via `ssh -L 7391:127.0.0.1:7391 user@example-host`.)*

### 2. Connect Your Coding CLI via MCP

Point your MCP client at `node /path/to/jaxon-agents/dist/index.js` (full templates and timeout notes in [`examples/mcp-clients/`](./examples/mcp-clients/)):

<details open>
<summary><strong>Claude Code (<code>~/.claude.json</code> or <code>.mcp.json</code>)</strong></summary>

```json
{
  "mcpServers": {
    "jaxon-agents": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/jaxon-agents/dist/index.js"]
    }
  }
}
```
</details>

<details>
<summary><strong>Codex (<code>~/.codex/config.toml</code>)</strong></summary>

```toml
[mcp_servers.jaxon-agents]
command = "node"
args = ["/path/to/jaxon-agents/dist/index.js"]
tool_timeout_sec = 1800
```
</details>

<details>
<summary><strong>OpenCode V2 (<code>~/.config/opencode/opencode.json</code>)</strong></summary>

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "jaxon-agents": {
        "type": "local",
        "command": ["node", "/path/to/jaxon-agents/dist/index.js"],
        "enabled": true,
        "timeout": {
          "execution": 1800000
        }
      }
    }
  }
}
```
</details>

### 3. Bind a Model & Ask JaXon to Assemble Your Station

A clean startup includes only the built-in `JaXon` preset—you do not need to manually pre-build roles or stations before starting work:

1. In the Web Console → **Connections**, add your model connection(s)—**OAuth**, **API**, or **Custom** *(any OpenAI-, Anthropic-, or Google-compatible `baseUrl` + `modelId`)*, or use a zero-auth local `127.0.0.1` Ollama/vLLM endpoint ([`examples/agents/local-qwen/`](./examples/agents/local-qwen/)).
2. In **Agents**, bind a model to the built-in **`JaXon`** preset (which runs a real one-shot `Pi` readiness probe before becoming `ready`).
3. Once your coding CLI is connected via MCP, **copy the prompt template below into your coding CLI** and replace `<Your requirement...>` with your task. Your CLI will call `ask_jaxon` directly, and **`JaXon`** will automatically scaffold the required role presets and assemble a tailored **Station** around your requirement:

```text
Act as the lead agent (master) and use the jaxon-agents MCP server to complete the following task:

[Task Goal & Workspace]
<Your requirement, e.g., In workspace /path/to/your-project, build / refactor / investigate ... (state the goal, constraints, and expected deliverables)>

[Collaboration & Execution Guidelines]
1. Ask JaXon to assemble the roles and Station: Call `ask_jaxon` first with the requirement above so the built-in `JaXon` quartermaster can inspect available model connections, create or reuse fitting role presets (configuring each role's instructions, tools, and best-fit model and running readiness checks), and assemble a dedicated Station (defining clear role boundaries and acceptance criteria in `STATION.md` without hardcoding a rigid workflow graph).
2. Set the master board and delegate: Write the task goal, workspace path, hard boundaries, and current plan onto the Station's `master` board (`board_write`). Delegate with full autonomy—pass goals, boundaries, and board references rather than micromanaging implementation details, dispatch independent tracks in parallel (`session_start` / `session_send`), inspect overall status with `session_list`, and wait on a specific member turn via `session_read(after=cursor, wait_ms)`.
3. Coordinate via boards and adapt live: Track progress through member boards (`board_read`) and session outputs (`session_read`), decide every next move from the new findings that emerge during execution (routing back for fixes, revising plans, or calling `ask_jaxon` mid-run to adjust the Station roster when extra hands are needed), and report back once acceptance criteria are verified.
```

---

## Examples, Manual for Master Agents & Daily CLI

- **Runnable Examples ([`examples/`](./examples/))** *(each example breaks down why the task maps to its team structure, why JaXon fits it, why each member is configured as it is, and what to watch for in practice)*:
  - **Stations ([`examples/stations/`](./examples/stations/))**: [`dev-loop`](./examples/stations/dev-loop/) (Plan ⇄ Code ⇄ Review), [`parallel-coders`](./examples/stations/parallel-coders/) (parallel coding + review), [`research-writer`](./examples/stations/research-writer/) (research → writing → fact check).
  - **Agent Presets ([`examples/agents/`](./examples/agents/))**: [`planner`](./examples/agents/planner/), [`coder`](./examples/agents/coder/), [`reviewer`](./examples/agents/reviewer/), [`local-qwen`](./examples/agents/local-qwen/) (zero-auth local Ollama/vLLM), [`custom-gateway`](./examples/agents/custom-gateway/) (enterprise `models.json`).
  - **End-to-End Traces ([`examples/workflows/`](./examples/workflows/))**: [`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md) (board handoffs & review bounce-back) and [`02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md) (`NEEDS_HUMAN_AUTH` resume & live `station_pending` roster cutover).
- **[Manual for Master Agents](./README.agent.md) (`README.agent.md`)**: Single authoritative specification for the **27 MCP front-door tools** & `jaxon://console` resource (`§2`), global invariants `I1–I9` (`§1.4`), live session model/connection switching (`§3.4`), session-switching policy & continue / fork / fresh-start / source-switch trade-offs (`session_switch`, `§7`), daemon/relay topology, state machines, live roster switching, and atomic `src/ -> dist/` hot upgrades.

| Category | Count | MCP Front-Door Tools (full schemas & return contracts in [`README.agent.md` `§2`](./README.agent.md)) |
|---|---|---|
| **Session Lifecycle** | 8 | `session_start` · `session_duplicate` *(fork settled history)* · `session_read` *(waits on one session; includes `source`)* · `session_send` · `session_reply` · `session_interrupt` · `session_close` · `session_list` *(immediate collective snapshot; includes `source`)* |
| **Quartermaster** | 1 | `ask_jaxon` *(natural-language preset & Station management)* |
| **Agent Presets** | 7 | `agent_list` · `agent_get` · `agent_create` · `agent_duplicate` · `agent_update` *(with `apply_to_sessions` & `source_revision` live source switching)* · `agent_delete` · `agent_test` |
| **Connections & Status** | 2 | `connection_list` · `service_status` *(plus MCP Resource `jaxon://console`)* |
| **Stations & Boards** | 9 | `station_search` · `station_get` · `station_create` · `station_duplicate` *(clone config, map roles & optional boards)* · `station_update` · `station_delete` · `board_read` · `board_write` · `board_clear` |

```bash
node dist/index.js --help          # List commands and leave with exit code 0
node dist/index.js console --help  # Explain --json, --open and --no-open
node dist/index.js console         # Ensure the daemon is running and print the Web Console URL
node dist/index.js status          # Print daemon health, build fingerprint, and session counts as JSON
npm run typecheck                  # Typecheck src/ without touching dist/ or restarting the daemon
npm run build                      # Atomically build src/ -> dist/ (daemon hot-upgrades when quiet)
```

Not sure what to run next? Start with `node dist/index.js --help` (or `jaxon-agents --help` for a global npm installation).
