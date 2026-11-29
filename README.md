<div align="center">
  <img src="assets/jaxon-logo.svg" width="80" height="80" alt="JaXon Agents Logo" />
  <h1>JaXon Agents</h1>
  <h2>Your Persistent Multi-Model Team</h2>
  <h3>
    🌐 <strong>English (Current)</strong> &nbsp;｜&nbsp; 👉 <a href="./README.zh-CN.md"><strong>点击切换至简体中文完整版 (<code>README.zh-CN.md</code>)</strong></a>
  </h3>
  <p>
    🧭 <a href="#core-principles"><strong>Core Philosophy</strong></a> · ⚡ <a href="#quick-start"><strong>Quick Start</strong></a> · 📦 <a href="#examples"><strong>Examples</strong></a> · 🤖 <a href="./README.agent.md"><strong>Manual for Master Agents (<code>README.agent.md</code>)</strong></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="Illustrative demo: role-driven collaboration through the JaXon station hub — planner, coders (with a temporary helper joining mid-run and stepping out when done), and reviewer coordinate on boards while your Agent app (Master) decides each next step live." />
</p>
<p align="center">
  <em><strong>Role-Driven Collaboration Demo</strong>: Roles hand off on shared boards while your Agent app steers each step live.</em><br/>
  <em><strong>角色协同示意动画</strong>：各角色通过共享看板交接，你的 Agent 应用按现场进展实时调度。</em>
</p>

---

<h2 id="core-principles">🧭 Core Design Philosophy: Live Teamwork Without Static Workflows</h2>

**JaXon Agents** is a local background service that gives **your Agent app** (**Claude Code**, **Codex**, **OpenCode**, etc., acting as **Master**) a persistent team of specialized AI roles coordinating on shared Markdown notepad boards—without pre-drawn flowcharts.

### 1. Plans Never Survive First Contact with the Codebase — No Pre-Drawn Flowcharts

![Live Station activity graph in the Web Console showing member nodes shaded by activity, one-line session topics, and time-decaying dispatch, report, and peer reminder links](docs/assets/station-activity.png)

<em><strong>Captured live from the real dogfooding Station building JaXon itself</strong>: lines trace live Master dispatches, role reports, and direct peer reminders.</em>

> **No plan survives first contact with the codebase**: doing the work uncovers new knowledge, and that new knowledge has every right to redraw the boundaries of the job. JaXon refuses predetermined pipeline topologies and hardwired arrows—skipping brittle SOPs to stay focused on understanding the goal, judging new developments, and adjusting course live.

- **Dispatches State the Goal; Roles Decide the Approach**: Master (your Agent app) states the target and acceptance criteria, passing your explicit instructions verbatim; each role decides how to execute.
- **Shared Boards & Direct Peer Reminders**: Every role keeps a shared Markdown board, writes its approach before editing files, and sends direct peer reminders to wake or align with colleagues—no Master copy-pasting in the middle.
- **Steer Live as Facts Change**: Implementation bugs bounce back to the coder, design flaws return to the planner, and heavy work spins up parallel sessions or cloned roles on the fly.

### 2. The Boss Is the Boss; The Staff Are the Staff — Switch Your Agent App Anytime, Keep the Same Background Team

> **The boss is the boss, and the staff are the staff**: the boss can change while the crew keeps moving steadily forward. Carrying clear responsibilities, unbroken history, and shared records gives each role its place—JaXon's master-agnostic, always-on MCP architecture lets you switch human-facing apps anytime while sub-agent workspaces keep running.

- **Switch Your Agent App Anytime**: The local background service connects to your Agent app over the standard MCP protocol and hosts your Station (team rules + role roster). Start in Claude Code today, switch to Codex or OpenCode tomorrow, and keep directing the exact same team.
- **Close the Terminal Without Losing the Team**: Role sessions and shared boards stay persisted on local disk—wake idle sessions anytime, or rotate to a clean session via board handoff.

### 3. Real Teamwork Takes Different Minds — Different Models, Tools & Memory per Role

> **Real teamwork takes different minds, not three hats on the same brain**: collective intelligence comes from giving every role room to grow with different knowledge, fitting tools, and independent judgment. JaXon opens the full "Model — Prompt — Tools — Skills — Memory" chain for recursive self-improvement on every role.

- **Mix Models & Permissions per Role**: Combine subscription OAuth (Anthropic, OpenAI, Codex), built-in APIs (Claude, GPT, Gemini, OpenRouter, DeepSeek, xAI, Groq, etc.), compatible custom gateways, and zero-auth local `127.0.0.1` models (Ollama / vLLM) in one Station—with per-role instructions, tool permissions, external MCP servers, and skills.
- **Accumulate Memory Within Hard Boundaries**: Switch a session's model in place without losing history; versioned snapshots and board memory carry across iterations while hard tool boundaries (like a read-only reviewer) stay strictly enforced.
- **When to Use JaXon, When Not To**: Multi-day work, switching Agent apps, or multi-role loops—put them on JaXon's persistent background team; quick one-window subtasks—just use your Agent app's built-in helper.

---

<h2 id="quick-start">⚡ Quick Start</h2>

### Let AI Set It Up

No need to run init commands or edit config files by hand. Send this to **your Agent app** (Claude Code, Codex, or OpenCode):

```text
Clone https://github.com/RickoNoNo3/jaxon-agents, run ./init.sh (or node scripts/init.mjs on Windows) to start the background service, add dist/index.js to your MCP configuration (see examples/mcp-clients/), and print the local Web Console URL.
```

<details>
<summary><strong>🔧 Manual Commands, OS Requirements &amp; MCP Config Templates (for AI or manual setup)</strong></summary>

- **Requirements**: Linux, macOS (`arm64` / `x64`, `xcode-select --install`), or Windows `x64` (2022+, PowerShell without WSL, NTFS, .NET Framework 4, Git, built-in `tar.exe`, Developer Mode / symlink privilege), plus **Node.js `>= 22.19.0`** (with `npm`).
- **Build & Start**:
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

### Ask Your AI, and Ask JaXon

In daily use, just chat:

- **Ask your Agent app (your Master AI)**: State what you want to build. Your Agent app asks the built-in **`JaXon`** assistant to assemble roles and Stations, then coordinates the team via shared boards. Any explicit wording, paths, or commands you specify are passed verbatim to the executing role.
- **Ask JaXon (`Ask JaXon` in the bottom-right of the Web Console)**: Create or clone roles, switch model connections, or tweak Station rules in plain language—or type directly into any active role session's console chat box to steer it live.

### Your Credentials Stay Under Your Control

AI sets up the team, while your accounts and keys stay strictly in your hands:

- **Entered only by you in the local console**: Open the local Web Console (`http://127.0.0.1:7391`), sign in via account OAuth or paste an API key under **Connections** (local `127.0.0.1` Ollama / vLLM needs no credentials), and bind a model to the built-in **`JaXon`** assistant under **Agents**.
- **Isolated from every Agent**: Credentials are kept in a protected local directory readable only by your OS user account. Neither your Agent app, `JaXon`, nor any team role can read raw keys or create/modify credentials—they only reference connection names. If a role lacks auth or a token expires, it pauses and prompts you to sign in at the console, then resumes in place.

> Author's Reminder: In practice, GPT-6 and newer models are best kept on code implementation and mathematical analysis roles—use caution elsewhere (especially avoid using them as the Master agent).

---

<h2 id="examples">📦 Examples</h2>

### Typical Example: Plan ⇄ Code ⇄ Independent Review (`dev-loop`)

> Directory: [`examples/stations/dev-loop/`](./examples/stations/dev-loop/) · Role presets: [`planner`](./examples/agents/planner/) · [`coder`](./examples/agents/coder/) · [`reviewer`](./examples/agents/reviewer/) · Trace: [`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)

#### Why Split into Three Roles

1. **No silent design compromises mid-coding**: When one session both plans and codes, hitting an interface snag tempts it to quietly water down the design or break compatibility. Splitting roles gives **`planner`** ownership of the plan while **`coder`** treats it as read-only—if the plan conflicts with the code, `coder` posts the blocker on its board and stops so `planner` can revise the design.
2. **No self-review blind spots or stray edits**: A session that just wrote 300 lines rarely catches its own edge cases, and a reviewer with write access tends to patch files directly without running typechecks. **`reviewer`** runs on a different model family and is **locked to read-only tools**, posting `Agree / Disagree + file:line` on its board and routing issues as **design flaws** (to `planner`) or **implementation bugs** (to `coder`).

| `dev-loop` Role | Preset & Access | Responsibility & Flow |
|---|---|---|
| **`planner`** | [`examples/agents/planner/`](./examples/agents/planner/)<br>Code read/write + official docs lookup | Surveys the codebase, drafts or revises the design plan and testable criteria, and logs key decisions on the `planner` board. |
| **`coder`** *(+ optional `coder-alt`)* | [`examples/agents/coder/`](./examples/agents/coder/)<br>Workspace read/write + shell build checks | Writes its approach on the board first, keeps the approved plan **strictly read-only**, runs typechecks, and sends a peer reminder to wake `reviewer` (or logs design blockers and stops). |
| **`reviewer`** | [`examples/agents/reviewer/`](./examples/agents/reviewer/)<br>**Read-only file inspection** | Audits code against the plan and `coder` board with zero file edits; posts `Agree / Disagree + file:line + design vs. implementation` on the `reviewer` board. |

#### How to Run It: One Sentence to Your Agent App

Tell **your Agent app** (with MCP connected):

```text
Ask JaXon to create the planner, coder, and reviewer presets and the dev-loop Station from /path/to/jaxon-agents/examples, then coordinate dev-loop on /path/to/your-project to design, implement, and review: <your feature requirement>
```

How the team flows:
1. **Master kicks off**: Writes the goal and constraints to the shared Master board (visible to all members every turn) and dispatches `planner`.
2. **`planner` finalizes the plan**: Surveys the code and writes the design; Master locks the plan path on the Master board and dispatches `coder`.
3. **`coder` implements or flags blockers**: Updates its board before editing code, passes `tsc --noEmit`, and sends a direct peer reminder to wake `reviewer` (or posts a design gap for `planner`).
4. **`reviewer` audits read-only**: Posts `file:line` findings on the `reviewer` board; implementation fixes return to the same `coder` session until everything passes.

---

### More Runnable Examples in [`examples/`](./examples/)

All examples are sanitized and ready to import by asking **your Agent app** or **Ask JaXon**:

- **Collaboration Stations ([`examples/stations/`](./examples/stations/))**
  - [`examples/stations/dev-loop/`](./examples/stations/dev-loop/): Plan ⇄ Code ⇄ Read-Only Review loop, routing findings by design vs. implementation.
  - [`examples/stations/parallel-coders/`](./examples/stations/parallel-coders/): Contract-first + dual-track parallel coding on disjoint file sets + merged review.
  - [`examples/stations/research-writer/`](./examples/stations/research-writer/): Source contract research → technical writing → fact & sanitization audit.
- **Role & Endpoint Presets ([`examples/agents/`](./examples/agents/))**
  - [`examples/agents/planner/`](./examples/agents/planner/) · [`examples/agents/coder/`](./examples/agents/coder/) · [`examples/agents/reviewer/`](./examples/agents/reviewer/): Planning, coding, and read-only review presets.
  - [`examples/agents/local-qwen/`](./examples/agents/local-qwen/): Zero-auth local `127.0.0.1` Ollama / vLLM preset (`http://127.0.0.1:11434/v1`, no Connection or API key needed).
  - [`examples/agents/custom-gateway/`](./examples/agents/custom-gateway/): OpenAI-, Anthropic-, or Google-compatible custom gateway preset.
- **End-to-End Dispatch Traces ([`examples/workflows/`](./examples/workflows/))**
  - [`examples/workflows/01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md): Cold start, design blocker bounce-back, checkpoint waiting, and review rework.
  - [`examples/workflows/02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md): Missing credential recovery, role cloning, and live roster cutover without interrupting active turns.
- **MCP Client Configs ([`examples/mcp-clients/`](./examples/mcp-clients/))**
  - [`claude-code.json`](./examples/mcp-clients/claude-code.json) · [`codex.toml`](./examples/mcp-clients/codex.toml) · [`opencode.json`](./examples/mcp-clients/opencode.json)

---

## Manual for Master Agents & Commands

- **[Manual for Master Agents (`README.agent.md`)](./README.agent.md)**: Complete MCP tool contracts, state machines, event-driven checkpoint waiting policy, two-tier dispatch gate, and session switching rules for master agents and engineering implementers.

```bash
node dist/index.js --help          # List available commands
node dist/index.js console --help  # Explain console options (--json, --open, --no-open)
node dist/index.js console         # Ensure the background service is running and print the Web Console URL
node dist/index.js status          # Print service health, build fingerprint, and session counts as JSON
npm run typecheck                  # Typecheck src/ without touching dist/ or restarting the service
npm run build                      # Atomically build src/ -> dist/ (service hot-upgrades when quiet)
```
