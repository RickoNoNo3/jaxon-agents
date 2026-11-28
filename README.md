<div align="center">
  <img src="assets/jaxon-logo.svg" width="80" height="80" alt="JaXon Agents Logo" />
  <h1>JaXon Agents</h1>
  <p><strong>No static DAGs. No workflow DSLs. Your coding CLI leads; a persistent multi-model crew adapts live.</strong></p>
  <p>
    🌐 <strong>English (current)</strong> · <a href="./README.zh-CN.md">简体中文版 (<code>README.zh-CN.md</code>)</a> · 🧭 <a href="#core-principles"><strong>Core Philosophy</strong></a> · 🎯 <a href="#three-scenarios"><strong>3 Scenarios</strong></a> · ⚡ <a href="#quick-start"><strong>Quick Start</strong></a> · 📦 <a href="./examples/"><strong>Examples</strong></a> · 🤖 <a href="./README.agent.md"><strong>Manual for Master Agents (<code>README.agent.md</code>)</strong></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="Illustrative demo: role-driven collaboration through the JaXon station hub — planner, coders (with a temporary helper joining mid-run and stepping out when done), and reviewer coordinate on boards while the lead agent decides each next step live." />
</p>
<p align="center">
  <sub><em><strong>Role-Driven Collaboration Demo</strong>: Across the <strong>JaXon</strong> hub, <code>planner</code>, <code>coder</code>, a temporary helper joining mid-run and stepping out cleanly when done, and <code>reviewer</code> hand off work on shared Markdown Boards and peer <code>cue</code> requests while your coding CLI decides every move live from newly uncovered knowledge—never from a pre-drawn workflow graph.</em></sub>
</p>

---

<h2 id="core-principles">🧭 Core Design Philosophy: Why JaXon Rejects Static DAGs &amp; Workflow DSLs</h2>

Single-agent sessions degrade quickly when one context window tries to plan, edit dozens of files, and review its own work—yet most multi-agent frameworks swing to the opposite extreme, forcing you to wire up static directed acyclic graphs (DAGs) or rigid workflow DSLs before inspecting a single line of code. By design, **JaXon Agents** provides no executable graph and never compiles natural language into a hidden scheduler. It is built on three core principles:

### 1. There Is No Eden in Real Work

> **There is no Eden in real work**: plans never survive contact with reality. Work itself generates new knowledge, and that new knowledge has the right to redefine the original boundaries of the job. JaXon never locks workflows into predetermined, rigid pipeline topologies—it rejects hardwired arrows and embraces live adaptation, steering clear of exception-ridden SOPs and KPIs that look smooth on paper but constantly derail in practice, and staying focused on understanding the goal, judging new developments, and adjusting course. That is what intelligence means.

In a JaXon **Station**, roles establish clear responsibilities and acceptance criteria up front in plain language (`STATION.md`) and synchronize conclusions during execution on auto-injected **Markdown Boards**:
- **Dispatches State the Goal; Each Role Writes Its Own Approach**: The lead agent (`master`) dispatches goals, reference pointers (`refs`), and completion criteria (`done_when`). The daemon's dispatch gate rejects micromanaging dispatches that prescribe implementation steps (`DISPATCH_PRESCRIPTIVE`), leaving each role to record its own approach on its board.
- **Boards Hold State; `cue` Connects Peers Directly**: Writing to a Board passively records conclusions without auto-triggering workflow steps. When a member wants a teammate to act on updated board notes, it sends a peer **`cue`** request (waking an idle colleague or steering into a running colleague at the next tool boundary) without the lead agent copy-pasting transcripts in the middle.
- **Live Course Correction from New Knowledge**: When `reviewer` flags a simple code slip, the lead routes back to `coder`; when `PLAN.md` itself is flawed, the lead routes back to `planner` instead of trapping `coder` in a dead loop; when heavy parallel work appears, the lead calls `ask_jaxon` to bring in a temporary helper; when a product ambiguity surfaces, the lead pauses to let the human decide.

![Live Station activity graph in the Web Console showing member nodes shaded by activity, one-line session topics, and time-decaying dispatch, report, and cue links](docs/assets/station-activity.png)

<sub><em>Above is a <strong>Station Activity Graph</strong> running live in the local Web Console (<code>127.0.0.1</code>): each role appears as a node shaded by current activity, listing one-line topics for its sessions (<code>-ing</code> while running, past tense once finished). Dispatch, report, and peer <code>cue</code> links fade over time across switchable <code>1m / 10m / 1h / 1d</code> windows.</em></sub>

### 2. The Boss Is the Boss; The Staff Are the Staff

> **The boss is the boss, and the staff are the staff**: the boss can change, while the crew keeps moving steadily forward. When a member takes on a clear responsibility, carries an unbroken working history, keeps a record on their desk, and responds to teammates' expectations, they truly earn their seat. JaXon uses a lead-agnostic, always-on MCP architecture—pick whichever interactive coding client you prefer, and any sub-agent workspace can pick up and continue work at any time.

- **Switch Lead Clients Anytime**: A singleton local background daemon hosts every Station so you can connect from **Claude Code**, **Codex**, or **OpenCode**—and switch clients mid-project while directing the exact same roles.
- **Persistent Sessions, Desk Boards & Continuity Guardrails**: Closing your terminal never wipes the team. Idle member `Pi` sessions go `dormant` on disk (`session.jsonl`), role boards (`<your_board>`) persist, and the daemon evaluates context load against each role's redundancy tolerance (`session_switch`) so the lead can either wake the existing session or replace it cleanly (`on_replace`) with board handoff.

### 3. Three Cobblers Outwit a Mastermind

> **Three cobblers outwit a mastermind**: true collective intelligence and complementary mastery are never created by pinning different job titles onto the same brain. Every member needs room to grow independently—absorbing different knowledge, wielding fitting tools, and forming independent judgment. JaXon opens the full "Model — Prompt — Tools — Skills — Memory" chain for recursive self-improvement (RSI) on every sub-agent, letting intelligence grow.

- **Model Freedom**: Bind each role in the same Station to its best-fit model and billing channel—mixing **subscription OAuth** *(Anthropic, OpenAI, OpenAI Codex)*, **built-in provider APIs** *(Claude, GPT, Gemini, OpenRouter, DeepSeek, xAI, Groq, etc.)*, **any OpenAI-, Anthropic-, or Google-compatible custom endpoint** *(`baseUrl` + `modelId`)*, and **zero-auth local `127.0.0.1` models** *(Ollama / vLLM)*, with live in-place model/connection switching for existing sessions (`agent_update`). Credentials stay `0600`-isolated in the local daemon (`NEEDS_HUMAN_AUTH` when missing) and never enter model context.
- **Prompt, Tools, Skills & Memory Freedom**: Give each preset its own versioned system instructions (`APPEND_SYSTEM.md`), role-scoped tool permissions (`settings.json`—for example, locking `reviewer` to strictly read-only tools), dedicated external MCP servers (`mcp.json`), role-specific skill directories (`skills/`), and long-lived session and board memory.

> 💡 **Author's Field Note**: From my own hands-on experience, exercise caution before using **GPT-6 and newer models** for work outside **code implementation and mathematical analysis**—and especially avoid putting them in the lead agent seat, where they tend to leave the workspace increasingly tangled.

---

<h2 id="three-scenarios">🎯 Three Core Scenarios (3 Sentences Each)</h2>

### Scenario A: No DAG / No DSL—Adapt Boundaries Live with Daemon Dispatch Guardrails
1. When real work uncovers a spec flaw or a new parallel track, no workflow graph needs rewiring: members post findings on their boards and send peer `cue` requests while the lead agent routes back to `planner` or calls `ask_jaxon` to adjust the roster live.
2. If the lead agent tries to micromanage how a member works (e.g., `"Rewrite Section 3 as ..., split into three paragraphs of two sentences each"`), the daemon rejects the dispatch (`DISPATCH_PRESCRIPTIVE`) and returns a goal-and-criteria rewrite shape (`refs` + `done_when`).
3. **Try it yourself**: Send that prescriptive sentence from any MCP client to a Station member, read the rejection shape, and resend it as a goal so the member writes its own approach on its board.

### Scenario B: Close the Terminal or Switch Coding CLIs Without Losing Your Team
1. Dispatch `coder` and `reviewer` from Claude Code on Monday and close your terminal; connect from Codex or OpenCode on Wednesday and keep directing the exact same roles in the background daemon.
2. Member sessions automatically save to disk as `dormant` when idle while role boards persist on disk, so `session_send` wakes the original conversation with its full context (or `on_replace` rotates to a fresh session when context redundancy is high).
3. **Try it yourself**: Dispatch a task from Client A and exit, then open Client B, run `session_list` to see the `dormant` session, and call `session_send` to continue where it left off.

### Scenario C: Switch or Add Alongside In-Session Sub-Agent Tools
1. **Switch**: When your daily workflow spans multiple days, client switches, or heterogeneous models that need persistent role boards and independent toolsets, run that team on a JaXon Station.
2. **Add**: Keep `pi-subagents` for quick in-session parallelism inside a single terminal, and put cross-session, cross-client persistent teams on JaXon—each handling its own layer cleanly.

---

<h2 id="quick-start">⚡ Quick Start</h2>

> **Requirements:** Linux, macOS (Apple Silicon/arm64 or Intel/x64), or Windows x64 (runs directly in PowerShell without WSL), on an OS release from **2022 or later**, with **Node.js `>= 22.19.0`** including npm. macOS needs **Xcode Command Line Tools** (`xcode-select --install`). Windows needs NTFS, Windows PowerShell, .NET Framework 4, Git and the built-in `tar.exe`; enable Developer Mode or grant the file symbolic-link privilege so sessions can share credentials.

### 1. Build & Start the Background Daemon

```bash
git clone https://github.com/RickoNoNo3/jaxon-agents.git
cd jaxon-agents
./init.sh
```

`./init.sh` checks Node.js, installs dependencies (`npm ci --include=dev`), atomically builds `dist/`, starts the singleton background daemon (seeding the unconfigured built-in `JaXon` preset), and **prints the local Web Console URL** to your terminal (starting from `http://127.0.0.1:7391` and choosing the first available loopback port; it prints the URL without auto-opening a browser).

- **macOS**: Run `./init.sh` or `node scripts/init.mjs` for the same `npm ci`, build, and daemon startup. Application data lives under `~/Library/Application Support/jaxon-agents`, and IPC sockets under `~/Library/Caches/jaxon-agents/r`.
- **Windows**: Run `node scripts/init.mjs` or `.\init.cmd` in PowerShell to build and start the daemon. Source mode stores data in the checkout; the npm-installed launcher defaults to `%LOCALAPPDATA%\jaxon-agents` (overridable via `JAXON_HOME`) and uses authenticated named pipes for IPC.
- **Open the Console**: Open the printed URL in your browser. *(On a remote Linux host, forward the printed port via `ssh -L 7391:127.0.0.1:7391 user@example-host`.)*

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
2. Set the master board and dispatch by goal: Write the task goal, workspace path, hard boundaries, and current plan onto the Station's `master` board (`board_write`). Delegate with full autonomy—pass the goal, reference pointers (`refs`), and completion criteria (`done_when`) so each role writes its own approach on its board, dispatch independent tracks in parallel (`session_start` / `session_send`), inspect collective status with `session_list`, and supervise active turns in short checkpointed slices via `session_read(session_id, after=cursor, wait_ms=15000)` (default `wait_until="checkpoint"`).
3. Coordinate via boards and adapt live: On each checkpoint wakeup, inspect `wake_detail`, `turn_progress`, `station_digest`, and member boards (`board_read`), and decide every next move from the new findings that emerge during execution (routing back for fixes, redirecting mid-turn with `delivery="steer"`, revising plans, or calling `ask_jaxon` mid-run to adjust the Station roster when extra hands are needed), reporting back once acceptance criteria are verified.
```

---

### Key Concepts in 30 Seconds

<details>
<summary><strong>📖 Expand Key Concepts &amp; Terminology (how the background service, stations, boards, and roles work under the hood)</strong></summary>

| Concept | First-Time Explanation & Mechanism |
|---|---|
| **Lead Agent / Master Agent (`master`)** | The coding CLI you already use (**Claude Code**, **Codex**, or **OpenCode**). *Lead Agent* and *Master Agent* refer to the same role: it posts goals on the `master` board, dispatches work to members, and decides every next step. |
| **Daemon & `Pi` Sessions** | **Daemon** is the singleton local background service (serving the live `127.0.0.1` Web Console); **`Pi`** is the underlying coding-agent runtime. The daemon hosts each sub-agent inside an isolated `Pi` session (`session.jsonl`, automatically stripping bulky `thinking` noise on `session_read`), keeping member workspaces and history alive even if your CLI terminal restarts. |
| **MCP (Model Context Protocol)** | The open protocol that connects your coding CLI to the JaXon daemon (and connects sub-agents to external tool servers). |
| **Station & Equal Member Sessions (No `DAG` / `DSL`)** | Most multi-agent frameworks overcorrect by forcing you to wire up static workflow graphs (**DAGs**, directed acyclic graphs) or rigid workflow languages (**DSLs**) before inspecting code. By design, a JaXon **Station** pairs plain-language team rules (`STATION.md`) with a role roster (`station.json`), **provides no executable graph, and never compiles natural language into a hidden scheduler**. Each role can run one or more equal persistent sessions (`session_start` to open a fresh session, `session_send` to continue, or `session_duplicate` to fork context—all sharing the role's board), and live sessions can switch model/connection sources in place when their preset is updated (`agent_update`). |
| **Board vs. `cue`** | Each role (plus `master`) maintains an auto-injected **Markdown Board** in `system` every turn—writing to a board passively records conclusions and never auto-triggers workflow steps. A **`cue`** is an explicit peer request a member sends after updating its board, waking an idle colleague or steering into a running colleague at the next tool boundary to align on the new notes. |
| **`JaXon` (`ask_jaxon`) & Full-Stack Role Presets** | **`JaXon`** (`ask_jaxon`) is the built-in quartermaster preset that creates and updates role presets and Stations from plain-language requests. Each role operates with full-stack independence across **Model — Prompt — Tools — Skills — Memory**. |

</details>

---

## Examples, Manual for Master Agents & Daily CLI

- **Runnable Examples ([`examples/`](./examples/))** *(each example breaks down why the task maps to its team structure, why JaXon fits it, why each member is configured as it is, and what to watch for in practice)*:
  - **Stations ([`examples/stations/`](./examples/stations/))**: [`dev-loop`](./examples/stations/dev-loop/) (Plan ⇄ Code ⇄ Review), [`parallel-coders`](./examples/stations/parallel-coders/) (parallel coding + review), [`research-writer`](./examples/stations/research-writer/) (research → writing → fact check).
  - **Agent Presets ([`examples/agents/`](./examples/agents/))**: [`planner`](./examples/agents/planner/), [`coder`](./examples/agents/coder/), [`reviewer`](./examples/agents/reviewer/), [`local-qwen`](./examples/agents/local-qwen/) (zero-auth local Ollama/vLLM), [`custom-gateway`](./examples/agents/custom-gateway/) (enterprise `models.json`).
  - **End-to-End Traces ([`examples/workflows/`](./examples/workflows/))**: [`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md) (board handoffs & review bounce-back) and [`02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md) (`NEEDS_HUMAN_AUTH` resume & live `station_pending` roster cutover).
- **[Manual for Master Agents](./README.agent.md) (`README.agent.md`)**: Authoritative specification for the **27 master-side MCP tools** & `jaxon://console` resource, global invariants, live session model/connection switching, session-switching policy & continue / fork / fresh-start / source-switch trade-offs (`session_switch`), daemon/relay topology, state machines, live roster switching, and atomic `src/ -> dist/` hot upgrades.

| Category | Count | Master-Side MCP Tools (full schemas & return contracts in [`README.agent.md`](./README.agent.md)) |
|---|---|---|
| **Session Lifecycle** | 8 | `session_start` · `session_duplicate` *(fork settled history)* · `session_read` *(checkpointed slice waits on one session; includes `source`, `wake_detail`, `station_digest`)* · `session_send` *(with `follows`, `proceed`, `on_replace`)* · `session_reply` · `session_interrupt` · `session_close` · `session_list` *(immediate collective snapshot; includes `snapshot_at`, `source`, `advice`)* |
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
