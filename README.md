<div align="center">
  <img src="assets/jaxon-logo.svg" width="80" height="80" alt="JaXon Agents Logo" />
  <h1>JaXon Agents</h1>
  <p>
    <strong>Your AI coding CLI as Master of a persistent multi-model team on shared boards—with no pre-drawn workflow graph (no DAG / no DSL).</strong><br/>
    <sub><strong>让你的 AI 编码 CLI 坐镇主控（Master），统领常驻多模型小团队——拒绝预画死流程图（无 DAG / 无 DSL），看板留痕、现场研判。</strong></sub>
  </p>
  <h3>
    🌐 <strong>English (Current)</strong> &nbsp;｜&nbsp; 👉 <a href="./README.zh-CN.md"><strong>点击切换至简体中文完整版 (<code>README.zh-CN.md</code>)</strong></a>
  </h3>
  <p>
    🧭 <a href="#core-principles"><strong>Core Philosophy</strong></a> · 🎯 <a href="#three-scenarios"><strong>3 Scenarios</strong></a> · ⚡ <a href="#quick-start"><strong>Quick Start</strong></a> · 📦 <a href="./examples/"><strong>Examples</strong></a> · 🤖 <a href="./README.agent.md"><strong>Manual for Master Agents (<code>README.agent.md</code>)</strong></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="Illustrative demo: role-driven collaboration through the JaXon station hub — planner, coders (with a temporary helper joining mid-run and stepping out when done), and reviewer coordinate on boards while the Master agent decides each next step live." />
</p>
<p align="center">
  <sub>
    <em><strong>Role-Driven Collaboration Demo</strong>: Planning, coding (plus a temporary helper joining mid-run), and review roles hand off work on shared boards. Your coding CLI acts as Master and decides each next step live—no pre-drawn workflow graph required.</em><br/>
    <em><strong>角色协同示意动画</strong>：规划、编码（含中途按需加入、完成后退场的临时帮手）与评审通过共享看板交接。你的编码 CLI 坐镇主控（Master），根据每一步的新发现实时决定下一步，无需预先画死流程图。</em>
  </sub>
</p>

<div align="center">
  <h3>🌐 下面进入英文正文 · 需要中文版？ 👉 <a href="./README.zh-CN.md"><strong>立即切换至简体中文完整文档 (<code>README.zh-CN.md</code>)</strong></a></h3>
</div>

---

<h2 id="core-principles">🧭 Core Design Philosophy: Why JaXon Rejects Static DAGs &amp; Workflow DSLs</h2>

Single-agent sessions drown in context noise, while most multi-agent frameworks force you to pre-draw static DAGs or write workflow DSLs before reading a line of code—**JaXon Agents** skips pre-drawn flowcharts entirely, operating around three principles:

### 1. No Plan Survives First Contact with the Codebase

![Live Station activity graph in the Web Console showing member nodes shaded by activity, one-line session topics, and time-decaying dispatch, report, and peer reminder links](docs/assets/station-activity.png)

<sub><em><strong>It really works like this — captured live from the actual 10-role dogfooding Station building JaXon itself (<code>127.0.0.1</code> Web Console)</strong>: nodes show active and idle roles, while links trace live Master dispatches, role reports, and peer reminders (<code>cue</code>).</em></sub>

> **No plan survives first contact with the codebase**: doing the work uncovers new knowledge, and that new knowledge has every right to redraw the boundaries of the job. JaXon refuses predetermined pipeline topologies and hardwired arrows—skipping brittle SOPs to stay focused on understanding the goal, judging new developments, and adjusting course live.

- **Dispatches State the Goal; Roles Decide the Approach**: Inside a **Station** *(team workspace)*, the **Master** *(your coding CLI)* dispatches goals and acceptance criteria while the background daemon blocks step-by-step micromanagement.
- **Shared Boards & Direct Peer Reminders (`cue`)**: Roles record conclusions on their shared **Board** and send peer reminders (**`cue`**) to wake colleagues for direct alignment without the Master copy-pasting in the middle.
- **Live Course Correction**: Code slips go back to coding, spec flaws go back to planning, and heavy parallel work brings in temporary helpers via the built-in quartermaster **JaXon**.

### 2. The Boss Is the Boss; The Staff Are the Staff

> **The boss is the boss, and the staff are the staff**: the boss can change while the crew keeps moving steadily forward. Carrying clear responsibilities, unbroken history, and shared records earns each role its seat—JaXon's master-agnostic, always-on MCP architecture lets you switch coding clients anytime while sub-agent workspaces keep running.

- **Switch Master Clients Anytime**: The local background **Daemon** hosts every Station over **MCP**, so you can use **Claude Code**, **Codex**, or **OpenCode** as **Master** and switch clients mid-project.
- **Persistent Sessions & Shared Boards**: Closing your terminal never wipes the team—idle member sessions and shared **Boards** persist on disk, while the daemon monitors context load to advise when to continue vs. rotate to a fresh session.

### 3. Real Teamwork Takes Different Minds, Not Three Hats on One Brain

> **Real teamwork takes different minds, not three hats on the same brain**: collective intelligence never comes from pinning different job titles onto one identical setup, but from giving every role room to grow with different knowledge, fitting tools, and independent judgment. JaXon opens the full "Model — Prompt — Tools — Skills — Memory" chain for recursive self-improvement (RSI) on every sub-agent.

- **Heterogeneous Model Freedom**: Bind each role in the same Station to its best-fit model—freely mixing **subscription OAuth** *(Anthropic, OpenAI, Codex)*, **built-in APIs** *(Claude, GPT, Gemini, OpenRouter, DeepSeek, xAI, Groq, etc.)*, **compatible custom gateways**, and **zero-auth local `127.0.0.1` models** *(Ollama / vLLM)* with daemon-isolated credentials.
- **Independent Role Evolution (RSI)**: Each role independently evolves its own versioned instructions, tool permissions (e.g., locking reviewers to read-only), external MCP servers, skill packages, and long-lived board memory across iterations.

---

<h2 id="three-scenarios">🎯 Three Core Scenarios (3 Sentences Each)</h2>

### Scenario A: Adapt Boundaries Live Without Pre-Drawn Graphs
1. When real work uncovers a missing interface or a new parallel task, no workflow graph needs rewiring. Members post findings on their shared board or send a peer reminder (`cue`) to align, while the Master *(your coding CLI)* routes back to planning or asks the built-in quartermaster to add or remove roles live.
2. If the Master tries to micromanage how a member works (e.g., `"Rewrite Section 3 as ..., split into three paragraphs of two sentences each"`), the daemon intercepts the prescriptive dispatch and prompts it to state the goal, references, and completion criteria instead.
3. **Try it yourself**: Ask your Master CLI to send a step-by-step micromanaging instruction to a Station member, watch the daemon intercept it, and see the member record its own approach on its board once resent as a goal.

### Scenario B: Close the Terminal or Switch Coding CLIs Without Losing Your Team
1. Dispatch your coding and review roles from Claude Code on Monday and close your laptop. Connect from Codex or OpenCode on Wednesday and keep directing the exact same team, boards, and progress in the background daemon.
2. Idle member sessions automatically hibernate to local disk with their full conversation history, ready to wake right where they left off—or rotate cleanly to a fresh session with board handoff when multi-version history gets crowded.
3. **Try it yourself**: Dispatch a task from Client A and exit the terminal, then open Client B to inspect the running team and continue directing the same roles.

### Scenario C: Switch or Add Alongside Single-Session Sub-Agents
1. **Switch**: When your daily work spans multiple days, client switches, or heterogeneous models that need persistent role boards and independent toolsets, run that team on a JaXon Station.
2. **Add**: Keep lightweight in-session sub-agents for quick parallel subtasks inside a single terminal window, and put cross-session, cross-client persistent teams on JaXon—each handling its own layer cleanly.

---

<h2 id="quick-start">⚡ Quick Start</h2>

> 💡 **Zero-Friction Setup: Let Your Coding Agent Install & Configure JaXon for You**
>
> Since you already use **Claude Code**, **Codex**, or **OpenCode**, **you do not need to manually check dependencies, type build commands, or hand-edit JSON/TOML files below**—just hand this repository URL (or this README) to your coding Agent and say:
> ```text
> Follow the Quick Start in https://github.com/RickoNoNo3/jaxon-agents to check my environment, build and start the JaXon background daemon, and add it to your MCP configuration.
> ```
> The requirements and steps below are written so your coding Agent can execute them automatically (and so you can inspect what it does). Once connected and you bind your model credentials in the local Web Console, creating roles and assembling Stations is just as hands-free—tell your Master Agent what you want to build, and it will ask the built-in quartermaster **JaXon** to configure the entire crew for you!

> **Requirements**:
> - **Core**: Linux, macOS (Apple Silicon `arm64` / Intel `x64`), or Windows `x64` (OS release from **2022 or later**) with **Node.js `>= 22.19.0`** (including `npm`).
> - **macOS Add-on**: **Xcode Command Line Tools** (`xcode-select --install`).
> - **Windows `x64` Add-on**: Runs directly in PowerShell without WSL; requires NTFS, .NET Framework 4, Git, built-in `tar.exe`, and Developer Mode (or file symbolic-link privilege) so sessions can share credentials.

### 1. Build & Start the Background Daemon

```bash
git clone https://github.com/RickoNoNo3/jaxon-agents.git
cd jaxon-agents
./init.sh
```

`./init.sh` checks Node.js, installs dependencies, builds the project, starts the singleton background daemon, and **prints the local Web Console URL** to your terminal (starting from `http://127.0.0.1:7391` and choosing the first available loopback port; it prints the URL without auto-opening a browser).

- **macOS**: Run `./init.sh` or `node scripts/init.mjs` to build and start the background daemon.
- **Windows**: Run `node scripts/init.mjs` or `.\init.cmd` in PowerShell to build and start the background daemon.
- **Open the Console**: Open the printed URL in your browser. *(On a remote Linux host, forward the printed port via `ssh -L 7391:127.0.0.1:7391 user@example-host`.)*

### 2. Connect Your Coding CLI via MCP

Point your MCP client at `node /path/to/jaxon-agents/dist/index.js` (full templates in [`examples/mcp-clients/`](./examples/mcp-clients/)):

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

### 3. Bind a Model in the Console & Prompt Your CLI in Plain Language

You do not need to manually pre-build roles or stations before starting work:

1. Open the local Web Console → **Connections** and add your model connection(s)—**OAuth**, **API**, any OpenAI-, Anthropic-, or Google-compatible **Custom** endpoint, or a zero-auth local `127.0.0.1` Ollama / vLLM endpoint ([`examples/agents/local-qwen/`](./examples/agents/local-qwen/)).
2. In **Agents**, bind a model to the built-in **`JaXon`** quartermaster (saving runs an automatic readiness check).
   > 💡 **Author's Personal Model Note**: From my own hands-on testing, **GPT-6 and newer models** shine when assigned to **code implementation and mathematical analysis** roles—exercise caution before using them for other roles (and especially avoid making them the Master agent), where they tend to leave the workspace tangled.
3. In your MCP-connected coding CLI, simply describe your goal in plain language (your CLI automatically discovers and calls JaXon's tools):

```text
Connect to JaXon, ask the built-in quartermaster to assemble a Station with planning, coding, and independent review roles for /path/to/your-project, and coordinate the team as Master to complete: <Your requirement>
```

---

### Key Concepts in 30 Seconds

<details>
<summary><strong>📖 Expand Key Concepts (how the pieces fit together in 30 seconds)</strong></summary>

| Concept | One-Sentence Explanation |
|---|---|
| **Master Agent *(Your Coding CLI)*** | The coding CLI you already use (**Claude Code**, **Codex**, or **OpenCode**), which sets the goal, delegates work, and decides each next step from board updates. |
| **Background Daemon** | The local resident service (serving the `127.0.0.1` Web Console) that keeps member sessions and workspaces alive even when your CLI terminal closes. |
| **Collaboration Station** | A team workspace pairing plain-language collaboration rules with a role roster—with no pre-drawn workflow graph (no DAG / no DSL). |
| **Shared Board & Peer Reminder (`cue`)** | Each role maintains an auto-synced Markdown Board for plans and conclusions (writing to a board never auto-triggers steps), and sends peer reminders (`cue`) to wake colleagues when board alignment is needed. |
| **Built-in Quartermaster (`JaXon`)** | The built-in team builder that scaffolds and updates role presets and Stations from plain-language requests. |

</details>

---

## Examples, Manual for Master Agents & Daily CLI

- **Runnable Examples ([`examples/`](./examples/))** *(each example breaks down why the task maps to its team structure, why JaXon fits it, why each member is configured as it is, and what to watch for in practice)*:
  - **Stations ([`examples/stations/`](./examples/stations/))**: [`dev-loop`](./examples/stations/dev-loop/) (Plan ⇄ Code ⇄ Review), [`parallel-coders`](./examples/stations/parallel-coders/) (parallel coding + review), [`research-writer`](./examples/stations/research-writer/) (research → writing → fact check).
  - **Agent Presets ([`examples/agents/`](./examples/agents/))**: [`planner`](./examples/agents/planner/), [`coder`](./examples/agents/coder/), [`reviewer`](./examples/agents/reviewer/), [`local-qwen`](./examples/agents/local-qwen/) (zero-auth local Ollama/vLLM), [`custom-gateway`](./examples/agents/custom-gateway/) (enterprise custom gateway).
  - **End-to-End Traces ([`examples/workflows/`](./examples/workflows/))**: [`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md) (board handoffs & review bounce-back) and [`02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md) (credential recovery & live roster cutover).
- **[Manual for Master Agents](./README.agent.md) (`README.agent.md`)**: Complete MCP tool contracts, state machines, and protocol specification for master agents and engineering implementers.

```bash
node dist/index.js --help          # List available commands
node dist/index.js console --help  # Explain console options (--json, --open, --no-open)
node dist/index.js console         # Ensure the daemon is running and print the Web Console URL
node dist/index.js status          # Print daemon health, build fingerprint, and session counts as JSON
npm run typecheck                  # Typecheck src/ without touching dist/ or restarting the daemon
npm run build                      # Atomically build src/ -> dist/ (daemon hot-upgrades when quiet)
```

Not sure what to run next? Start with `node dist/index.js --help` (or `jaxon-agents --help` for a global npm installation).
