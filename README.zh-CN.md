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
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="示意动画：以角色为主导的 JaXon 协作站流转——规划、编码（含中途灵活加入协助、完成后退场的临时编码成员）与评审在各自看板交接，由主控（Master）实时裁决每一步。" />
</p>
<p align="center">
  <em><strong>角色协同示意动画</strong>：各角色通过共享看板交接，主控 CLI 按现场进展实时调度下一步。</em><br/>
  <em><strong>Role-Driven Collaboration Demo</strong>: Roles hand off on shared boards, and your Master CLI steers each next step live.</em>
</p>

---

<h2 id="core-principles">🧭 核心设计理念：拒绝死流水线，按现场进展协同</h2>

**JaXon Agents** 是运行在你本机后台的常驻多模型 AI 团队服务：它让你日常使用的 AI 编码软件（**Claude Code**、**Codex** 或 **OpenCode**，担任主控 **Master**）统领一支拥有各自专业职责的 AI 角色团队，在共享 Markdown 看板上交接协同——无需在看代码前预先画死流程图（无 DAG / 无 DSL）。它围绕三条核心理念运转：

### 1. 计划永远赶不上变化 —— 不预设死板流程图

![Web 控制台中的真实协作站活动图：展示各角色节点的明暗活跃状态、会话单行主题（进行中与已完成）以及派单、汇报与同级提醒连线](docs/assets/station-activity.png)

<em><strong>截自开发 JaXon 本项目的真实自举运行现场</strong>（图中角色名即为开发本项目的真实团队角色示例）：连线实时呈现各角色间的主控派单、工作汇报与同事间直接提醒。</em>

> **计划永远赶不上变化**：工作本身会产生新知识，而新知识有资格改写工作原有的边界。JaXon 拒绝预定的死板流水线与箭头指向，避开看似流畅实则总脱轨的 SOP 与 KPI，专注于目标的理解、研判与实时调整，是谓智能。

- **派单只写目标，做法归角色**：主控（**Master**，即你的编码 CLI）只下达目标与验收标准，人类用户亲口指定的字句或要求会原样直达角色，具体实现方案由各角色自主决定。
- **看板留痕，同级提醒直连**：每个角色拥有一块**共享看板（Board，自动同步的 Markdown 记事板，用来记录方案与结论）**，在动手改文件前先更新看板写明做法，并发同级提醒直接唤醒或引导同事会话对齐，无需主控居中搬运。
- **按现场新发现随时转向**：实现小疏漏直接退回编码角色，方案硬伤退回规划角色改设计，遇到重活随时多开并行角色会话或克隆新角色预设。

### 2. 老板是老板，员工是员工 —— 主控随时可换，后台团队常驻

> **老板是老板，员工是员工**：老板可以换，员工要一如既往稳步前行。当角色接下明确职责、带着延续的过往在案头留存记录并回应同伴期待，才真正拥有自己的位置；JaXon 采用主控无关、常驻活跃的 MCP 架构，任选你喜欢的人机交互软件，子智能体工作区随时继续推进。

- **主控软件随时可换**：本机后台守护进程（**Daemon**，常驻后台服务）通过 **MCP**（Model Context Protocol，连接 AI 编码软件与本地工具的通用协议）持续托管整座**协作站（Station，由自然语言团队规则加角色名单组成的团队工作空间）**，你可以用 **Claude Code**、**Codex** 或 **OpenCode** 担任主控（Master）并随时切换客户端。
- **角色会话与共享看板常驻不掉线**：关掉终端后，角色会话与共享看板自动在本地磁盘休眠保存，随时可唤醒继续或通过看板交接换开干净新会话。

### 3. 三个臭皮匠，顶个诸葛亮 —— 按角色自由配置模型、工具与记忆

> **三个臭皮匠，顶个诸葛亮**：集思广益不是靠给同一个大脑贴三张头衔分出来的，而是要给每个角色留出独立生长的空间——接触不同知识、握住趁手工具、养成独立判断。JaXon 为每个角色开放“模型-提示-工具-技能-记忆”全自由的递归自我改进（RSI）完备链路，让智能生长。

- **你可以自由配置什么**：同一协作站内可为每个角色预设独立绑定 **订阅制 OAuth**（Anthropic、OpenAI、Codex）、**内置 API**（Claude、GPT、Gemini、OpenRouter、DeepSeek、xAI、Groq 等）、**兼容自定义网关**与 **`127.0.0.1` 免凭据本地模型**（Ollama / vLLM），并自定义每个角色的系统指令、工具权限、外部 MCP 服务与技能包。
- **配好后角色如何在边界内积累成长**：已有会话可在保留全部历史的前提下原地切换模型与连接，并在多轮迭代中依托版本化配置快照与跨轮次看板记忆持续积累角色专长——同时由你设定的权限硬边界（如评审角色锁死纯只读）始终严格生效。

- **换（要跨天保留进度、换软件接着指挥同一队人时）**：当你需要不画死流程图的动态自组织团队、换编码软件或隔天回来接着指挥同一批角色——把团队放到 JaXon，角色、会话与看板常驻在后台服务里。
- **加（单窗口内的短平快小任务照旧，长期多角色任务交 JaXon）**：单个终端窗口里的短平快并行小任务继续用你手头编码软件自带的功能；需要跨窗口、跨软件、多角色反复配合的长期任务放到 JaXon，各管一层。

---

<h2 id="quick-start">⚡ 快速配置（Quick Start）</h2>

### 1. 一句话交给你的 AI 自动安装配置

你已经在用 **Claude Code**、**Codex** 或 **OpenCode**，无需自己手敲初始化命令或手改 JSON/TOML 配置文件——直接把下面这句话发给你手里的编码 CLI，让它自动装好并挂载 JaXon：

```text
请克隆 https://github.com/RickoNoNo3/jaxon-agents 并运行 ./init.sh（Windows 运行 node scripts/init.mjs）拉起后台守护进程，将 dist/index.js 挂载到你的 MCP 配置里（参考 examples/mcp-clients/），并把打印的本地 Web 控制台地址发给我。
```

<details>
<summary><strong>🔧 手动命令、环境依赖与 MCP 客户端配置参考（供 AI 执行或手动查阅）</strong></summary>

- **环境要求**：Linux、macOS（`arm64` / `x64`，需安装 Xcode Command Line Tools：`xcode-select --install`）或 Windows `x64`（2022 年及之后系统版本，PowerShell 直接运行无需 WSL，需 NTFS、.NET Framework 4、Git、内置 `tar.exe` 及开发者模式/符号链接权限），需安装含 `npm` 的 **Node.js `>= 22.19.0`**。
- **构建并启动守护进程**：
  ```bash
  git clone https://github.com/RickoNoNo3/jaxon-agents.git
  cd jaxon-agents
  ./init.sh   # Windows PowerShell: node scripts/init.mjs 或 .\init.cmd
  ```
  终端会打印本地 Web 控制台 URL（默认 `http://127.0.0.1:7391`；远程 Linux 主机可通过 `ssh -L 7391:127.0.0.1:7391 user@example-host` 转发端口）。
- **MCP 客户端配置模板（[`examples/mcp-clients/`](./examples/mcp-clients/)）**：
  - **Claude Code (`~/.claude.json` 或 `.mcp.json`)**：[`examples/mcp-clients/claude-code.json`](./examples/mcp-clients/claude-code.json)
  - **Codex (`~/.codex/config.toml`)**：[`examples/mcp-clients/codex.toml`](./examples/mcp-clients/codex.toml)
  - **OpenCode V2 (`~/.config/opencode/opencode.json`)**：[`examples/mcp-clients/opencode.json`](./examples/mcp-clients/opencode.json)

</details>

### 2. 真正需要人做的事：问 Master、问 JaXon

首次使用时打开本地 Web 控制台（`http://127.0.0.1:7391`）做一次凭据准备：在 **Connections（连接）** 中填入你的模型凭据（OAuth、API Key、Custom 自定义网关，或 `127.0.0.1` 免凭据本地 Ollama/vLLM），并在 **Agents（角色预设）** 中为内置管家 **`JaXon`**（与项目同名的内置团队装配助手，专门负责帮你新建和调整角色与协作站）绑定一个模型。完成这一步后，**日常使用中真正需要人做的事情只有聊天**：

- **🗣️ 问 Master（在你的编码 CLI 里直接开口）**：把你的项目目标直接告诉你的编码 CLI（**Claude Code**、**Codex** 或 **OpenCode**）。无论是建角色、搭协作站还是推进开发，Master 会自动请内置管家 **`JaXon`** 装配团队，并通过共享看板调度各角色协同。只要你在聊天中对具体字句、路径或命令提出明确要求，Master 会将你的原话直接传达给角色执行。
- **🎩 问 JaXon（在 Web 控制台点右下角）**：随时点击 Web 控制台右下角的 **Ask JaXon** 按钮，用大白话让内置管家帮你新建或克隆角色预设、切换模型连接、调整协作站规则。*（你也可以直接在控制台任意角色会话的聊天框里发消息，实时引导该角色。）*

> 💡 **作者个人选模提醒**：根据实测经验，对 **GPT 6 及以上模型**，建议专用于**代码实现与数学分析**类角色，请谨慎用于其他工作（尤其不要让它担任主控 Agent）。

---

<h2 id="examples">📦 实战示例（Examples）</h2>

### 典型简单示例：规划 ⇄ 编码 ⇄ 独立评审闭环（`dev-loop`）

> 完整示例目录：[`examples/stations/dev-loop/`](./examples/stations/dev-loop/) · 角色预设：[`planner`](./examples/agents/planner/) · [`coder`](./examples/agents/coder/) · [`reviewer`](./examples/agents/reviewer/) · 端到端轨迹：[`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)

#### 动机：拆分规划、编码与只读评审，消除自审盲区与设计妥协

假设你要在现有服务中新增一个“滑动窗口限流器”，同时保持旧接口向后兼容：

1. **防止编码中途悄悄降低设计标准**：单智能体会话若既定计划又写代码，写到一半发现旧接口缺方法时，常会为了省事悄悄篡改方案或破坏兼容性。在 `dev-loop` 中，**`planner`** 专门负责维护设计方案，而 **`coder`** 对设计方案保持只读——一旦发现方案与代码冲突，`coder` 必须在自己看板写明卡点并停手，由主控（Master）退回 `planner` 修订设计。
2. **消除自审盲区与评审乱改代码**：刚写完几百行代码的会话很难审出自己的边界漏洞，而拥有写权限的评审又常忍不住直接改文件、绕过编码员的类型自检。在 `dev-loop` 中，**`reviewer`** 绑定异构模型且**在工具层被锁死为纯只读**，只能在评审看板上给出「同意 / 不同意 + 文件:行号」，并区分属于**「方案问题」**（退回 `planner`）还是**「实现问题」**（退回 `coder`）。

| `dev-loop` 角色 | 预设与工具权限 | 职责边界与协同方式 |
|---|---|---|
| **`planner`** | [`examples/agents/planner/`](./examples/agents/planner/)<br>代码库读写 + 外部官方文档检索 | 调研代码库、起草或修订架构设计方案（明确模块边界与可验证验收条件），并在 `planner` 看板记录关键设计决策。 |
| **`coder`** *(及可选 `coder-alt`)* | [`examples/agents/coder/`](./examples/agents/coder/)<br>工作区完整读写 + 终端构建检查 | 开工首步先更新看板写明做法，**对定稿设计方案保持严格只读**；实现代码并跑通类型检查后发同级提醒唤醒 `reviewer`（遇接口阻塞则写看板停手）。 |
| **`reviewer`** | [`examples/agents/reviewer/`](./examples/agents/reviewer/)<br>**纯只读文件检索** | 零副作用审查代码与设计方案及 `coder` 看板的一致性；在 `reviewer` 看板给出「同意 / 不同意 + 文件行号 + 方案/实现归类」。 |

#### 怎么启动：对你的 Master CLI 说一句话

打开挂载好 MCP 的编码 CLI（**Claude Code**、**Codex** 或 **OpenCode**），直接用自然语言说：

```text
请让内置管家 JaXon 参考 /path/to/jaxon-agents/examples 创建 planner、coder、reviewer 预设与 dev-loop 协作站，并带领 dev-loop 团队在 /path/to/your-project 完成以下需求的设计、实现与独立评审：<你的需求>
```

团队随后的现场自组织流转：
1. **Master 立项派单**：Master 将目标与约束写入公共主控看板（每轮自动对所有成员可见），派出 `planner`。
2. **`planner` 定稿**：`planner` 先更新自身看板、调研代码并写出设计方案；Master 在主控看板锁定定稿方案路径后派出 `coder`。
3. **`coder` 实现或报阻塞**：`coder` 动手前先在 `coder` 看板写明做法，按定稿完成代码与类型自检（若发现方案接口缺失则在看板写清卡点交回 `planner`），完成后发一条同级提醒直接唤醒 `reviewer`。
4. **`reviewer` 只读挑刺与回环收敛**：`reviewer` 只读核对代码并在看板列出具体 `文件:行号` 意见；Master 将实现问题退回原 `coder` 会话（直接复用热缓存与代码树记忆），直至 `reviewer` 全部同意。

---

### 更多随包示例（[`examples/`](./examples/)）

[`examples/`](./examples/) 下的所有示例均已脱敏，可直接通过 **问 JaXon** 或 **问 Master** 一键导入，每份示例均完整拆解**「任务分工动机 → JaXon 运行机制 → 角色配置细节」**：

- **协作站模板（[`examples/stations/`](./examples/stations/)）**：
  - [`examples/stations/dev-loop/`](./examples/stations/dev-loop/) —— **规划 ⇄ 编码 ⇄ 交叉评审有环工作站**：支持编码阻塞退回规划、评审缺陷按「方案 vs 实现」精准分流回环。
  - [`examples/stations/parallel-coders/`](./examples/stations/parallel-coders/) —— **契约先行 + 双路正交并行编码 + 汇合评审工作站**：`planner` 先行冻结公共类型与互不相交的文件集合，两路编码并发推进零冲突，汇合后由 `reviewer` 统一核验接口对接。
  - [`examples/stations/research-writer/`](./examples/stations/research-writer/) —— **源码契约调研 → 技术主笔 → 事实与脱敏独立审校工作站**：消除文档撰写中的参数幻觉、结构漂移与本地敏感路径残留。
- **角色与端点预设（[`examples/agents/`](./examples/agents/)）**：
  - [`examples/agents/planner/`](./examples/agents/planner/) · [`examples/agents/coder/`](./examples/agents/coder/) · [`examples/agents/reviewer/`](./examples/agents/reviewer/) —— 规划、编码与纯只读评审三大核心工程角色预设（含官方文档检索配置）。
  - [`examples/agents/local-qwen/`](./examples/agents/local-qwen/) —— **本机 `127.0.0.1` 免凭据 Ollama / vLLM 预设**：直连本机环回推理服务（`http://127.0.0.1:11434/v1`），无需绑定任何连接或 API Key。
  - [`examples/agents/custom-gateway/`](./examples/agents/custom-gateway/) —— **企业级 / 第三方 Custom 兼容协议网关预设**：展示 OpenAI / Anthropic / Google 兼容自定义端点配置，密钥由守护进程独立隔离保管。
- **端到端调用轨迹（[`examples/workflows/`](./examples/workflows/)）**：
  - [`examples/workflows/01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md) —— `dev-loop` 完整请求与响应实录：涵盖冷启动规则送达、编码硬阻塞退回规划、按阶段拉长的检查点等待与评审返工。
  - [`examples/workflows/02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md) —— 凭据缺失恢复、角色克隆派生及运行中不打断在途任务的动态换阵。
- **MCP 客户端接入配置（[`examples/mcp-clients/`](./examples/mcp-clients/)）**：
  - [`claude-code.json`](./examples/mcp-clients/claude-code.json) · [`codex.toml`](./examples/mcp-clients/codex.toml) · [`opencode.json`](./examples/mcp-clients/opencode.json)

---

## 主控 Agent 技术手册与日常 CLI

- **[主控 Agent 技术手册 (`README.agent.md`)](./README.agent.md)**：面向主控 Agent 与工程实现者的完整 MCP 工具契约、状态机、事件级检查点等待策略、双层派单形式门与会话换用规则。

```bash
node dist/index.js --help          # 查看可用命令
node dist/index.js console --help  # 查看控制台启动参数（--json / --open / --no-open）
node dist/index.js console         # 确保后台守护进程运行，并在终端打印 Web 控制台 URL
node dist/index.js status          # 以 JSON 打印守护进程健康状态、代码指纹与活跃会话统计
npm run typecheck                  # 仅运行 TypeScript 类型检查（不改动 dist/，不触发重启）
npm run build                      # 原子编译 src/ -> dist/（守护进程在静默窗口自动原地热升级）
```
