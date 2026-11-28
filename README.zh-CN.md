<div align="center">
  <img src="assets/jaxon-logo.svg" width="72" height="72" alt="JaXon Agents Logo" />
  <h1>JaXon Agents</h1>
  <p><strong>让你的编码 Agent 当主控，JaXon 为它坐镇整座协作站。</strong></p>
  <p>
    🌐 <a href="./README.md">English Version (<code>README.md</code>)</a> · <strong>简体中文（当前）</strong> · ⚡ <a href="#quick-start"><strong>立即试用</strong></a> · 📦 <a href="./examples/"><strong>实战示例</strong></a> · 🤖 <a href="./README.agent.md"><strong>Manual for Master Agents (<code>README.agent.md</code>)</strong></a>
  </p>
</div>

## 摘要：你能用 JaXon 做什么（Abstract）

一个 AI 同时包揽写方案、改几十个文件、再自己审自己，很快就会失焦跑偏——**JaXon Agents** 把它变成一支你能实时看着、随时改方向的团队，省去在一个超载对话里反复盯场救火的麻烦。
你只需在日常已经在用的 **Claude Code**、**Codex** 或 **OpenCode** 里说出一个目标，它就会作为主控把工作派给「规划」「一个或多个并行编码（甚至中途临时拉一名编码帮手入场、完成后退场）」与「独立评审」等角色——各自使用最契合的模型，并把结论写在共享看板上交接。
你在本地浏览器控制台里实时看着它们推进，主控则根据每一步浮现的新发现当场决定下一步走向——而不需要你在看第一行代码前先预先画死任何流程图。

- **不用换掉你顺手的编码工具**：继续在 **Claude Code**、**Codex** 或 **OpenCode** 里对话指挥；本机后台服务会一直保留每位成员的工作区与对话历史，关掉或切换终端也不会断线。
- **一句话组建和调整团队**：直接用日常语言把需求告诉内置管家，它就会自动为你配齐所需的角色、模型与团队分工规则。
- **在共享看板交接，没有写死的流程图**：各角色在开工前明确职责边界，运行中把结论写在共享看板上（写看板只记录结论、不会自动触发死板跳转，成员写完后可主动提醒空闲同事查阅）——下一步怎么走始终由主控现场判断。
- **每个角色各用最擅长、最划算的模型与工具**：同一个团队里可自由混用月付订阅账号、主流云端接口、兼容第三方网关或本机免费开源模型，并为每个角色配置独立的提示词、工具权限、技能与长期记忆。

<p align="center">
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="示意动画：以角色为主导的 JaXon 协作站流转——规划、编码（含中途灵活加入协助、完成后退场的临时编码成员）与评审在各自看板交接，由主控实时裁决每一步。" />
</p>
<p align="center">
  <sub><em><strong>概念演示动画（Concept Animation）</strong>：围绕 <strong>JaXon</strong> 枢纽的角色协同——<code>planner</code>、<code>coder</code>、中途灵活加入协助并在收尾后退场的临时编码帮手，以及 <code>reviewer</code> 通过看板交接，由主控实时裁决每一步，自然浮现出整轮执行的协同轨迹。</em></sub>
</p>

### 为什么需要这一层——无论你是第一次尝试多 Agent，还是已经在用 `pi-subagents`

把大活塞进单个对话，上下文很快就会在“写方案、改代码、自己审自己”之间失焦；可一旦想把活拆出去，临时派出的子任务用完即散，关掉终端或换个 CLI 现场就断了，所有消耗还混在同一本账单里，既没法按职责分流订阅与 API，也看不见后台交接、没法半路插手。

当你手头的活需要一支合上电脑隔天回来还能接着跑的团队，或者周一在 **Claude Code** 里拉起班子、周三切到 **Codex** 或 **OpenCode** 还要继续带同一班人马时，一次性子任务就够不着了——这正是 **JaXon Agents** 接手的地方：所有成员与进度常驻后台，跨天、关终端、换主控 CLI 都不会断；每个角色各走独立的模型、凭据与账单路径（还能在会话中途原地换源）；成员之间靠共享看板与 `cue` 交接，你在本地控制台全程看得见、随时能插手。已经在用 `pi-subagents`？随手即焚的小活可以留着它，跨天、跨 CLI 的团队仗加上 JaXon——或者直接换过来。

---

<h2 id="quick-start">⚡ 立即试用（Quick Start）</h2>

> **环境要求**：Linux、macOS（Apple Silicon/arm64、Intel/x64）或原生 Windows x64，系统须为 **2022 年及之后发布的版本**，另需含 npm 的 **Node.js `>= 22.19.0`**。macOS 依赖 **Xcode Command Line Tools**（`xcode-select --install`）。Windows 需要 NTFS、Windows PowerShell、.NET Framework 4、Git 和系统自带的 `tar.exe`；启用开发者模式或授予文件符号链接权限，以便会话共享凭据。

### 1. 构建并启动后台常驻守护进程

```bash
git clone https://github.com/RickoNoNo3/jaxon-agents.git
cd jaxon-agents
./init.sh
```

`./init.sh` 会校验 Node.js 版本、安装依赖（`npm ci --include=dev`）、原子编译 `dist/`、拉起全机唯一的后台守护进程（首次启动生成未绑定模型的内置系统预设 `JaXon`），并在终端**打印本地 Web 控制台 URL**（默认从 `http://127.0.0.1:7391` 起自动选取可用环回端口；脚本仅打印 URL，不会自动弹出浏览器）。

macOS 下运行 `./init.sh` 或 `node scripts/init.mjs` 都会走普通的 `npm ci`、构建和守护进程启动流程，无需额外平台绕过参数。应用数据位于 `~/Library/Application Support/jaxon-agents`，较短的 IPC Socket 位于 `~/Library/Caches/jaxon-agents/r`。

Windows 下在 PowerShell 中执行 `node scripts/init.mjs` 或 `.\init.cmd`，即可安装依赖、构建并启动源码守护进程，然后获取本地控制台 URL。源码模式的数据位于仓库目录；通过 npm 安装的启动器默认将数据保存在 `%LOCALAPPDATA%\jaxon-agents`（可用 `JAXON_HOME` 指定），进程间通信使用经过认证的命名管道。在 Windows 上独立克隆仓库，可确保 Git 元数据中的路径属于当前操作系统。

Windows 数据文件继承所在目录的访问权限，发布版本通过原子目录重命名完成；Windows 适配器使用系统默认权限，不设置自定义访问控制列表（ACL），也不递归锁定发布目录。轻量进程助手提供创建时间识别和同一句柄终止，用于可靠重启与孤儿进程清理。

复制终端打印的 URL 到浏览器即可查看控制台。*（若在远程 Linux 主机运行，可通过 `ssh -L 7391:127.0.0.1:7391 user@example-host` 转发对应端口。）*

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
2. 主控立项与派单：在 Station 的 `master` 看板（`board_write`）写清本次任务的最终目标、工作区路径、硬边界与当前计划；彻底放权给各专业角色（派单只传目标、边界与看板引用，不替下级手写实现细节），能并行的工作优先并行派出（`session_start` / `session_send`），查看全体状态快照用 `session_list`，等待某个成员轮次收尾用 `session_read(after=cursor, wait_ms)`。
3. 看板协同与动态演进：每轮通过角色看板（`board_read`）和会话输出（`session_read`）跟进实际进展，根据工作推进中浮现的新情况实时决定下一步（如派回修复、调整方案，或在需要增援时再次调用 `ask_jaxon` 动态调整 Station 成员名单），直至完成独立验收后向我汇报最终交付结果。
```

---

### 核心概念速览（Key Concepts）

<details>
<summary><strong>📖 展开查看核心概念与术语表（了解后台服务、协作站、看板与角色预设的底层机制）</strong></summary>

| 核心概念 | 首次解释与运行机制 |
|---|---|
| **主控 Agent（Lead Agent / Master Agent / `master`）** | 你日常使用的编码 CLI（**Claude Code**、**Codex** 或 **OpenCode**）。文档中的 *Lead Agent* 与 *Master Agent* 指同一角色——负责在 `master` 看板立项、向成员派单并裁决每一步走向。 |
| **常驻守护进程（Daemon）与 `Pi` 会话** | **Daemon（常驻守护进程）** 是本机唯一在后台持续运行的服务（提供 `127.0.0.1` 实时 Web 控制台）；**`Pi`** 是底层的编码智能体运行时。守护进程用隔离的 `Pi` 持久会话（`session.jsonl`，主控调用 `session_read` 读取时自动剥离庞大的 `thinking` 推理噪音）托管每个子智能体，主控终端关闭或重连不会中断成员工作。 |
| **MCP（Model Context Protocol，模型上下文协议）** | 将你的主控编码 CLI 接入 JaXon 守护进程（以及为子智能体挂载外部工具服务）的开放标准协议。 |
| **协作站（Station）与平等成员会话（无 `DAG` / `DSL`）** | 主流多智能体框架常强迫人们在开工前先画死静态流程图（**DAG**，有向无环图）或编写工作流专用语言（**DSL**）。JaXon 的 **Station（协作站）** 由自然语言协作规则（`STATION.md`）与成员名单（`station.json`）组成，**从设计原则上不提供可执行流程图，也不把自然语言偷偷编译成隐藏的后台调度器**。每个角色可运行一个或多个平等的持久会话（`session_start` 新开、`session_send` 续用、`session_duplicate` 分叉上下文，共享该角色看板），且修改角色预设的模型或连接时可直接将新来源切换到已有存活会话（`agent_update`）。 |
| **看板（Board）与同伴提醒（`cue`）** | `master` 与每个角色各有一块每轮自动注入 `system` 的 **Markdown 看板（Board）**——写看板本身只被动保存结论与状态，绝不自动触发流程步骤；**`cue`** 则是成员更新看板后显式发出的平级提醒，用于唤醒空闲同伴查阅看板对齐进展。 |
| **内置管家 `JaXon`（`ask_jaxon`）与全链路角色预设** | **`JaXon`**（`ask_jaxon`）是系统内置的管理角色预设，可根据自然语言请求创建或更新角色预设与 Station；每个角色在**「模型 — 提示 — 工具 — 技能 — 记忆」（Model — Prompt — Tools — Skills — Memory）**全链路独立运行（可自由混编订阅制 OAuth、内置 API、OpenAI/Anthropic/Google 兼容自定义端点与本地免凭据模型）。 |

</details>

---

## 核心理念与架构展开

### 1. 现实工作中没有伊甸园：新知识有资格改写工作边界

现实工作中没有按图纸自动运转的伊甸园：计划赶不上变化，工作本身会产生新知识，而**新知识有资格改变这项工作原本的边界定义**。预画的多智能体流程图（哪怕带回环的图）之所以在真实工程里频频失灵，是因为它试图在工作发生前就设置预定的、卡死的流水线拓扑——这种充斥着异常分支、看似流畅实则总在现场脱轨的 SOP 与 KPI，恰恰消解了智能本身。

**JaXon** 拒绝预设箭头指向，拥抱灵活变化：
- **写看板不自动触发步骤**：**写入看板（Board）本身只沉淀结论与状态、绝不自动触发流程步骤**；
- **同伴平级 `cue` 唤醒**：成员之间需要对齐看板时可显式发送平级 **`cue`** 提醒，唤醒空闲同伴查阅最新看板；
- **主控专注实时研判**：全局任务推进始终专注于**目标的理解、研判与调整，是谓智能**。

当 **`reviewer`** 提出异议或任务中途遇到新情况时，只有依据实际工作带来的新认识，主控才能判断哪一步真正成立：

| 实际工作揭示的新情况 | 主控实时裁决的下一步动作 |
|---|---|
| **1. 单纯的实现疏漏** | 直接派回 **`coder`** 在原会话补上代码。 |
| **2. `PLAN.md` 方案本身有缺陷** | 机械打回给 `coder` 只会原地死循环，必须先退回 **`planner`** 修订设计。 |
| **3. 中途浮现并行模块或重度攻坚** | 主控实时更新协作站名单，引入一名**临时 `coder` 帮手**协同实现，待在途轮次收尾后再将其干净移出编制。 |
| **4. 可当场澄清的约定或首次暴露的需求歧义** | 主控要么在看板直接拍板放行，要么立即停手交回**人类**裁决。 |

![Web 控制台中的真实 Station 活动图：展示各角色节点的明暗活跃状态、会话单行主题（进行中与已完成）以及派单、汇报与互 cue 连线](docs/assets/station-activity.png)

上图是 Web 控制台里真实运行的 **Station 活动图**：每个成员对应一个节点，按当前活跃度自然明暗区分；节点内列出各会话的一行主题（运行中以 `-ing` 呈现、结束后转为过去式）；成员之间的派单（dispatch）、汇报（report）与互提醒（`cue`）连线随时间自然衰减，观测窗口可在 `1m / 10m / 1h / 1d` 四档间自由切换。

### 2. 老板是老板，员工是员工：老板可以换，席位来自持续的担当

在真实的团队里，老板可以换，员工要一如既往稳步前行。当一名成员接下明确的职责、带着一段延续的过往、在案头留存记录、持续回应同伴的期待时，他才真正拥有自己的**席位（Seat）**。

**JaXon** 采用**主控无关（Lead-Agnostic）、保持活跃的 MCP 架构**：
- **主控终端随时可换**：后台常驻守护进程持续托管所有协作站，你可以任选顺手的人机交互软件（**Claude Code**、**Codex** 或 **OpenCode**）接入担任主控，甚至中途更换主控终端；
- **成员现场持续不断线**：任何子智能体工作区都可以随时继续工作——每位成员始终守在自己延续的 `Pi` 会话历史（`session.jsonl`）、案头留存的专属看板（`<your_board>`）以及独立的子工作区（如专属目录或 `git worktree`）中稳步推进，现场不丢失、脉络不断线。

### 3. 三个臭皮匠，顶个诸葛亮：全链路自由，让独立智能生长

真正的集思广益、各显其能，从来不是给同一个大脑贴上三张头衔标签就能分出来的；它需要给每个角色留出独立生长的空间——接触不同的知识、握住趁手的工具、养成自己的判断。

为此，**JaXon** 为每个子智能体开放**「模型 — 提示 — 工具 — 技能 — 记忆」**全自由链路，让智能独立生长：

- **模型自由（Model，异构混编与凭据隔离）**：同一座 Station 内的每个角色都能独立绑定最契合的模型与计费通道，无缝混编：
  - **订阅制 OAuth**（Anthropic、OpenAI、OpenAI Codex）
  - **内置提供商 API**（Claude、GPT、Gemini、OpenRouter、DeepSeek、xAI、Groq 等）
  - **任意 OpenAI / Anthropic / Google 兼容的自定义 API 端点**（填入 `baseUrl` + `modelId` 即可接入第三方中转、自建路由或企业网关）
  - **`127.0.0.1` 免凭据本地模型**（Ollama / vLLM）
  - **守护进程凭据隔离**：所有凭据以 `0600` 权限锁在本机守护进程内（缺失时返回 `NEEDS_HUMAN_AUTH`），永不暴露给模型上下文。
- **提示与工具自由（Prompt & Tools）**：每个预设拥有独立的版本化系统提示（`APPEND_SYSTEM.md`）、默认工具集（`settings.json`）与专属外部 MCP 服务（`mcp.json`）。
- **技能与记忆自由（Skills & Memory）**：按角色挂载专属技能目录（`skills/`），并在跨轮次延续的持久会话与每轮自动注入 `system` 的个人看板（`<your_board>`）中沉淀各自的工作判断。

> 💡 **作者实测提醒**：根据作者的亲身实测，对 **GPT 6 及以上模型**，除**代码实现与数学分析**外请谨慎用于其他工作（尤其不要让它担任主控 Agent），否则它会把工作区越搞越乱。

---

## 实战示例、Manual for Master Agents 与日常 CLI

- **实战示例库（[`examples/`](./examples/)）**（每个示例均按「需求对应的团队结构 → JaXon 实现机制 → 成员身份与配置理由 → 具体设计与注意事项」展开）：
  - **协作站模板（[`examples/stations/`](./examples/stations/)）**：[`dev-loop`](./examples/stations/dev-loop/)（规划 ⇄ 编码 ⇄ 评审闭环）、[`parallel-coders`](./examples/stations/parallel-coders/)（双编码并行 + 汇合评审）、[`research-writer`](./examples/stations/research-writer/)（调研 → 主笔 → 事实审校）。
  - **角色预设（[`examples/agents/`](./examples/agents/)）**：[`planner`](./examples/agents/planner/), [`coder`](./examples/agents/coder/), [`reviewer`](./examples/agents/reviewer/), [`local-qwen`](./examples/agents/local-qwen/)（本地免凭据 Ollama/vLLM）、[`custom-gateway`](./examples/agents/custom-gateway/)（企业自定义协议网关）。
  - **端到端轨迹（[`examples/workflows/`](./examples/workflows/)）**：[`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)（看板交接与评审返工实录）与 [`02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md)（`NEEDS_HUMAN_AUTH` 原参续做与激活期 `station_pending` 排队一波切入）。
- **[Manual for Master Agents](./README.agent.md)（`README.agent.md`）**：作为唯一权威源承载主控侧 **27 个对外 MCP 工具**契约与 `jaxon://console` 资源（`§2`）、全局不变量 `I1–I9`（`§1.4`）、存活会话的模型与连接切换（`§3.4`）、角色会话换用策略与「续用 / 分叉 / 新开 / 换源」权衡（`session_switch`，`§7`）、守护进程/薄中继拓扑、三大状态机、激活期排队切换与 `src/ -> dist/` 原子热升级规范。

| 类别 | 数量 | 主控侧 MCP 工具速查（完整参数与返回契约见 [`README.agent.md` `§2`](./README.agent.md)） |
|---|---|---|
| **会话生命周期** | 8 | `session_start` · `session_duplicate`（已定稿历史分叉）· `session_read`（单会话长轮询等待，含 `source`）· `session_send` · `session_reply` · `session_interrupt` · `session_close` · `session_list`（立即返回的集体快照，含 `source`） |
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
