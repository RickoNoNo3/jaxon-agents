<div align="center">
  <img src="assets/jaxon-logo.svg" width="80" height="80" alt="JaXon Agents Logo" />
  <h1>JaXon Agents</h1>
  <p><strong>拒绝 DAG / DSL 死流水线——让你的编码 CLI 坐镇主控，统领常驻多模型团队现场研判、灵活协同。</strong></p>
  <p>
    🌐 <a href="./README.md">English Version (<code>README.md</code>)</a> · <strong>简体中文（当前）</strong> · 🧭 <a href="#core-principles"><strong>核心理念</strong></a> · 🎯 <a href="#three-scenarios"><strong>三大场景</strong></a> · ⚡ <a href="#quick-start"><strong>立即试用</strong></a> · 📦 <a href="./examples/"><strong>实战示例</strong></a> · 🤖 <a href="./README.agent.md"><strong>Manual for Master Agents (<code>README.agent.md</code>)</strong></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="示意动画：以角色为主导的 JaXon 协作站流转——规划、编码（含中途灵活加入协助、完成后退场的临时编码成员）与评审在各自看板交接，由主控实时裁决每一步。" />
</p>
<p align="center">
  <sub><em><strong>角色协同示意动画</strong>：围绕 <strong>JaXon</strong> 协作枢的动态流转——<code>planner</code>、<code>coder</code>、中途按需加入并在收尾后退场的临时帮手，以及 <code>reviewer</code> 通过共享看板（Board）与同伴请求（<code>cue</code>）交接，由你的编码 CLI 主控根据现场产出的新知识实时裁决每一步，绝无预画死的工作流图。</em></sub>
</p>

---

<h2 id="core-principles">🧭 核心设计理念：为什么拒绝 DAG / DSL 死流水线</h2>

单智能体独自包揽规划、连改几十个文件与自我审查时，上下文很快会被噪音淹没；而主流多智能体框架往往走向另一个极端——强迫你在看第一行代码之前，先用有向无环图（DAG）或工作流 DSL 把分支与箭头写死。**JaXon Agents** 从设计原则上不提供可执行流程图，也不把自然语言偷偷编译成隐藏调度器，而是建立在以下三条核心理念之上：

### 1. 现实工作中，没有伊甸园

> **现实工作中，没有伊甸园**：计划赶不上变化。工作会产生新知识，而新知识有资格改变这项工作原本的边界定义。JaXon 不给工作流程设置预定的（甚至严格卡死的）流水线拓扑结构，拒绝箭头指向，拥抱灵活变化——避开充斥着异常的、看似流畅实则磕磕绊绊总脱轨的 SOP 和 KPI，专注于目标的理解、研判、调整，是谓智能。

在 JaXon 的协作站（**Station**）中，团队在运行前用自然语言立好职责边界与验收准则（`STATION.md`），运行中通过每轮自动注入 `system` 的 **Markdown 看板（Boards）** 沉淀进展：
- **派单只写目标，做法归角色**：主控（`master`）派单只传目标、参考指针（`refs`）与完成条件（`done_when`），守护进程入口门禁会自动拒收替下级硬定实现步骤的越界派单（`DISPATCH_PRESCRIPTIVE`）；具体做法由角色自己写在看板上。
- **看板沉淀状态，`cue` 直连协同**：写看板本身只保存结论而不自动触发流程步骤；成员更新看板后可向同伴发送平级请求 **`cue`**（空闲时唤醒、运行中可在工具步边界即时切入对齐），无需主控居中转抄。
- **主控依据现场新知识实时转向**：当 `reviewer` 发现单纯实现疏漏时直接退回 `coder`；发现 `PLAN.md` 方案有误时退回 `planner` 改设计（避免打回 `coder` 原地死循环）；遇到重度攻坚时调用内置管家 `ask_jaxon` 临时增派帮手；遇到需求歧义时直接停手交人类拍板。

![Web 控制台中的真实 Station 活动图：展示各角色节点的明暗活跃状态、会话单行主题（进行中与已完成）以及派单、汇报与互 cue 连线](docs/assets/station-activity.png)

<sub><em>上图是 Web 控制台（<code>127.0.0.1</code>）中真实运行的 <strong>Station 活动图</strong>：每个角色对应一个节点，按活跃度明暗区分；节点内实时展示各会话的一行主题（运行中为进行态、结束后转为完成态）；角色间的派单（dispatch）、汇报（report）与同伴请求（<code>cue</code>）连线随时间衰减，支持 <code>1m / 10m / 1h / 1d</code> 窗口切换。</em></sub>

### 2. 老板是老板，员工是员工

> **老板是老板，员工是员工**：老板可以换，员工要一如既往稳步前行。当他接下明确的职责，带着一段延续的过往，在案头留存记录、回应同伴的期待，他才真正有自己的席位。JaXon 采用主控无关、保持活跃的 MCP 架构，任选你喜欢的人机交互软件，任何子智能体工作区都可以随时继续工作。

- **主控客户端自由切换**：本机单实例后台守护进程（Daemon）持续托管所有协作站，你可以用 **Claude Code**、**Codex** 或 **OpenCode** 任意接入担任主控，甚至中途换客户端继续指挥同一批角色。
- **成员会话与看板持久在线**：主控终端关闭后，成员的 `Pi` 会话自动休眠落盘（`dormant`），完整的会话历史（`session.jsonl`）、角色看板（`<your_board>`）与独立工作区原样保留；守护进程还在续用入口提供按角色容忍度（`session_switch`）的上下文负荷评估与一键换新会话交接（`on_replace`）。

### 3. 三个臭皮匠，顶个诸葛亮

> **三个臭皮匠，顶个诸葛亮**：真正的集思广益、各显其能，从来不是靠一纸头衔分出来的，而是要给每个人留出独立生长的空间，接触不同的知识、握住趁手的工具、养成自己的判断。JaXon 为每个子智能体开放“模型-提示-工具-技能-记忆”全自由的 RSI 完备链路，让智能生长。

- **模型自由（Model）**：同一座 Station 内的每个角色可独立绑定最契合的模型与计费通道——**订阅制 OAuth**（Anthropic、OpenAI、OpenAI Codex）、**内置提供商 API**（Claude、GPT、Gemini、OpenRouter、DeepSeek、xAI、Groq 等）、**任意 OpenAI / Anthropic / Google 兼容自定义端点**（`baseUrl` + `modelId`）与 **`127.0.0.1` 免凭据本地模型**（Ollama / vLLM）自由混编，且支持存活会话原地切换模型与连接来源（`agent_update`）。所有凭据以 `0600` 权限锁在守护进程内（缺失时返回 `NEEDS_HUMAN_AUTH`），永不进入模型上下文。
- **提示、工具、技能与记忆自由（Prompt — Tools — Skills — Memory）**：每个角色预设拥有独立版本化的系统提示（`APPEND_SYSTEM.md`）、专属工具集权限（`settings.json`，如将 `reviewer` 从工具层锁死为纯只读）、独立外部 MCP 服务（`mcp.json`）、专属技能目录（`skills/`）以及跨轮次沉淀的会话与看板记忆。

> 💡 **作者实测提醒**：根据作者的亲身实测，对 **GPT 6 及以上模型**，除**代码实现与数学分析**外请谨慎用于其他工作（尤其不要让它担任主控 Agent），否则它会把工作区越搞越乱。

---

<h2 id="three-scenarios">🎯 三大核心场景（每个场景三句话看懂）</h2>

### 场景 A：无 DAG / 无 DSL，现场改边界与守护进程派单把关
1. 任务推进中一旦浮现新知识（如接口契约缺失或需临时拆分子模块），无需修改任何流程图，成员直接在看板写明阻塞或发送平级 `cue` 对齐，由主控实时裁决退回规划或调用 `ask_jaxon` 动态增减角色。
2. 当主控试图在派单里替成员写具体做法（如“把第 3 节改成……，分三段，每段两句”）时，守护进程会当场拒收（`DISPATCH_PRESCRIPTIVE`）并给出“目标 + 参考指针 `refs` + 验收条件 `done_when`”的改写形状。
3. **自己试**：用任意客户端向 Station 成员发送上面那句越界派单，查看拒收信息并按返回形状改写一次，观察成员如何把自定做法写上看板。

### 场景 B：关掉终端或切换编码 CLI，常驻团队随时接着干
1. 周一在 Claude Code 里派出 `coder` 和 `reviewer` 后关掉终端，周三换用 Codex 或 OpenCode 接入同一个后台守护进程，同一座 Station 里的角色、看板与工作区都在原地等你。
2. 成员会话在空闲时自动转入休眠落盘（`dormant`），调用 `session_send` 即可带着完整历史上下文唤醒原会话继续推进，或在上下文冗余超标时通过 `on_replace` 一键换开新会话并由看板交接。
3. **自己试**：在客户端甲派发任务后退出终端，再用客户端乙调用 `session_list` 查看 `dormant` 会话并对其调用 `session_send` 继续对话。

### 场景 C：与会话内子智能体工具“可换可加”
1. **换（Switch）**：如果你日常需要跨客户端接力、跨天保留团队现场、让异构模型在各自专属工具与看板上交叉把关，把这支团队放到 JaXon 守护进程中常驻运行。
2. **加（Add）**：你完全可以继续在单次会话内用 `pi-subagents` 跑轻量临时并行，同时把跨会话、跨客户端的常驻多角色工程团队交给 JaXon，两套工具各管一层、互不干扰。

---

<h2 id="quick-start">⚡ 立即试用（Quick Start）</h2>

> **环境要求**：Linux、macOS（Apple Silicon/arm64、Intel/x64）或 Windows x64（PowerShell 直接运行，无需 WSL），系统须为 **2022 年及之后发布的版本**，另需含 npm 的 **Node.js `>= 22.19.0`**。macOS 依赖 **Xcode Command Line Tools**（`xcode-select --install`）。Windows 需要 NTFS、Windows PowerShell、.NET Framework 4、Git 和系统自带的 `tar.exe`；启用开发者模式或授予文件符号链接权限，以便会话共享凭据。

### 1. 构建并启动后台常驻守护进程

```bash
git clone https://github.com/RickoNoNo3/jaxon-agents.git
cd jaxon-agents
./init.sh
```

`./init.sh` 会校验 Node.js 版本、安装依赖（`npm ci --include=dev`）、原子编译 `dist/`、拉起本机单实例后台守护进程（首次启动生成未绑定模型的内置系统预设 `JaXon`），并在终端**打印本地 Web 控制台 URL**（默认从 `http://127.0.0.1:7391` 起自动选取可用环回端口；脚本仅打印 URL，不会自动弹出浏览器）。

- **macOS**：运行 `./init.sh` 或 `node scripts/init.mjs` 即可完成依赖安装、构建与守护进程启动；应用数据位于 `~/Library/Application Support/jaxon-agents`，IPC Socket 位于 `~/Library/Caches/jaxon-agents/r`。
- **Windows**：在 PowerShell 中执行 `node scripts/init.mjs` 或 `.\init.cmd` 即可构建并启动守护进程。源码模式数据保存在仓库目录，npm 安装模式默认保存在 `%LOCALAPPDATA%\jaxon-agents`（可用 `JAXON_HOME` 覆盖），进程间通信采用经认证的命名管道（Named Pipes）。
- **打开控制台**：复制终端打印的 URL 到浏览器即可查看控制台。*（远程 Linux 主机可通过 `ssh -L 7391:127.0.0.1:7391 user@example-host` 转发端口。）*

### 2. 将 `jaxon-agents` 挂载到你的编码 CLI

将你的 MCP 客户端指向 `node /path/to/jaxon-agents/dist/index.js`（完整示例与超时说明见 [`examples/mcp-clients/`](./examples/mcp-clients/)）：

<details open>
<summary><strong>Claude Code (<code>~/.claude.json</code> 或 <code>.mcp.json</code>)</strong></summary>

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

### 3. 绑定模型连接，直接 Ask JaXon 装配协作站

默认干净启动仅包含内置的 `JaXon` 预设，无需手动预建角色或协作站：

1. 在 Web 控制台 → **Connections（连接）** 中添加你的模型连接——支持 **OAuth**、**API** 或 **Custom**（填入 `baseUrl` + `modelId` 即可接入任意 OpenAI / Anthropic / Google 兼容端点），也可参考 [`examples/agents/local-qwen/`](./examples/agents/local-qwen/) 直接使用本机 `127.0.0.1` 免凭据 Ollama/vLLM 模型。
2. 在 **Agents（预设）** 中为内置管家 **`JaXon`** 绑定模型（绑定时会自动执行真实的一次性 `Pi` 就绪检测，通过后变为 `ready`）。
3. 将你的编码 CLI 通过 MCP 连上后，**直接复制下方提示词模板发送给你的主控 CLI**（把 `<你的需求...>` 替换为实际任务）。主控会直接调用 `ask_jaxon`，由 **`JaXon`** 根据你的需求与可用连接自动创建角色预设、装配专属 Station 并启动团队协作：

```text
请作为主控（master），使用 jaxon-agents MCP 协作完成以下任务：

【任务目标与工作区】
<你的需求，例如：工作区位于 /path/to/your-project，请完成……（写明核心目标、技术约束与期望交付物）>

【协作与执行要求】
1. 找 JaXon 装配团队与协作站：先调用 `ask_jaxon`，把上述需求告诉内置管家 `JaXon`，让它结合当前已配置的模型连接，按需创建或复用合适的角色预设（分别配置好系统提示、工具集与契合的模型并通过就绪检测），并装配一座专属 Station（在 `STATION.md` 中写明各角色职责边界、交接与验收准则，不预设死板流程图）。
2. 主控立项与目标式派单：在 Station 的 `master` 看板（`board_write`）写清本次任务的最终目标、工作区路径、硬边界与当前计划；彻底放权给各专业角色（派单只传目标、参考指针 `refs` 与完成条件 `done_when`，把具体做法留给角色自己写上看板），能并行的工作优先并行派出（`session_start` / `session_send`），查看全体状态快照用 `session_list`，巡检与等待某个成员进展用 `session_read(session_id, after=cursor, wait_ms=15000)`（默认 `wait_until="checkpoint"` 分段检查点唤醒）。
3. 看板协同与动态演进：每次检查点唤醒时结合 `wake_detail`、`turn_progress`、`station_digest` 与角色看板（`board_read`）跟进实际进展，根据工作推进中浮现的新知识实时决定下一步（如派回修复、用 `delivery="steer"` 纠偏、调整方案，或在需要增援时再次调用 `ask_jaxon` 动态调整 Station 成员名单），直至完成独立验收后向我汇报最终交付结果。
```

---

### 核心概念速览（Key Concepts）

<details>
<summary><strong>📖 展开查看核心概念与术语表（了解后台服务、协作站、看板与角色预设的底层机制）</strong></summary>

| 核心概念 | 首次解释与运行机制 |
|---|---|
| **主控 Agent（Lead Agent / Master Agent / `master`）** | 你日常使用的编码 CLI（**Claude Code**、**Codex** 或 **OpenCode**）。文档中的 *Lead Agent* 与 *Master Agent* 指同一角色——负责在 `master` 看板立项、向成员派单并裁决每一步走向。 |
| **常驻守护进程（Daemon）与 `Pi` 会话** | **Daemon（常驻守护进程）** 是本机单实例后台持续运行的服务（提供 `127.0.0.1` 实时 Web 控制台）；**`Pi`** 是底层的编码智能体运行时。守护进程用隔离的 `Pi` 持久会话（`session.jsonl`，主控调用 `session_read` 读取时自动剥离庞大的 `thinking` 推理噪音）托管每个子智能体，主控终端关闭或重连不会中断成员工作。 |
| **MCP（Model Context Protocol，模型上下文协议）** | 将你的主控编码 CLI 接入 JaXon 守护进程（以及为子智能体挂载外部工具服务）的开放标准协议。 |
| **协作站（Station）与平等成员会话（无 `DAG` / `DSL`）** | 主流多智能体框架常强迫人们在开工前先画死静态流程图（**DAG**，有向无环图）或编写工作流专用语言（**DSL**）。JaXon 的 **Station（协作站）** 由自然语言协作规则（`STATION.md`）与成员名单（`station.json`）组成，**从设计原则上不提供可执行流程图，也不把自然语言偷偷编译成隐藏的后台调度器**。每个角色可运行一个或多个平等的持久会话（`session_start` 新开、`session_send` 续用、`session_duplicate` 分叉上下文，共享该角色看板），且修改角色预设的模型或连接时可直接将新来源切换到已有存活会话（`agent_update`）。 |
| **看板（Board）与同伴请求（`cue`）** | `master` 与每个角色各有一块每轮自动注入 `system` 的 **Markdown 看板（Board）**——写看板本身只被动保存结论与状态，绝不自动触发流程步骤；**`cue`** 则是成员更新看板后显式发给同伴的平级请求，空闲同伴会立即被唤醒、运行中同伴会在当前工具步边界以 `steer` 切入对齐看板。 |
| **内置管家 `JaXon`（`ask_jaxon`）与全链路角色预设** | **`JaXon`**（`ask_jaxon`）是系统内置的管理角色预设，可根据自然语言请求创建或更新角色预设与 Station；每个角色在**「模型 — 提示 — 工具 — 技能 — 记忆」（Model — Prompt — Tools — Skills — Memory）**全链路独立运行。 |

</details>

---

## 实战示例、Manual for Master Agents 与日常 CLI

- **实战示例库（[`examples/`](./examples/)）**（每个示例均按「需求对应的团队结构 → JaXon 实现机制 → 成员身份与配置理由 → 具体设计与注意事项」展开）：
  - **协作站模板（[`examples/stations/`](./examples/stations/)）**：[`dev-loop`](./examples/stations/dev-loop/)（规划 ⇄ 编码 ⇄ 评审闭环）、[`parallel-coders`](./examples/stations/parallel-coders/)（双编码并行 + 汇合评审）、[`research-writer`](./examples/stations/research-writer/)（调研 → 主笔 → 事实审校）。
  - **角色预设（[`examples/agents/`](./examples/agents/)）**：[`planner`](./examples/agents/planner/)、[`coder`](./examples/agents/coder/)、[`reviewer`](./examples/agents/reviewer/)、[`local-qwen`](./examples/agents/local-qwen/)（本地免凭据 Ollama/vLLM）、[`custom-gateway`](./examples/agents/custom-gateway/)（企业自定义协议网关）。
  - **端到端轨迹（[`examples/workflows/`](./examples/workflows/)）**：[`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)（看板交接与评审返工实录）与 [`02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md)（`NEEDS_HUMAN_AUTH` 原参续做与激活期 `station_pending` 排队一波切入）。
- **[Manual for Master Agents](./README.agent.md)（`README.agent.md`）**：作为权威规范承载主控侧 **27 个对外 MCP 工具**契约与 `jaxon://console` 资源、全局不变量、存活会话的模型与连接切换、角色会话换用策略与「续用 / 分叉 / 新开 / 换源」权衡（`session_switch`）、守护进程/薄中继拓扑、三大状态机、激活期排队切换与 `src/ -> dist/` 原子热升级规范。

| 类别 | 数量 | 主控侧 MCP 工具速查（完整参数与返回契约见 [`README.agent.md`](./README.agent.md)） |
|---|---|---|
| **会话生命周期** | 8 | `session_start` · `session_duplicate`（已定稿历史分叉）· `session_read`（单会话分段检查点等待，含 `source` / `wake_detail` / `station_digest`）· `session_send`（含 `follows` / `proceed` / `on_replace`）· `session_reply` · `session_interrupt` · `session_close` · `session_list`（立即返回的集体快照，含 `snapshot_at` / `source` / `advice`） |
| **内置管家** | 1 | `ask_jaxon`（自然语言创建/调整角色预设与 Station） |
| **Agent 预设** | 7 | `agent_list` · `agent_get` · `agent_create` · `agent_duplicate` · `agent_update`（含 `apply_to_sessions` 与 `source_revision` 存活会话换源）· `agent_delete` · `agent_test` |
| **连接与服务状态** | 2 | `connection_list` · `service_status`（另提供 MCP Resource `jaxon://console`） |
| **Station 与看板** | 9 | `station_search` · `station_get` · `station_create` · `station_duplicate`（复制配置、角色映射与可选看板）· `station_update` · `station_delete` · `board_read` · `board_write` · `board_clear` |

```bash
node dist/index.js --help          # 查看可用命令，退出码为 0
node dist/index.js console --help  # 说明 --json、--open 与 --no-open
node dist/index.js console         # 确保后台守护进程运行，并在终端打印 Web 控制台 URL
node dist/index.js status          # 以 JSON 打印守护进程状态、代码指纹与活跃会话统计
npm run typecheck                  # 仅运行 TypeScript 类型检查（不改动 dist/，不触发重启）
npm run build                      # 原子编译 src/ -> dist/（守护进程在静默窗口自动原地热升级）
```

不知道下一步该执行什么时，先运行 `node dist/index.js --help`（全局 npm 安装则运行 `jaxon-agents --help`）。
