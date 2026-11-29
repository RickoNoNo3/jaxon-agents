# JaXon Agents 实战示例库 (Examples)

> 🌐 [**English README (`README.md`)**](../README.md) · [**简体中文 README (`README.zh-CN.md`)**](../README.zh-CN.md) · 🤖 [**Manual for Master Agents (`README.agent.md`)**](../README.agent.md)

本目录收录了 **JaXon Agents** 在真实工程环境中的多智能体协作站（Station）模板、角色预设（Agent Presets）、端到端 MCP 调度轨迹（Workflows）以及主控 CLI 接入配置（MCP Clients），与主 README 正文中的 [`dev-loop` 典型简单示例](../README.zh-CN.md#examples) 直接呼应。

> 所有示例均已脱敏，不含本机个人路径、私有连接 ID 或真实 API 密钥。你无需手动逐个复制配置文件——在控制台配好模型凭据后，只需通过**「问 Master」**（在你的编码 CLI 里开口）或**「问 JaXon」**（在 Web 控制台点右下角 **Ask JaXon**）即可用一句自然语言导入、克隆或定制。

---

## 一句话导入与复用：问 Master、问 JaXon

- **🗣️ 问 Master（在 Claude Code / Codex / OpenCode 中直接说）**：
  ```text
  请让内置管家 JaXon 参考 /path/to/jaxon-agents/examples 创建 dev-loop 协作站及所需角色预设，并带领团队在 /path/to/your-project 完成：<你的需求>
  ```
- **🎩 问 JaXon（在 Web 控制台右下角 `Ask JaXon` 中直接说）**：
  ```text
  请读取 examples/stations/parallel-coders 和 examples/agents 下的配置，帮我创建 planner、coder、coder-alt、reviewer 预设与 parallel-coders 协作站。
  ```

---

## 阅读与设计方法：从任务需求到团队落地的四层逻辑

本目录下的每个示例均按以下四个层级展开设计脉络：

1. **① 任务需求决定团队拓扑（需求 → 角色拆分与回环结构）**
   分析任务本身的工程特征（是否存在串行契约依赖、可否正交并行、是否需要跨视角独立挑刺或事实核查），确定需要拆出哪些专业角色、由谁把关回环。
2. **② JaXon 核心机制支撑动态运转（团队拓扑 → 运行时协议）**
   - **无预画 DAG / DSL + 成员内置三项不可变协作本能**：所有 Station 成员会话由守护进程写死注入三项协作本能——**① 开工首步先调用 `board_write` 更新当前目标与做法**（确保 `JaXon's clerk` 生成活动图单行 `topic` 时读到最新看板）；**② 先写看板再主动用 `cue` 横向唤醒或切入（`steer`）同事会话**，无需事事绕经 `master` 中转；**③ 在专业职责范围内对 `master` 的事实错误、契约冲突或越界微操在看板显著位置直接指出**。
   - **目标级派单门控与纯聊天人机交互（`user_mandates` + `JaXon's clerk`）**：`master` 派单只传目标（`prompt`）、引用（`refs`）与可观察验收条件（`done_when`）；凡属人类用户亲口指定的具体做法、字句、位置或命令，单独放入 `user_mandates` 原样传达（或由人类在控制台聊天框直接 `steer` 成员会话）。
   - **无席位平等会话与三类克隆（`*_duplicate`）**：同一角色可直接通过 `session_start` 多开并行会话或通过 `session_duplicate` 分叉历史上下文（共享同一块角色看板 `<your_board>`）；需要不同模型连接、不同指令或不同工具集的角色变体时，用 `agent_duplicate` / `station_duplicate` 秒级派生。
   - **事件级 `checkpoint` 检查点等待与按阶段拉长（`25s → 60s → 120s → 240s`）**：`session_list` 提供带区间互动摘要（`activity_summary`）的瞬时快照；`session_read` 默认 `wait_until="checkpoint"`（写看板、发 `cue`、首次写文件、每 3 步工具、报错偏航或同站异动 `< 1 s` 即时唤醒），首探 `20000–30000` ms，确认方向或长步骤 `timeout`（参考含 `thinking` 流式心跳的 `turn_progress.last_output_age_ms`）后按阶段拉长至 `60000 → 120000 → 240000` ms（单次上限 `MAX_WAIT_MS = 240000` ms）。
3. **③ 角色配置覆盖「模型 — 提示 — 工具 — 技能 — 记忆」全链路（角色身份 → 预设配置）**
   拆解每个角色在模型连接（云端 OAuth/API、企业 Custom 网关、本机 `127.0.0.1` 免凭据端点及已有会话原地换源）、系统指令（`APPEND_SYSTEM.md`）、工具权限边界（如 `reviewer` 物理锁死纯只读）、会话换用档位（`session_switch`）与看板记忆上的具体取舍。
4. **④ 落地步骤、回环熔断与实战纪律（配置要点与避坑指南）**
   给出可直接复用的配置要点、文件边界锁定纪律与回环熔断条件。

---

## 目录导航

| 目录 | 包含示例 | 解决的核心问题 |
|---|---|---|
| [`stations/`](./stations/) | • [`dev-loop/`](./stations/dev-loop/)（规划 ⇄ 编码 ⇄ 交叉评审有环闭环）<br>• [`parallel-coders/`](./stations/parallel-coders/)（契约先行 + 正交模块双路并行编码 + 汇合评审）<br>• [`research-writer/`](./stations/research-writer/)（源码契约调研 → 技术主笔 → 事实与脱敏独立审校） | 针对不同任务形态划分角色编制，利用 `STATION.md`、共享看板与同级 `cue` 驾驭动态回环与并行协同 |
| [`agents/`](./agents/) | • [`planner/`](./agents/planner/)（架构规划与定稿，`balanced`）<br>• [`coder/`](./agents/coder/)（生产编码实现，`eager`）<br>• [`reviewer/`](./agents/reviewer/)（纯只读独立交叉评审，`strictly_eager`）<br>• [`local-qwen/`](./agents/local-qwen/)（`127.0.0.1` 免凭据本地 Ollama / vLLM 端点）<br>• [`custom-gateway/`](./agents/custom-gateway/)（OpenAI / Anthropic / Google 兼容自定义网关） | 为每个角色定制「模型 — 提示 — 工具 — 技能 — 记忆」全自由链路，配置 `session_switch` 换会话策略，并实现连接凭据与预设配置的安全解耦 |
| [`workflows/`](./workflows/) | • [`01-dev-loop-e2e.md`](./workflows/01-dev-loop-e2e.md)（冷启动、内置本能首步写看板与 `cue` 直连、编码阻塞退回规划、按阶段拉长 `checkpoint` 等待、评审返工全轨迹）<br>• [`02-human-auth-and-roster-switch.md`](./workflows/02-human-auth-and-roster-switch.md)（`NEEDS_HUMAN_AUTH` 原参续做、`agent_duplicate` 克隆与激活期 `station_pending` 排队一波切入） | 主控 Agent 在实战中如何通过结构化派单（`prompt / refs / done_when / user_mandates`）、看板与会话工具实现零上下文搬运与动态换阵 |
| [`mcp-clients/`](./mcp-clients/) | • [`claude-code.json`](./mcp-clients/claude-code.json)（Claude Code）<br>• [`codex.toml`](./mcp-clients/codex.toml)（Codex CLI）<br>• [`opencode.json`](./mcp-clients/opencode.json)（OpenCode V2） | 将你顺手的编码 CLI 挂载为主控 `master`，配置长轮询超时并与后台常驻守护进程保持稳定连接 |
