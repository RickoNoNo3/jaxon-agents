<div align="center">
  <img src="assets/jaxon-logo.svg" width="80" height="80" alt="JaXon Agents Logo" />
  <h1>JaXon Agents</h1>
  <h2>Your Persistent Multi-Model Coding Team</h2>
  <h3>
    🌐 <strong>English (Current)</strong> &nbsp;｜&nbsp; 👉 <a href="./README.zh-CN.md"><strong>点击切换至简体中文完整版 (<code>README.zh-CN.md</code>)</strong></a>
  </h3>
  <p>
    🧭 <a href="#core-principles"><strong>Core Philosophy</strong></a> · ⚡ <a href="#quick-start"><strong>Quick Start</strong></a> · 📦 <a href="#examples"><strong>Examples</strong></a> · 🤖 <a href="./README.agent.md"><strong>Manual for Master Agents (<code>README.agent.md</code>)</strong></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="Illustrative demo: role-driven collaboration through the JaXon station hub — planner, coders (with a temporary helper joining mid-run and stepping out when done), and reviewer coordinate on boards while the Master agent decides each next step live." />
</p>
<p align="center">
  <em><strong>Role-Driven Collaboration Demo</strong>: Roles hand off on shared boards, and your Master CLI steers each next step live.</em><br/>
  <em><strong>角色协同示意动画</strong>：各角色通过共享看板交接，主控 CLI 按现场进展实时调度下一步。</em>
</p>

---

<h2 id="core-principles">🧭 Core Design Philosophy: Live Teamwork Without Static Workflows</h2>

**JaXon Agents** is a local background service that gives your coding CLI (**Claude Code**, **Codex**, or **OpenCode**, acting as **Master**) a persistent team of specialized AI roles coordinating on shared Markdown boards—without pre-drawn workflow graphs (DAGs) or workflow DSLs. It operates around three principles:

### 1. Plans Never Survive First Contact with the Codebase — No Pre-Drawn Flowcharts

![Live Station activity graph in the Web Console showing member nodes shaded by activity, one-line session topics, and time-decaying dispatch, report, and peer reminder links](docs/assets/station-activity.png)

<em><strong>Captured live from the real dogfooding Station building JaXon itself</strong> (role names shown are from this project's own team): the lines trace live Master dispatches, role reports, and direct peer reminders.</em>

> **No plan survives first contact with the codebase**: doing the work uncovers new knowledge, and that new knowledge has every right to redraw the boundaries of the job. JaXon refuses predetermined pipeline topologies and hardwired arrows—skipping brittle SOPs to stay focused on understanding the goal, judging new developments, and adjusting course live.

- **Dispatches State the Goal; Roles Decide the Approach**: The **Master** *(your coding CLI)* states the target goal and completion criteria, passes any explicit human instructions verbatim, and leaves the concrete method to each role.
- **Shared Boards & Direct Peer Reminders**: Every role maintains a **Shared Board** *(an auto-synced Markdown notepad for plans and conclusions)*, updates its board with its current approach before modifying files, and sends direct peer reminders to wake or guide a colleague without the Master copy-pasting in the middle.
- **Live Course Correction**: Implementation bugs go back to the coder role, design flaws go back to the planner role, and heavy parallel work brings in extra role sessions or cloned role presets on the fly.

### 2. The Boss Is the Boss; The Staff Are the Staff — Persistent Team, Any Master CLI

> **The boss is the boss, and the staff are the staff**: the boss can change while the crew keeps moving steadily forward. Carrying clear responsibilities, unbroken history, and shared records gives each role its place—JaXon's master-agnostic, always-on MCP architecture lets you switch coding clients anytime while sub-agent workspaces keep running.

- **Switch Master Clients Anytime**: A local background **Daemon** *(resident background service)* hosts your team **Station** *(a team workspace pairing plain-language team rules with a role roster)* over **MCP** *(Model Context Protocol, the standard protocol connecting AI coding CLIs to local tools)*. You can use **Claude Code**, **Codex**, or **OpenCode** as Master and switch clients mid-project.
- **Persistent Sessions & Shared Boards**: Closing your terminal never wipes the team—idle role sessions hibernate on local disk with their full conversation history, ready to wake or rotate to a clean session with board handoff.

### 3. Real Teamwork Takes Different Minds — Per-Role Models, Tools & Memory

> **Real teamwork takes different minds, not three hats on the same brain**: collective intelligence comes from giving every role room to grow with different knowledge, fitting tools, and independent judgment. JaXon opens the full "Model — Prompt — Tools — Skills — Memory" chain for recursive self-improvement (RSI) on every role.

- **What You Can Freely Configure**: Bind each role preset in the same Station to a fitting model—mixing **subscription OAuth** *(Anthropic, OpenAI, Codex)*, **built-in APIs** *(Claude, GPT, Gemini, OpenRouter, DeepSeek, xAI, Groq, etc.)*, **compatible custom gateways**, and **zero-auth local `127.0.0.1` models** *(Ollama / vLLM)*—and customize each role's instructions, tool permissions, external MCP services, and skills.
- **How Roles Accumulate Experience Within Hard Boundaries**: You can switch an existing role session's model in place while keeping its history, and across iterations each role accumulates versioned configuration snapshots and shared board memory—while hard permission boundaries (such as locking a reviewer role to read-only tools) always remain enforced.

- **Switch *(when your work spans multiple days or coding clients)***: When you need a dynamic self-organizing team without static flowcharts—and want to switch coding clients or return days later to direct the exact same crew—put your team on JaXon, where roles, sessions, and boards stay resident in the background service.
- **Add *(keep quick one-window tasks as is; put multi-role projects on JaXon)***: Keep using your coding client's built-in helper for quick parallel subtasks inside a single terminal window, and put cross-window, cross-client, multi-role projects on JaXon—each handling its own layer.

---

<h2 id="quick-start">⚡ Quick Start</h2>

### 1. One Sentence to Let Your AI CLI Install & Connect JaXon

You already use **Claude Code**, **Codex**, or **OpenCode**—do not waste time hand-editing JSON/TOML config files. Send this one sentence to your coding CLI and let it install, start, and wire up JaXon for you:

```text
Clone https://github.com/RickoNoNo3/jaxon-agents, run ./init.sh (or node scripts/init.mjs on Windows) to start the background daemon, add dist/index.js to your MCP configuration (see examples/mcp-clients/), and print the local Web Console URL.
```

<details>
<summary><strong>🔧 Manual Commands, OS Requirements &amp; MCP Config Snippets (for AI execution / manual inspection)</strong></summary>

- **Requirements**: Linux, macOS (`arm64` / `x64`, with Xcode Command Line Tools `xcode-select --install`), or Windows `x64` (2022+ release, PowerShell without WSL, NTFS, .NET Framework 4, Git, built-in `tar.exe`, and Developer Mode / symlink privilege) with **Node.js `>= 22.19.0`** (`npm` included).
- **Build & Start Daemon**:
  ```bash
  git clone https://github.com/RickoNoNo3/jaxon-agents.git
  cd jaxon-agents
  ./init.sh   # Windows PowerShell: node scripts/init.mjs or .\init.cmd
  ```
  Prints the local Web Console URL (default `http://127.0.0.1:7391`; on a remote Linux host, forward via `ssh -L 7391:127.0.0.1:7391 user@example-host`).
- **MCP Client Config Templates ([`examples/mcp-clients/`](./examples/mcp-clients/))**:
  - **Claude Code (`~/.claude.json` or `.mcp.json`)**: [`examples/mcp-clients/claude-code.json`](./examples/mcp-clients/claude-code.json)
  - **Codex (`~/.codex/config.toml`)**: [`examples/mcp-clients/codex.toml`](./examples/mcp-clients/codex.toml)
  - **OpenCode V2 (`~/.config/opencode/opencode.json`)**: [`examples/mcp-clients/opencode.json`](./examples/mcp-clients/opencode.json)

</details>

### 2. What Actually Needs You: Ask Master, or Ask JaXon

Open the local Web Console (`http://127.0.0.1:7391`) for a one-time credential setup: add your model provider credentials in **Connections** *(OAuth, API Key, Custom endpoint, or a zero-auth local `127.0.0.1` Ollama/vLLM model)*, and in **Agents** bind a model to **`JaXon`** *(the built-in team-builder assistant named after the project, which creates and updates roles and Stations for you)*. After that, **everything in daily use is just plain-language chat**:

- **🗣️ Ask Master *(in your coding CLI)***: Tell your coding CLI what you want to build. Your Master CLI automatically asks the built-in **`JaXon`** assistant to scaffold roles and Stations, dispatches goals to the team, and coordinates handoffs on shared boards. Whenever you state explicit instructions on wording, file paths, or commands in chat, Master forwards your exact requirements directly to the team roles.
- **🎩 Ask JaXon *(in the Web Console)***: Click **Ask JaXon** in the bottom-right corner of the Web Console anytime to create or clone role presets, switch a role's model connection, or adjust Station rules in plain language. *(You can also type directly into any active role session's console chat box to guide it live.)*

> 💡 **Author's Model Note**: From hands-on testing, **GPT-6 and newer models** excel when assigned to **code implementation and mathematical analysis** roles—use caution before assigning them to other roles (and avoid making them the Master agent).

---

<h2 id="examples">📦 Examples</h2>

### Typical Example: Plan ⇄ Code ⇄ Independent Review (`dev-loop`)

> Full example directory: [`examples/stations/dev-loop/`](./examples/stations/dev-loop/) · Role presets: [`planner`](./examples/agents/planner/) · [`coder`](./examples/agents/coder/) · [`reviewer`](./examples/agents/reviewer/) · End-to-end trace: [`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)

#### Motivation: Splitting Planning, Coding & Read-Only Review Prevents Self-Review Blind Spots

Suppose you are adding a sliding-window rate limiter to an existing service while keeping backward compatibility:

1. **Prevent silent design compromises during coding**: When one single session both writes the plan and implements the code, hitting an unexpected interface gap mid-file tempts it to quietly water down the design just to finish. In `dev-loop`, **`planner`** owns the design document while **`coder`** must treat it as read-only—if the design conflicts with the codebase, `coder` records the blocker on its board and stops so Master can route the design change back to `planner`.
2. **Eliminate self-review blind spots and stray workspace edits**: A session that just wrote 300 lines of code rarely catches its own edge-case bugs, and a reviewer with write access tends to edit files directly without running the coder's typecheck loop. In `dev-loop`, **`reviewer`** uses a different model family and is **locked to read-only file inspection tools**, posting `Agree / Disagree` with exact `file:line` references on its board and classifying each issue as a **design flaw** (back to `planner`) or **implementation bug** (back to `coder`).

| Role in `dev-loop` | Preset & Tool Access | Role Boundary & Collaboration Flow |
|---|---|---|
| **`planner`** | [`examples/agents/planner/`](./examples/agents/planner/)<br>Codebase read/write + external docs lookup | Surveys the codebase, writes and updates the architecture plan with module boundaries and testable criteria, and summarizes key decisions on the `planner` board. |
| **`coder`** *(+ optional `coder-alt`)* | [`examples/agents/coder/`](./examples/agents/coder/)<br>Full workspace read/write + shell verification | Updates its board with its approach first, implements production code while keeping the design document strictly read-only, runs typechecks, and sends a peer reminder to `reviewer` (or reports blockers on its board). |
| **`reviewer`** | [`examples/agents/reviewer/`](./examples/agents/reviewer/)<br>**Read-only file inspection** | Audits code against the design plan and `coder`'s board with zero file modifications; reports `Agree / Disagree` + `file:line` + `design vs. implementation` on the `reviewer` board. |

#### How to Run It: Just Tell Your Master CLI

Open your MCP-connected coding CLI (**Claude Code**, **Codex**, or **OpenCode**) and say:

```text
Ask JaXon to create the planner, coder, and reviewer presets and the dev-loop Station from /path/to/jaxon-agents/examples, then coordinate dev-loop on /path/to/your-project to design, implement, and review: <your feature requirement>
```

What happens next automatically:
1. **Master** writes the project goal and boundaries to the shared Master board (automatically visible to every member each turn) and dispatches `planner`.
2. **`planner`** updates its board, drafts the design plan, and hands off; Master locks the approved plan path on the Master board and dispatches `coder`.
3. **`coder`** records its approach on the `coder` board before touching code, implements the feature (or stops on a design blocker for `planner` to revise), verifies with `tsc --noEmit`, and sends a direct peer reminder to wake `reviewer`.
4. **`reviewer`** inspects the changes read-only and posts `file:line` findings on the `reviewer` board; Master routes any implementation fixes back to `coder` (reusing the same persistent session and prompt cache) until `reviewer` signs off.

---

### More Runnable Examples in [`examples/`](./examples/)

Every example in [`examples/`](./examples/) is sanitized, ready to import via **Ask JaXon** or **Ask Master**, and breaks down **task motivation → JaXon runtime mechanisms → role configuration details**:

- **Collaboration Stations ([`examples/stations/`](./examples/stations/))**:
  - [`examples/stations/dev-loop/`](./examples/stations/dev-loop/) — **Plan ⇄ Code ⇄ Independent Review loop**: Dynamic multi-directional bounce-back between planning, coding, and read-only review.
  - [`examples/stations/parallel-coders/`](./examples/stations/parallel-coders/) — **Contract-first dual-track parallel coding + merged review**: `planner` freezes shared types and disjoint file sets first, two coders run concurrently without file collisions, and `reviewer` verifies cross-module integration.
  - [`examples/stations/research-writer/`](./examples/stations/research-writer/) — **Codebase contract research → technical writing → fact & sanitization check**: Eliminates parameter hallucinations, schema drift, and leaked local paths in technical documentation.
- **Role & Endpoint Presets ([`examples/agents/`](./examples/agents/))**:
  - [`examples/agents/planner/`](./examples/agents/planner/) · [`examples/agents/coder/`](./examples/agents/coder/) · [`examples/agents/reviewer/`](./examples/agents/reviewer/) — Core engineering presets with role-specific prompts, tool boundaries, and external documentation lookup.
  - [`examples/agents/local-qwen/`](./examples/agents/local-qwen/) — **Zero-auth local `127.0.0.1` Ollama / vLLM preset**: Connects directly to loopback inference endpoints (`http://127.0.0.1:11434/v1`) without requiring a Connection or API key.
  - [`examples/agents/custom-gateway/`](./examples/agents/custom-gateway/) — **Enterprise / third-party custom gateway preset**: Demonstrates OpenAI-, Anthropic-, or Google-compatible custom endpoints with isolated credentials.
- **End-to-End Dispatch Traces ([`examples/workflows/`](./examples/workflows/))**:
  - [`examples/workflows/01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md) — Full request/response walkthrough of `dev-loop`, including cold-start context delivery, coding blocker bounce-back to `planner`, progressive checkpoint waits, and review rework.
  - [`examples/workflows/02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md) — Credential prompt recovery, cloning role variants, and live roster cutover without interrupting active turns.
- **MCP Client Configs ([`examples/mcp-clients/`](./examples/mcp-clients/))**:
  - [`claude-code.json`](./examples/mcp-clients/claude-code.json) · [`codex.toml`](./examples/mcp-clients/codex.toml) · [`opencode.json`](./examples/mcp-clients/opencode.json)

---

## Manual for Master Agents & Daily CLI

- **[Manual for Master Agents (`README.agent.md`)](./README.agent.md)**: Complete MCP tool contracts, state machines, event-driven waiting policy, two-tier dispatch gate, and session switching rules for master agents and engineering implementers.

```bash
node dist/index.js --help          # List available commands
node dist/index.js console --help  # Explain console options (--json, --open, --no-open)
node dist/index.js console         # Ensure the daemon is running and print the Web Console URL
node dist/index.js status          # Print daemon health, build fingerprint, and session counts as JSON
npm run typecheck                  # Typecheck src/ without touching dist/ or restarting the daemon
npm run build                      # Atomically build src/ -> dist/ (daemon hot-upgrades when quiet)
```
