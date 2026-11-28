<div align="center">
  <img src="assets/jaxon-logo.svg" width="80" height="80" alt="JaXon Agents Logo" />
  <h1>JaXon Agents</h1>
  <p>
    <strong>让你的 AI 编码 CLI 坐镇主控（Master），统领常驻多模型小团队——拒绝预画死流程图（无 DAG / 无 DSL），看板留痕、现场研判。</strong><br/>
    <sub><strong>Your AI coding CLI as Master of a persistent multi-model team on shared boards—with no pre-drawn workflow graph (no DAG / no DSL).</strong></sub>
  </p>
  <p>
    🌐 <a href="./README.md"><strong>English (<code>README.md</code>)</strong></a> · <strong>简体中文（当前）</strong>
  </p>
  <p>
    🧭 <a href="#core-principles"><strong>核心理念</strong></a> · 🎯 <a href="#three-scenarios"><strong>三大场景</strong></a> · ⚡ <a href="#quick-start"><strong>立即试用</strong></a> · 📦 <a href="./examples/"><strong>实战示例</strong></a> · 🤖 <a href="./README.agent.md"><strong>主控 Agent 技术手册 (<code>README.agent.md</code>)</strong></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="示意动画：以角色为主导的 JaXon 协作站流转——规划、编码（含中途灵活加入协助、完成后退场的临时编码成员）与评审在各自看板交接，由主控（Master）实时裁决每一步。" />
</p>
<p align="center">
  <sub>
    <em><strong>角色协同示意动画</strong>：规划、编码（含中途按需加入、完成后退场的临时帮手）与评审通过共享看板交接。你的编码 CLI 坐镇主控（Master），根据每一步的新发现实时决定下一步，无需预先画死流程图。</em><br/>
    <em><strong>Role-Driven Collaboration Demo</strong>: Planning, coding (plus a temporary helper joining mid-run), and review roles hand off work on shared boards. Your coding CLI acts as Master and decides each next step live—no pre-drawn workflow graph required.</em>
  </sub>
</p>

---

<h2 id="core-principles">🧭 核心设计理念：为什么拒绝 DAG / DSL 死流水线</h2>

单智能体包揽规划、编码与自审时上下文极易被噪音淹没，而主流多智能体框架却强迫你在看第一行代码前先画死静态 DAG 或工作流 DSL。**JaXon Agents** 既不要求你在开工前预先画死流程图，也不会把自然语言编译成隐藏的死板流水线，而是建立在以下三条核心理念之上：

### 1. 计划永远赶不上变化：真实工程里没有照剧本演完的彩排

> **计划永远赶不上变化**：真实工程里没有照着剧本一镜到底的完美彩排。工作本身会产生新知识，而新知识有资格改写这项工作原本的边界定义。
>
> JaXon 不给工作流程设置预定的（甚至严格卡死的）流水线拓扑结构，拒绝箭头指向，拥抱灵活变化——避开充斥着异常的、看似流畅实则磕磕绊绊总脱轨的 SOP 和 KPI，专注于目标的理解、研判、调整，是谓智能。

- **派单只写目标，做法归角色**：在 **Station**（团队共享的协作空间）中，主控（**Master**，即你的编码 CLI）只下达目标与验收标准，本机后台 **Daemon**（常驻后台服务）会自动拦截替下级硬定具体步骤的微操指令，把做法留给各角色自己写上共享看板（**Board**）。
- **看板留痕，同级提醒（`cue`）直连**：写看板只记录结论而不自动触发流程步骤；角色更新看板后可向同事发送同级提醒（**`cue`**，直接唤醒空闲同事看最新看板的短请求），省去主控（Master）在中间来回传话。
- **按现场新情况随时转向**：遇到代码小疏漏直接退回编码角色；发现方案本身有硬伤则退回规划角色改设计（避免编码角色原地死循环）；遇到重活随时唤出内置管家 **JaXon** 临时加派帮手。

![Web 控制台中的真实协作站活动图：展示各角色节点的明暗活跃状态、会话单行主题（进行中与已完成）以及派单、汇报与同级提醒连线](docs/assets/station-activity.png)

<sub><em><strong>Web 控制台（<code>127.0.0.1</code>）实况活动图</strong>：每个圆点代表一个角色，亮起表示正在干活，框内显示它当前在做什么（进行中 / 已完成）。角色之间的派单、汇报与同级提醒（<code>cue</code>）连线随时间自然淡出，可按 <code>1m / 10m / 1h / 1d</code> 切换时间窗。</em></sub>

### 2. 老板是老板，员工是员工

> **老板是老板，员工是员工**：老板可以换，员工要一如既往稳步前行。当他接下明确的职责，带着一段延续的过往，在案头留存记录、回应同伴的期待，他才真正有自己的席位。
>
> JaXon 采用主控无关、保持活跃的 MCP 架构，任选你喜欢的人机交互软件，任何子智能体工作区都可以随时继续工作。

- **主控软件随时可换**：本机后台常驻守护进程（**Daemon**）持续托管所有协作站，通过 **MCP** 协议，你可以任选 **Claude Code**、**Codex** 或 **OpenCode** 作为主控（**Master**）接入指挥，甚至中途换软件接着带同一队人。
- **成员记忆与案头看板常驻不掉线**：关掉终端后，成员会话自动在本地磁盘休眠保存，角色看板与工作区原样保留；守护进程还会跟踪每个会话的上下文负荷，适时提醒主控（Master）继续复用或一键换开新会话。

### 3. 三个臭皮匠，顶个诸葛亮

> **三个臭皮匠，顶个诸葛亮**：真正的集思广益、各显其能，从来不是靠一纸头衔分出来的，而是要给每个人留出独立生长的空间，接触不同的知识、握住趁手的工具、养成自己的判断。
>
> JaXon 为每个子智能体开放“模型-提示-工具-技能-记忆”全自由的 RSI 完备链路，让智能生长。

- **模型自由**：同一座协作站内可按角色混编 **订阅制 OAuth**（Anthropic、OpenAI、Codex）、**内置提供商 API**（Claude、GPT、Gemini、OpenRouter、DeepSeek、xAI、Groq 等）、**任意兼容自定义网关**与 **`127.0.0.1` 免凭据本地模型**（Ollama / vLLM），并支持运行中会话原地切换模型；所有密钥由本机守护进程隔离保管，永不暴露给模型上下文。
- **提示、工具、技能与记忆自由**：每个角色拥有独立版本化的角色指令、专属工具权限（如将评审角色从底层锁死为纯只读）、独立外部工具服务、专属技能包以及跨轮次延续的会话与看板记忆。

---

<h2 id="three-scenarios">🎯 三大核心场景（每个场景三句话看懂）</h2>

### 场景 A：不画死流程图，现场改方案与派单把关
1. 任务推进中一旦发现接口不够用或需拆分新模块，无需重画任何流程图。成员直接在共享看板写明新情况或发同级提醒（`cue`）找同事对齐，主控（Master）当场退回规划或让内置管家增减人手。
2. 如果主控（Master）在派单里替下级硬定具体步骤（如“把第 3 节改成……，分三段，每段两句”），守护进程会当场拦截，并引导改为“目标 + 参考资料 + 验收条件”。
3. **自己试**：让主控（Master）向协作站成员发一句替下级规定做法的指令，观察守护进程如何拦截并引导成员在看板上自定方案。

### 场景 B：关掉终端或换个编码 CLI，原班人马接着干
1. 周一在 Claude Code 里派出编码与评审角色后直接关掉电脑。周三换用 Codex 或 OpenCode 连上同一个后台守护进程，原来的团队、看板与进度都在原地等你。
2. 成员空闲时会自动在本地磁盘休眠保存，随时可带着完整历史记忆唤醒接着干；若多轮改版后历史太杂，也可一键换开干净新会话并靠看板交接。
3. **自己试**：在客户端 A 派完活后退出终端，打开客户端 B 就能直接查看原团队状态并接着派活。

### 场景 C：与单次会话内的临时子任务“可换可加”
1. **换（Switch）**：如果你日常需要跨天保留团队记忆、换客户端不断线、让不同模型在各自看板上交叉把关，直接把团队放进 JaXon 常驻运行。
2. **加（Add）**：你也可以继续用单次终端会话内的轻量临时子智能体处理短平快并行，同时把跨会话、跨客户端的长期工程团队交给 JaXon，各管一层、互不干扰。

---

<h2 id="quick-start">⚡ 立即试用（Quick Start）</h2>

> 💡 **偷懒秘籍：直接拿你手里的编码 Agent 来帮你安装和配置我**
>
> 你既然已经在用 **Claude Code**、**Codex** 或 **OpenCode**，**根本不需要自己一行行核对下面的环境依赖、手敲初始化命令或手改 JSON/TOML 配置文件**——直接把本仓库地址（或这份 README）丢给你手里的编码 Agent，对它说一句：
> ```text
> 请按 https://github.com/RickoNoNo3/jaxon-agents 的 Quick Start 帮我检查环境、安装启动 JaXon 并挂载到你的 MCP 配置里。
> ```
> 下面的环境依赖清单与步骤主要是写给你的编码 Agent 照着自动执行的（同时也供你随时查阅对照）。一旦挂载完成、你在本地 Web 控制台填好模型凭据后，后续建角色、搭协作站同样只需对你的主控（Master）开口——它会直接找内置管家 **JaXon** 替你全部配好！

> **环境要求**：
> - **核心环境**：Linux、macOS（Apple Silicon `arm64` / Intel `x64`）或 Windows `x64`（2022 年及之后发布的系统版本），需安装含 `npm` 的 **Node.js `>= 22.19.0`**。
> - **macOS 附加要求**：需安装 **Xcode Command Line Tools**（终端运行 `xcode-select --install`）。
> - **Windows `x64` 附加要求**：PowerShell 直接运行（无需 WSL），需 NTFS 分区、.NET Framework 4、Git 与系统内置 `tar.exe`，并开启“开发者模式”（或授予文件符号链接权限）以便会话共享凭据。

### 1. 构建并启动后台常驻守护进程

```bash
git clone https://github.com/RickoNoNo3/jaxon-agents.git
cd jaxon-agents
./init.sh
```

`./init.sh` 会校验 Node.js 版本、安装依赖、完成构建、拉起本机后台守护进程，并在终端**打印本地 Web 控制台 URL**（默认从 `http://127.0.0.1:7391` 起自动选取可用环回端口；仅打印 URL，不自动弹出浏览器）。

- **macOS**：运行 `./init.sh` 或 `node scripts/init.mjs` 即可完成构建并启动后台守护进程。
- **Windows**：在 PowerShell 中执行 `node scripts/init.mjs` 或 `.\init.cmd` 即可构建并启动后台守护进程。
- **打开控制台**：复制终端打印的 URL 到浏览器即可打开 Web 控制台。*（远程 Linux 主机可通过 `ssh -L 7391:127.0.0.1:7391 user@example-host` 转发端口。）*

### 2. 将 `jaxon-agents` 挂载到你的编码 CLI

将你的 MCP 客户端指向 `node /path/to/jaxon-agents/dist/index.js`（完整模板见 [`examples/mcp-clients/`](./examples/mcp-clients/)）：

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

### 3. 在控制台绑定模型，对你的 CLI 说一句人话即可开工

干净启动后无需手动预建角色或协作站：

1. 打开本地 Web 控制台 → **Connections（连接）**，添加你的模型连接（支持 **OAuth**、**API**、任意 OpenAI / Anthropic / Google 兼容的 **Custom** 自定义端点，或参考 [`examples/agents/local-qwen/`](./examples/agents/local-qwen/) 使用本机 `127.0.0.1` 免凭据 Ollama / vLLM 模型）。
2. 在 **Agents（预设）** 中为内置管家 **`JaXon`** 绑定一个模型（保存时会自动完成连通性自检）。
   > 💡 **作者个人选模提醒**：根据作者自己的实测经验，对 **GPT 6 及以上模型**，建议专用于**代码实现与数学分析**类角色，请谨慎用于其他工作（尤其不要让它担任主控 Agent），否则容易把工作区搞乱。
3. 打开你挂载好 MCP 的编码 CLI，直接用日常自然语言下达任务（你的 CLI 会自动发现并调用 JaXon 工具）：

```text
请连接 JaXon，让内置管家为 /path/to/your-project 组建一个包含规划、编码与独立评审的协作站，并带领团队完成：<你的需求>
```

---

### 核心概念速览（Key Concepts）

<details>
<summary><strong>📖 展开查看核心概念（30 秒了解各部分如何配合）</strong></summary>

| 核心概念 | 一句话说明 |
|---|---|
| **主控（Master，即你的编码 CLI）** | 你日常使用的编码 CLI（**Claude Code**、**Codex** 或 **OpenCode**），负责立项、派单并根据看板进展决定每一步走向。 |
| **后台守护进程（Daemon）** | 本机常驻后台服务（含 `127.0.0.1` Web 控制台），托管所有成员的隔离会话与工作区，关掉 CLI 终端也不会丢失现场。 |
| **角色协作站（Station）** | 用自然语言团队规则加角色名单组成的协作空间，不预画静态流程图（无 DAG / 无 DSL）。 |
| **共享看板（Board）与同级提醒（`cue`）** | 每个角色拥有一块自动同步的 Markdown 看板用来记录方案与结论（写看板不自动触发步骤）；角色之间发一条同级提醒（`cue`）即可唤醒同伴看看板对齐。 |
| **内置管家（JaXon）** | 系统内置的团队装配管家，可根据主控的自然语言描述自动创建角色预设与协作站。 |

</details>

---

## 实战示例、主控 Agent 技术手册与日常 CLI

- **实战示例库（[`examples/`](./examples/)）**（每个示例均按「需求对应的团队结构 → JaXon 实现机制 → 成员身份与配置理由 → 具体设计与注意事项」展开）：
  - **协作站模板（[`examples/stations/`](./examples/stations/)）**：[`dev-loop`](./examples/stations/dev-loop/)（规划 ⇄ 编码 ⇄ 评审闭环）、[`parallel-coders`](./examples/stations/parallel-coders/)（双编码并行 + 汇合评审）、[`research-writer`](./examples/stations/research-writer/)（调研 → 主笔 → 事实审校）。
  - **角色预设（[`examples/agents/`](./examples/agents/)）**：[`planner`](./examples/agents/planner/)、[`coder`](./examples/agents/coder/)、[`reviewer`](./examples/agents/reviewer/)、[`local-qwen`](./examples/agents/local-qwen/)（本地免凭据 Ollama/vLLM）、[`custom-gateway`](./examples/agents/custom-gateway/)（企业自定义协议网关）。
  - **端到端轨迹（[`examples/workflows/`](./examples/workflows/)）**：[`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)（看板交接与评审返工实录）与 [`02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md)（凭据恢复与运行中动态换阵）。
- **[主控 Agent 技术手册](./README.agent.md)（`README.agent.md`）**：面向主控 Agent 与工程实现者的完整 MCP 工具契约、状态机与协议手册。

```bash
node dist/index.js --help          # 查看可用命令
node dist/index.js console --help  # 查看控制台启动参数（--json / --open / --no-open）
node dist/index.js console         # 确保后台守护进程运行，并在终端打印 Web 控制台 URL
node dist/index.js status          # 以 JSON 打印守护进程健康状态、代码指纹与活跃会话统计
npm run typecheck                  # 仅运行 TypeScript 类型检查（不改动 dist/，不触发重启）
npm run build                      # 原子编译 src/ -> dist/（守护进程在静默窗口自动原地热升级）
```

不知道下一步该执行什么时，先运行 `node dist/index.js --help`（全局 npm 安装则运行 `jaxon-agents --help`）。
