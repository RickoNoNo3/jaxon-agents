<div align="center">
  <img src="assets/jaxon-logo.svg" width="72" height="72" alt="JaXon Agents Logo" />
  <h1>JaXon Agents</h1>
  <p><strong>让你的编码 Agent 当主控，JaXon 为它坐镇整座协作站。</strong></p>
  <p>
    🌐 <a href="./README.md">English</a> · <strong>简体中文</strong> · ⚡ <a href="#quick-start"><strong>立即试用</strong></a> · 📦 <a href="./examples/"><strong>实战示例</strong></a> · 🤖 <a href="./README.agent.md"><strong>智能体手册 (<code>README.agent.md</code>)</strong></a>
  </p>
</div>

> **一句话定位（In One Sentence）：** **JaXon Agents** 将你现用的编码 CLI（**Claude Code**、**Codex** 或 **OpenCode**）升级为常驻多模型团队的主控，让每个角色都能自由混编任意可接入模型与兼容 API 端点——同时**从设计原则上，Station 不提供可预画、可执行的 DAG，也不接受工作流 DSL**，因为真正的“下一步”只有看到上一步的实际产出与新情况之后才存在。

<p align="center">
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="示意动画：以角色为主导的 JaXon 协作站流转——规划、编码（含中途灵活加入协助、完成后退场的临时编码成员）与评审在各自看板交接，由主控实时裁决每一步。" />
</p>
<p align="center">
  <sub><em><strong>示意动画（Illustrative Demo，抽象角色叙事而非界面录屏）</strong>：围绕 <strong>JaXon</strong> 枢纽的角色协同——<code>planner</code>、<code>coder</code>、中途灵活加入协助并在收尾后移出名单的临时编码帮手，以及 <code>reviewer</code> 通过看板交接，由主控实时裁决每一步。动画呈现的是一轮执行事后浮现的轨迹，而非用户预定义的工作流图。</em></sub>
</p>

---

## 一眼看懂（At a Glance）

- 🧭 **无 DAG / 无 DSL（是设计原则，而非省配置捷径）**：预画流程图（哪怕带回环的图）强迫你在工作发生前写死分支。在 JaXon 的 Station 中，运行前用自然语言立好角色职责与共同规则（`STATION.md`），运行时各角色将结论写在每轮自动注入 `system` 的**共享 Markdown 看板（Boards）**上，由主控根据看板上的实际进展与新认识决定下一跳或调整阵容。**看板绝不自动触发步骤，系统也绝不把自然语言偷偷编译成后台调度图。**
- 🧠 **按角色混编任意可接入模型与兼容 API 端点**：同一座 Station 内的每个角色（`planner`、`coder`、`reviewer`、`writer` 或临时帮手）都能独立绑定最合适的模型与计费方式——**订阅制 OAuth**（Anthropic、OpenAI、OpenAI Codex）、**内置提供商 API**（Claude、GPT、Gemini、OpenRouter、DeepSeek、xAI、Groq 等）、**任意 OpenAI / Anthropic / Google 兼容的自定义 API 端点**（填入 `baseUrl` + `modelId` 即可接入第三方中转、自建路由或企业网关）与 **`127.0.0.1` 免凭据本地模型**（Ollama / vLLM）无缝并存。所有凭据以 `0600` 权限锁在本机守护进程内（`NEEDS_HUMAN_AUTH`），永不进入模型上下文。
- ✦ **`X` 交汇枢与内置管家 `JaXon`**：无需更换你顺手的 CLI。后台常驻单例守护进程托管隔离的 `Pi` 会话（`session_read` 自动剥离庞大的 `thinking` 噪音），提供 `127.0.0.1` 实时 Web 控制台，并内置同名管理角色 **`JaXon`**（`ask_jaxon`），支持用自然语言创建预设、装配 Station 与更新名单。

---

## 全局图景（The Big Picture）：为什么必须由新知识决定下一步？

单 Agent 会话在包揽规划、连改几十个文件与自我审查时，上下文很快就会腐烂；而许多多 Agent 框架又走向另一个极端，逼你在看第一行代码之前先画好状态机。**JaXon Agents** 的设计源于对真实协作的三个朴素判断：

### 1. 现实工作没有伊甸园：计划赶不上变化，新知识会改写边界

现实工程里没有按图纸自动流转的伊甸园——计划永远赶不上变化，推进过程中浮现的新知识与新情况，随时会改变工作原有的边界。预画的多 Agent 流程图（哪怕带回环的图）之所以在真实项目里频频失灵，是因为它试图在工作发生前就卡死拓扑和箭头，制造一种**被 SOP 与 KPI 绑架的“伪流畅”**。

试想当 **`reviewer`** 提出异议或任务中途遇到变化时，只有依据实际工作带来的新认识，才知道哪一步真正成立：

1. **单纯的实现疏漏** → 主控直接派回 **`coder`** 在原会话补上代码；
2. **`PLAN.md` 方案本身有缺陷** → 机械打回给 `coder` 只会原地死循环，主控必须先退回 **`planner`** 修订设计；
3. **中途需要并行攻坚或加派人手** → 主控更新协作站名单，灵活引入一名**临时 `coder` 帮手**参与实现，待在途轮次收尾后再将其干净移出编制；
4. **可当场解释的约定或首次暴露的需求歧义** → 主控要么在看板直接澄清放行，要么立即停手交回**人类**拍板。

**JaXon** 不预设、不卡死流程拓扑或箭头，而是把注意力留给真正推动工程向前的事：**运行前用 `STATION.md` 立好职责边界与验收标准；运行时专注于目标理解、现场研判与随时调整。**

### 2. 老板是老板，员工是员工：主控可以更换，席位来自持续的担当

在真实的团队里，主控可以随时更换，而成员之所以在协作站里拥有自己的席位，是因为他延续着既定的职责、完整的工作历史、看板上的记录，以及对同伴期待的持续回应。

JaXon 在架构上保持**主控无关（Lead-Agnostic）**：后台常驻守护进程维持着活跃的 MCP 服务，你可以用任何顺手的客户端（**Claude Code**、**Codex** 或 **OpenCode**）接入统筹，甚至中途切换主控窗口；而协作站里的每位成员依然守在各自的持久会话（`session.jsonl`）、专属看板（`<your_board>`）与子工作区（如独立目录或 `git worktree`）里继续推进工作，记忆不断线、现场不丢失。

### 3. 三个臭皮匠，顶个诸葛亮：集体智慧靠独立生长，而非头衔切分

真正的集体智慧，从来不是给同一个大脑贴上三个头衔就能分出来的；它需要每个角色独立生长——拥有不同的知识背景、趁手的工具与独立的判断。

为此，JaXon 开放了每个子智能体**“模型 — 提示 — 工具 — 技能 — 记忆”**的全链路自由：

- **模型自由**：每个角色独立绑定最合适的模型与计费方式——订阅制 OAuth、内置提供商 API、OpenAI / Anthropic / Google 兼容自定义端点与本机免凭据模型可在同一座 Station 内无缝并存；
- **提示与工具自由**：每个预设拥有独立的版本化系统提示（`APPEND_SYSTEM.md`）、默认工具集（`settings.json`）与专属外部 MCP 服务（`mcp.json`）；
- **技能与记忆自由**：可按角色挂载独立的技能目录（`skills/`），并在跨轮次复用的持久会话历史与每轮自动注入 `system` 的个人看板（`<your_board>`）中沉淀各自的工作记忆。

> 💡 **作者实测提醒**：以作者自己的实测经验，**GPT 6 及以上模型**除**代码实现与数学分析**外，请谨慎用于其他工作，尤其不要让它担任主控 Agent，否则很容易把工作区弄乱。

---

<h2 id="quick-start">⚡ 立即试用（Quick Start）</h2>

> **环境要求**：Linux（或 Windows WSL2），**Node.js `>= 22.19.0`**。

### 1. 构建并启动后台常驻守护进程

```bash
git clone https://github.com/RickoNoNo3/jaxon-agents.git
cd jaxon-agents
./init.sh
```

`./init.sh` 会校验 Node.js 版本、安装依赖（`npm ci --include=dev`）、原子编译 `dist/`、拉起全机唯一的后台守护进程（首次启动生成未绑定模型的内置系统预设 `JaXon`），并在终端**打印本地 Web 控制台 URL**（默认从 `http://127.0.0.1:7391` 起自动选取可用环回端口；脚本仅打印 URL，不会自动弹出浏览器）。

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

### 3. 绑定模型并运行你的第一个 Station

默认干净启动仅包含内置的 `JaXon` 预设，尚未预创建示例角色或示例 Station：

1. 在 Web 控制台 → **Connections（连接）** 中添加 **OAuth**、**API** 或 **Custom** 连接（支持任意 OpenAI / Anthropic / Google 兼容的 `baseUrl` + `modelId`），或参考 [`examples/agents/local-qwen/`](./examples/agents/local-qwen/) 直接使用本机 `127.0.0.1` 免凭据 Ollama/vLLM 端点。
2. 在 **Agents（预设）** 中为 `JaXon` 绑定模型（或参考 [`examples/agents/`](./examples/agents/) 创建 `planner`、`coder`、`reviewer` 预设）。每次绑定都会执行真实的一次性 `Pi` 就绪检测，通过后变为 `ready`。
3. 参照 [`dev-loop` 示例](./examples/stations/dev-loop/) 创建协作站（可在控制台网页端创建，也可通过 `ask_jaxon` 让 `JaXon` 帮你装配），随后在主控 CLI 中下达任务：

> **“在 `dev-loop` Station 中，为 `/path/to/app` 设计并实现滑动窗口限流器：先在 `master` 看板写清目标与验收条件，派 `planner` 起草 `PLAN.md`，定稿后派 `coder` 实现代码，最后交 `reviewer` 独立评审——根据看板结论决定下一步或打回修订。”**

---

## 实战示例、智能体手册与日常 CLI

- **实战示例库（[`examples/`](./examples/)）**：
  - **协作站模板（[`examples/stations/`](./examples/stations/)）**：[`dev-loop`](./examples/stations/dev-loop/)（规划 ⇄ 编码 ⇄ 评审闭环）、[`parallel-coders`](./examples/stations/parallel-coders/)（双编码并行 + 汇合评审）、[`research-writer`](./examples/stations/research-writer/)（调研 → 主笔 → 事实审校）。
  - **角色预设（[`examples/agents/`](./examples/agents/)）**：[`planner`](./examples/agents/planner/)、[`coder`](./examples/agents/coder/)、[`reviewer`](./examples/agents/reviewer/)、[`local-qwen`](./examples/agents/local-qwen/)（本地免凭据 Ollama/vLLM）、[`custom-gateway`](./examples/agents/custom-gateway/)（企业自定义协议网关）。
  - **端到端轨迹（[`examples/workflows/`](./examples/workflows/)）**：[`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)（看板交接与评审返工实录）与 [`02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md)（`NEEDS_HUMAN_AUTH` 原参续做与激活期 `station_pending` 排队一波切入）。
- **智能体与协议手册（[`README.agent.md`](./README.agent.md)）**：完整承载 25 个 MCP 工具契约、守护进程/薄中继拓扑、三大状态机、激活期排队切换与 `src/ -> dist/` 原子热升级规范。

```bash
node dist/index.js console   # 确保后台守护进程运行，并在终端打印 Web 控制台 URL
node dist/index.js status    # 以 JSON 打印守护进程状态、代码指纹与活跃会话统计
npm run typecheck            # 仅运行 TypeScript 类型检查（不改动 dist/，不触发重启）
npm run build                # 原子编译 src/ -> dist/（守护进程在静默窗口自动原地热升级）
```
