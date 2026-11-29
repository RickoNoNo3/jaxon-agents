<div align="center">
  <img src="assets/jaxon-logo.svg" width="80" height="80" alt="JaXon Agents Logo" />
  <h1>JaXon Agents</h1>
  <h2>你的常驻多模型团队</h2>
  <h3>
    🌐 👉 <a href="./README.md"><strong>Click to Switch to Full English README (<code>README.md</code>)</strong></a> &nbsp;｜&nbsp; <strong>简体中文（当前）</strong>
  </h3>
  <p>
    🧭 <a href="#core-principles"><strong>核心理念</strong></a> · ⚡ <a href="#quick-start"><strong>快速配置</strong></a> · 📦 <a href="#examples"><strong>实战示例</strong></a> · 🤖 <a href="./README.agent.md"><strong>主控 Agent 技术手册 (<code>README.agent.md</code>)</strong></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="示意动画：以角色为主导的 JaXon 协作站流转——规划、编码（含中途加入协助、完成后退场的临时编码成员）与评审在各自看板交接，由主控（你的 Agent 应用）实时裁决每一步。" />
</p>
<p align="center">
  <em><strong>角色协同示意动画</strong>：各角色通过共享看板交接，你的 Agent 应用按现场进展实时调度。</em><br/>
  <em><strong>Role-Driven Collaboration Demo</strong>: Roles hand off on shared boards while your Agent app steers each step live.</em>
</p>

---

<h2 id="core-principles">🧭 核心设计理念：拒绝死流水线，按现场进展协同</h2>

**JaXon Agents** 是运行在本机后台的常驻多模型团队服务。把 **Claude Code**、**Codex**、**OpenCode** 等**你的 Agent 应用**接作主控（**Master**），即可指挥一支各司其职的 AI 角色团队在共享记事看板上交接写结论——不用事先画死流程图。

### 1. 计划永远赶不上变化 —— 不预设死板流程图

![Web 控制台中的协作站活动图：展示角色活跃状态、单行会话主题，以及派单、汇报与同级提醒连线](docs/assets/station-activity.png)

<em><strong>截自开发 JaXon 本项目的真实自举现场</strong>：连线实时呈现主控派单、角色汇报与同事间直接提醒。</em>

> **计划永远赶不上变化**：工作本身会产生新知识，而新知识有资格改写工作原有的边界。JaXon 拒绝预定的死板流水线与箭头指向，避开看似流畅实则总脱轨的 SOP 与 KPI，专注于目标的理解、研判与实时调整，是谓智能。

- **派单只给目标，做法归角色**：主控（你的 Agent 应用）只下达目标与验收条件，你的明确要求原样直达；具体怎么做由各角色自己定。
- **看板留痕，同事直连**：每个角色一块共享 Markdown 记事看板，改文件前先写明做法；需要配合时直接发同级提醒唤醒同事，不用主控居中传话。
- **按现场随时转向**：实现小漏退回编码，方案硬伤退回规划，遇上重活随时加开并行会话或克隆新角色。

### 2. 老板是老板，员工是员工 —— 换掉你的 Agent 应用，后台团队照常干活

> **老板是老板，员工是员工**：老板可以换，员工要一如既往稳步前行。当角色接下明确职责、带着延续的过往在案头留存记录并回应同伴期待，才真正拥有自己的位置；JaXon 采用主控无关、常驻活跃的 MCP 架构，任选你喜欢的人机交互软件，子智能体工作区随时继续推进。

- **你的 Agent 应用随时可换**：本机后台服务通过通用 MCP 协议连接你的 Agent 应用，持续托管整座协作站（团队规则 + 角色名单）。今天用 Claude Code，明天换 Codex 或 OpenCode，随时接手同一支团队。
- **关终端不掉线**：角色会话与共享看板常驻本地磁盘，休眠后随时唤醒续跑，或借看板交接换开干净新会话。

### 3. 三个臭皮匠，顶个诸葛亮 —— 不同角色用不同模型、工具和记忆

> **三个臭皮匠，顶个诸葛亮**：集思广益不是靠给同一个大脑贴三张头衔分出来的，而是要给每个角色留出独立生长的空间——接触不同知识、握住趁手工具、养成独立判断。JaXon 为每个角色开放“模型-提示-工具-技能-记忆”全自由的递归自我改进完备链路，让智能生长。

- **按角色混搭模型与权限**：同一协作站内可混用订阅制 OAuth（Anthropic、OpenAI、Codex）、内置 API（Claude、GPT、Gemini、OpenRouter、DeepSeek、xAI、Groq 等）、自定义兼容网关与本机 `127.0.0.1` 免凭据模型（Ollama / vLLM），独立配置每个角色的提示词、工具权限、外部 MCP 与技能。
- **带记忆迭代，守硬性边界**：会话可保留完整历史原地换模型；配置快照与看板记忆跨轮积累，而权限硬边界（如评审角色锁死纯只读）始终严格生效。
- **什么时候用 JaXon，什么时候不用**：跨天续跑、换 Agent 应用、多角色反复配合——交给 JaXon 常驻后台；单窗口短平快小活——直接用你的 Agent 应用自带功能。

---

<h2 id="quick-start">⚡ 快速配置（Quick Start）</h2>

### 让 AI 帮你配

不用手敲初始化命令或手改配置文件，把下面这句话发给**你的 Agent 应用**（Claude Code、Codex 或 OpenCode）：

```text
请克隆 https://github.com/RickoNoNo3/jaxon-agents 并运行 ./init.sh（Windows 运行 node scripts/init.mjs）拉起后台服务，将 dist/index.js 挂载到你的 MCP 配置里（参考 examples/mcp-clients/），并把打印的本地 Web 控制台地址发给我。
```

<details>
<summary><strong>🔧 手动命令、环境要求与 MCP 配置模板（供 AI 执行或手动查阅）</strong></summary>

- **环境要求**：Linux、macOS（`arm64` / `x64`，需 `xcode-select --install`）或 Windows `x64`（2022+，PowerShell 直跑无需 WSL，需 NTFS、.NET Framework 4、Git、内置 `tar.exe` 及开发者模式/符号链接权限），**Node.js `>= 22.19.0`**（含 `npm`）。
- **构建并启动后台服务**：
  ```bash
  git clone https://github.com/RickoNoNo3/jaxon-agents.git
  cd jaxon-agents
  ./init.sh   # Windows PowerShell: node scripts/init.mjs 或 .\init.cmd
  ```
  终端会打印本地 Web 控制台地址（默认 `http://127.0.0.1:7391`；远程 Linux 可用 `ssh -L 7391:127.0.0.1:7391 user@example-host` 转发）。
- **MCP 配置模板（[`examples/mcp-clients/`](./examples/mcp-clients/)）**：
  - **Claude Code (`~/.claude.json` 或 `.mcp.json`)**：[`examples/mcp-clients/claude-code.json`](./examples/mcp-clients/claude-code.json)
  - **Codex (`~/.codex/config.toml`)**：[`examples/mcp-clients/codex.toml`](./examples/mcp-clients/codex.toml)
  - **OpenCode V2 (`~/.config/opencode/opencode.json`)**：[`examples/mcp-clients/opencode.json`](./examples/mcp-clients/opencode.json)

</details>

### 问问 AI，也问问 JaXon

日常使用只管聊天：

- **问你的 Agent 应用（手头的 AI 主控）**：直接交代项目目标。建角色、搭协作站、派单推进，主控会自动请内置管家 **`JaXon`** 装配团队并按看板调度；你明确指定的字句、路径或命令会原样直达执行角色。
- **问 JaXon（Web 控制台右下角 `Ask JaXon`）**：用大白话让内置管家新建或克隆角色、切换模型连接、调整协作站规则；也可直接在控制台任意角色会话框里发消息实时引导。

### 凭据仍完全由你控制

AI 帮你搭团队，账号与密钥始终只归你管：

- **凭据只在本地控制台录入**：打开本地 Web 控制台（`http://127.0.0.1:7391`），在 **Connections** 页登录账号（OAuth）或填入接口密钥（API Key；本机 `127.0.0.1` 的 Ollama / vLLM 免凭据直连），并在 **Agents** 页给内置管家 **`JaXon`** 绑好模型即可开工。
- **对所有 Agent 严格隔离**：凭据仅保存在本机后台受保护目录（仅当前系统用户可读）。你的 Agent 应用、内置管家 `JaXon` 与各角色会话都只能引用连接名，读不到明文密钥，也无权新建或修改凭据；遇缺凭据或登录过期会自动暂停并提示你到控制台授权，完成后原地续跑。

> 作者提醒：实测 GPT-6 及以上模型建议专用于代码实现与数学分析，其他工作慎用（尤其不要作主控 Agent）。

---

<h2 id="examples">📦 实战示例（Examples）</h2>

### 典型示例：规划 ⇄ 编码 ⇄ 独立评审（`dev-loop`）

> 目录：[`examples/stations/dev-loop/`](./examples/stations/dev-loop/) · 角色预设：[`planner`](./examples/agents/planner/) · [`coder`](./examples/agents/coder/) · [`reviewer`](./examples/agents/reviewer/) · 调用轨迹：[`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)

#### 为什么拆成三个角色

1. **防编码中途擅改方案**：单会话既做计划又写代码，卡壳时常悄悄降标准或破坏兼容。拆开后 **`planner`** 管设计，**`coder`** 对方案只读——发现方案走不通必须在看板写明卡点停手，退回 `planner` 改设计。
2. **防自审盲区与越权改码**：刚写完几百行代码很难审出自己的漏洞；有写权限的评审又爱直接动手改文件、跳过类型自检。**`reviewer`** 换用异构模型且**锁死纯只读权限**，只能在看板标出「同意 / 不同意 + 文件:行号」，并区分**方案问题**（退回 `planner`）与**实现问题**（退回 `coder`）。

| `dev-loop` 角色 | 预设与权限 | 职责与协同 |
|---|---|---|
| **`planner`** | [`examples/agents/planner/`](./examples/agents/planner/)<br>代码读写 + 官方文档检索 | 调研代码库、起草或修订设计方案与验收条件，在 `planner` 看板记录关键决策。 |
| **`coder`** *(及可选 `coder-alt`)* | [`examples/agents/coder/`](./examples/agents/coder/)<br>工作区读写 + 终端构建检查 | 动手前先在看板写做法，**对定稿方案严格只读**；写完代码并跑通类型检查后发同级提醒唤醒 `reviewer`（遇方案卡点则写看板停手）。 |
| **`reviewer`** | [`examples/agents/reviewer/`](./examples/agents/reviewer/)<br>**纯只读文件检索** | 只读核对代码、设计方案与 `coder` 看板；在 `reviewer` 看板给出「同意 / 不同意 + 文件:行号 + 方案/实现归类」。 |

#### 怎么跑起来：对你的 Agent 应用说一句话

对挂载好 MCP 的**你的 Agent 应用**说：

```text
请让内置管家 JaXon 参考 /path/to/jaxon-agents/examples 创建 planner、coder、reviewer 预设与 dev-loop 协作站，并带领 dev-loop 团队在 /path/to/your-project 完成以下需求的设计、实现与独立评审：<你的需求>
```

随后的现场流转：
1. **主控立项**：将目标与约束写入公共主控看板（全员每轮自动可见），派出 `planner`。
2. **`planner` 定稿**：调研代码并写出设计方案；主控在看板锁定方案路径后派出 `coder`。
3. **`coder` 实现或报卡点**：先写看板后改码，跑通类型检查后直接发同级提醒唤醒 `reviewer`；若方案接口有缺漏，写看板停手交回 `planner`。
4. **`reviewer` 只读挑刺**：在看板列出 `文件:行号` 审阅意见；实现问题退回原 `coder` 会话续跑，直至全部通过。

---

### 更多随包示例（[`examples/`](./examples/)）

所有示例均已脱敏，对**你的 Agent 应用**或 **Ask JaXon** 说一声即可导入：

- **协作站模板（[`examples/stations/`](./examples/stations/)）**
  - [`examples/stations/dev-loop/`](./examples/stations/dev-loop/)：规划 ⇄ 编码 ⇄ 只读评审闭环，按「方案 vs 实现」分流回环。
  - [`examples/stations/parallel-coders/`](./examples/stations/parallel-coders/)：契约先行 + 双路不交集文件并行编码 + 汇合评审。
  - [`examples/stations/research-writer/`](./examples/stations/research-writer/)：源码契约调研 → 技术主笔 → 事实与脱敏独立审校。
- **角色与端点预设（[`examples/agents/`](./examples/agents/)）**
  - [`examples/agents/planner/`](./examples/agents/planner/) · [`examples/agents/coder/`](./examples/agents/coder/) · [`examples/agents/reviewer/`](./examples/agents/reviewer/)：规划、编码与纯只读评审预设。
  - [`examples/agents/local-qwen/`](./examples/agents/local-qwen/)：本机 `127.0.0.1` 免凭据 Ollama / vLLM 预设（直连 `http://127.0.0.1:11434/v1`，无需配置连接或密钥）。
  - [`examples/agents/custom-gateway/`](./examples/agents/custom-gateway/)：OpenAI / Anthropic / Google 兼容自定义网关预设。
- **端到端调用轨迹（[`examples/workflows/`](./examples/workflows/)）**
  - [`examples/workflows/01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)：冷启动、编码卡点退回规划、检查点等待与评审返工实录。
  - [`examples/workflows/02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md)：缺凭据恢复、角色克隆派生与不打断在途任务的动态换阵。
- **MCP 客户端配置（[`examples/mcp-clients/`](./examples/mcp-clients/)）**
  - [`claude-code.json`](./examples/mcp-clients/claude-code.json) · [`codex.toml`](./examples/mcp-clients/codex.toml) · [`opencode.json`](./examples/mcp-clients/opencode.json)

---

## 主控 Agent 技术手册与常用命令

- **[主控 Agent 技术手册 (`README.agent.md`)](./README.agent.md)**：面向主控 Agent 与工程实现者的完整 MCP 工具契约、状态机、事件级检查点等待策略、双层派单形式门与会话换用规则。

```bash
node dist/index.js --help          # 查看可用命令
node dist/index.js console --help  # 查看控制台启动参数（--json / --open / --no-open）
node dist/index.js console         # 确保后台服务运行，并在终端打印 Web 控制台 URL
node dist/index.js status          # 以 JSON 打印后台健康状态、代码指纹与活跃会话统计
npm run typecheck                  # 仅运行 TypeScript 类型检查（不改动 dist/，不触发重启）
npm run build                      # 原子编译 src/ -> dist/（后台服务在静默窗口自动原地热升级）
```
