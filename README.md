<div align="center">
  <img src="assets/jaxon-logo.svg" width="80" height="80" alt="JaXon Agents Logo" />
  <h1>JaXon Agents</h1>
  <h2>Your Persistent Multi-Model Team</h2>
  <h3>
    <strong>English</strong> &nbsp;｜&nbsp; <a href="./README.zh.md"><strong>点击切换至简体中文完整版</strong></a>
  </h3>
  <p>
    <a href="#core-principles"><strong>Core Philosophy</strong></a> · <a href="#quick-start"><strong>Quick Start</strong></a> · <a href="#examples"><strong>Examples</strong></a> · <a href="./README.agent.md"><strong>Manual for Master Agents</strong></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="Illustrative demo: planner, coder, and reviewer roles coordinate on shared boards while your Agent app steers each step live." />
</p>
<p align="center">
  <em><strong>Role-Driven Collaboration Demo</strong>: Roles stay in their lanes and hand off on demand while your Agent app steers the team and adjusts the roster live.</em><br/>
  <em><strong>角色协同示意动画</strong>：各角色通过共享看板交接，你的Agent应用按现场进展实时调度。</em>
</p>

---

<h2 id="core-principles">Core Design Philosophy: Live Teamwork Without Static Workflows</h2>

**JaXon Agents** is a local background service that connects **Claude Code**, **Codex**, **OpenCode**, or **your Agent app** as Master to a persistent team of specialized AI roles coordinating on shared Markdown boards—without pre-drawn flowcharts.

### 1. Plans Never Survive First Contact with the Codebase — No Pre-Drawn Flowcharts

![Live Station activity graph in the Web Console showing member nodes shaded by activity, one-line session topics, and time-decaying dispatch, report, and peer reminder links](docs/assets/station-activity.png)

<em><strong>Captured from the live dogfooding Station building JaXon itself</strong>: lines trace Master dispatches, role reports, and direct peer reminders.</em>

> **No plan survives first contact with the codebase**: doing the work uncovers new knowledge, and that new knowledge has every right to redraw the boundaries of the job. JaXon refuses predetermined pipeline topologies and hardwired arrows—skipping brittle SOPs and vanity KPIs to stay focused on understanding the goal, judging new developments, and adjusting course live.

- **Blueprints expire on contact with real code**: Drawing fixed flowcharts upfront assumes every constraint is visible before anyone writes a line. Deep in the codebase, missing interfaces and unexpected edge cases always surface—hardwired arrows either force downstream roles to build on a broken premise or pressure a single agent into quietly lowering the bar.
- **Completing steps is not solving the problem**: Rigid SOPs make agents burn context on handoff rituals instead of returning to the role that owns the actual blocker.
- **Keep every role aligned with live reality**: Your Agent app states the goal and acceptance criteria; each role records its approach and findings on shared Markdown boards and wakes peers directly with reminders—design gaps return to the planner, and implementation or test failures return to the coder.

### 2. The Boss Is the Boss; The Staff Are the Staff — Switch Your Agent App Anytime, Keep the Same Background Team

> **The boss is the boss, and the staff are the staff**: the boss can change while the crew keeps moving steadily forward. Carrying clear responsibilities, unbroken history, and shared records gives each role its place—JaXon's master-agnostic, always-on MCP architecture lets you switch human-facing apps anytime while sub-agent workspaces keep running.

- **Switch Your Agent App Anytime**: The local background service connects to your Agent app over MCP and hosts your entire Station. Start in Claude Code today, switch to Codex or OpenCode tomorrow, and keep directing the exact same team.
- **Close the Terminal Without Losing the Team**: Role sessions and shared boards stay persisted on local disk—wake idle sessions anytime, or rotate to a clean session via board handoff.

### 3. Real Teamwork Takes Different Minds — Different Models, Tools & Memory per Role

> **Real teamwork takes different minds, not three hats on the same brain**: collective intelligence comes from giving every role room to grow with different knowledge, fitting tools, and independent judgment.

**JaXon** opens the full "Model — Prompt — Tools — Skills — Memory" chain for recursive self-improvement on every role.

Combine **subscription OAuth**, mainstream **model APIs**, and **any compatible custom gateway** in one Station, with **per-role instructions, tool permissions, external MCP servers, and skills**.

---

<h2 id="quick-start">Quick Start</h2>

### Let AI Set It Up

**Send to your Agent app**:

```text
Install the MCP from github.com/rickonono3/jaxon-agents and help me finish configuration
```

<details>
<summary><strong>Manual Commands, OS Requirements &amp; MCP Config Templates</strong></summary>

- **Requirements**: Linux, macOS, or Windows x64, plus **Node.js `>= 22.19.0`**.
- **Build & Start**:
  ```bash
  git clone https://github.com/RickoNoNo3/jaxon-agents.git
  cd jaxon-agents
  ./init.sh   # Windows PowerShell: node scripts/init.mjs
  ```
  Prints the local Web Console URL, default `http://127.0.0.1:7391`.
- **MCP Config Templates**: [`claude-code.json`](./examples/mcp-clients/claude-code.json) · [`codex.toml`](./examples/mcp-clients/codex.toml) · [`opencode.json`](./examples/mcp-clients/opencode.json)

</details>

### Ask Your AI, and Ask JaXon

- **Ask your Agent app**: Give your project goal directly; it calls `JaXon` tools to coordinate roles and drive progress toward the goal.
- **Ask JaXon**: Use the Web Console to add or edit roles, switch models, change settings, or even build a complete Station by goal in plain language.
- **Direct individual Agent roles**: Send messages directly in any role's session box in the Web Console to steer it live and avoid spinning.
- **Ready-to-use examples**: Explore the bundled [`examples/`](./examples/) library for curated templates to quickly assemble role presets and Stations and align your Master with each role.

### Your Credentials Stay Under Your Control

Sign in via OAuth or enter an API key on the **Connections** page in the local Web Console (local `127.0.0.1` Ollama/vLLM connects without credentials). All credentials stay in a protected local directory where your Agent app, `JaXon`, and role sessions can only reference connection names—never read raw keys or create/modify credentials.

> Author's Reminder: In practice, GPT-6 and newer models are best kept on code implementation and mathematical analysis roles—use caution elsewhere, and especially avoid using them as the Master agent. Otherwise, they will turn your workspace into a mess.

---

<h2 id="examples">Examples</h2>

### Typical Example: Plan ⇄ Code ⇄ Test ⇄ Independent Review

> Directory: [`examples/stations/dev-loop/`](./examples/stations/dev-loop/) · Role presets: [`planner`](./examples/agents/planner/) · [`coder`](./examples/agents/coder/) · [`tester`](./examples/agents/tester/) · [`reviewer`](./examples/agents/reviewer/) · Trace: [`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)

#### Why Split into Four Roles

1. **No silent design compromises mid-coding**: When one session both plans and codes, hitting an interface snag tempts it to quietly water down the design or break compatibility. Splitting roles gives **`planner`** ownership of the plan while **`coder`** treats it as read-only—if the plan conflicts with the code, `coder` posts the blocker on its board and stops so `planner` can revise the design.
2. **Separate coding from testing to prevent self-locking**: Having `coder` write and run all acceptance tests blurs implementation assumptions with verification and risks loosening assertions in a local loop. Separating **`tester`** for isolated functional and regression verification—while keeping production code read-only—routes failures cleanly back to their owner.
3. **No self-review blind spots or stray edits**: A session that just wrote hundreds of lines rarely catches its own edge cases, and a reviewer with write access tends to patch files directly without running typechecks. **`reviewer`** runs on a different model family and is locked to read-only tools, posting `Agree / Disagree + file:line` on its board and routing design flaws to `planner` or implementation bugs to `coder`.

| `dev-loop` Role | Preset & Access | Responsibility & Flow |
|---|---|---|
| **`planner`** | [`examples/agents/planner/`](./examples/agents/planner/)<br>Code read/write + official docs lookup | Surveys the codebase, drafts or revises the design plan and testable criteria, and logs key decisions. |
| **`coder`** | [`examples/agents/coder/`](./examples/agents/coder/)<br>Workspace read/write + shell build checks | Writes production code without writing verification tests to avoid self-locking; keeps the approved plan strictly read-only; runs typechecks and wakes `tester`, or logs design blockers and stops. |
| **`tester`** | [`examples/agents/tester/`](./examples/agents/tester/)<br>Read-only source + isolated test execution | Writes and runs functional and regression tests in a dedicated isolated environment, records observed results on the `tester` board, and wakes `reviewer` (or returns failures to `coder` / `planner`). |
| **`reviewer`** | [`examples/agents/reviewer/`](./examples/agents/reviewer/)<br>Read-only file inspection | Audits code against the plan and `coder` / `tester` boards with zero file edits; posts `Agree / Disagree + file:line + explanation` on the `reviewer` board. |

#### How to Run It

**Send to your Agent app**:

```text
Ask JaXon to create the planner, coder, reviewer, and tester presets and the dev-loop Station from /path/to/jaxon-agents/examples, then coordinate dev-loop on /path/to/your-project to design, implement, test, and review: <your feature requirement>
```

1. **Master kicks off**: Writes the goal and constraints to the shared Master board and dispatches `planner`.
2. **`planner` finalizes the plan**: Surveys the code and writes the design; Master locks the plan path on the Master board and dispatches `coder`.
3. **`coder` implements or flags blockers**: Updates its board before editing code, passes `tsc --noEmit`, and sends a direct peer reminder to wake `tester`—or posts a design gap for `planner`.
4. **`tester` verifies in isolation**: Keeps production code read-only, runs build and functional/regression checks in an isolated environment, logs observed outcomes on its board, and wakes `reviewer` (or returns failures to `coder` / `planner`).
5. **`reviewer` audits read-only**: Inspects the code alongside the `coder` and `tester` boards, posting `file:line` findings on the `reviewer` board; implementation fixes return to the same `coder` session until everything passes.

---

### More Runnable Examples

- **Collaboration Stations**
  - [`examples/stations/dev-loop/`](./examples/stations/dev-loop/): Plan ⇄ Code ⇄ Test ⇄ Read-Only Review loop, routing findings by design vs. implementation.
  - [`examples/stations/parallel-coders/`](./examples/stations/parallel-coders/): Contract-first dual-track parallel coding on disjoint file sets with merged review.
  - [`examples/stations/research-writer/`](./examples/stations/research-writer/): Source contract research, technical writing, and fact/sanitization audit.
- **Role & Endpoint Presets**
  - [`planner`](./examples/agents/planner/) · [`coder`](./examples/agents/coder/) · [`reviewer`](./examples/agents/reviewer/) · [`tester`](./examples/agents/tester/): Planning, coding, read-only review, and isolated testing presets.
  - [`local-qwen`](./examples/agents/local-qwen/): Zero-auth local `127.0.0.1` Ollama/vLLM preset at `http://127.0.0.1:11434/v1`.
  - [`custom-gateway`](./examples/agents/custom-gateway/): OpenAI-, Anthropic-, or Google-compatible custom gateway preset.
- **End-to-End Dispatch Traces**
  - [`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md): Cold start, design blocker bounce-back, checkpoint waiting, and review rework.
  - [`02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md): Missing credential recovery, role cloning, and live roster cutover.
- **MCP Client Configs**
  - [`claude-code.json`](./examples/mcp-clients/claude-code.json) · [`codex.toml`](./examples/mcp-clients/codex.toml) · [`opencode.json`](./examples/mcp-clients/opencode.json)

---

## Manual for Master Agents & Commands

- **[Manual for Master Agents](./README.agent.md)**: Complete MCP tool contracts, state machines, event-driven checkpoint waiting policy, two-tier dispatch gate, and session switching rules for master agents and engineering implementers.

```bash
node dist/index.js --help          # List available commands
node dist/index.js console --help  # Show console startup options
node dist/index.js console         # Ensure the background service is running and print the Web Console URL
node dist/index.js status          # Print service health, build fingerprint, and session counts as JSON
npm run typecheck                  # Run TypeScript typechecks without modifying dist/
npm run build                      # Atomically build src/ -> dist/ and hot-upgrade the background service
```
