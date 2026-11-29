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

## 目录导航

| 目录 | 包含示例 | 解决的核心问题 |
|---|---|---|
| [`stations/`](./stations/) | • [`dev-loop/`](./stations/dev-loop/)（规划 ⇄ 编码 ⇄ 交叉评审有环闭环）<br>• [`parallel-coders/`](./stations/parallel-coders/)（契约先行 + 正交模块双路并行编码 + 汇合评审）<br>• [`research-writer/`](./stations/research-writer/)（源码契约调研 → 技术主笔 → 事实与脱敏独立审校） | 针对不同任务形态划分角色编制，利用自然语言协作规则、共享看板与同事间同级提醒驾驭动态回环与并行协同 |
| [`agents/`](./agents/) | • [`planner/`](./agents/planner/)（架构规划与定稿）<br>• [`coder/`](./agents/coder/)（生产编码实现）<br>• [`reviewer/`](./agents/reviewer/)（纯只读独立交叉评审）<br>• [`local-qwen/`](./agents/local-qwen/)（`127.0.0.1` 免凭据本地 Ollama / vLLM 端点）<br>• [`custom-gateway/`](./agents/custom-gateway/)（OpenAI / Anthropic / Google 兼容自定义网关） | 为每个角色定制「模型 — 提示 — 工具 — 技能 — 记忆」配置，按角色设定会话换用策略，并实现连接凭据与预设配置的安全解耦 |
| [`workflows/`](./workflows/) | • [`01-dev-loop-e2e.md`](./workflows/01-dev-loop-e2e.md)（冷启动、开工首步写看板与同级直连、编码阻塞退回规划、按阶段拉长检查点等待、评审返工全轨迹）<br>• [`02-human-auth-and-roster-switch.md`](./workflows/02-human-auth-and-roster-switch.md)（凭据门禁恢复、角色克隆与运行中动态换阵） | 主控 Agent 在实战中如何通过目标级派单、共享看板与会话管理实现零上下文搬运与动态换阵（含完整底层 MCP 请求/响应 JSON） |
| [`mcp-clients/`](./mcp-clients/) | • [`claude-code.json`](./mcp-clients/claude-code.json)（Claude Code）<br>• [`codex.toml`](./mcp-clients/codex.toml)（Codex CLI）<br>• [`opencode.json`](./mcp-clients/opencode.json)（OpenCode V2） | 将你顺手的编码 CLI 挂载为主控 `master`，配置长轮询超时并与后台常驻守护进程保持稳定连接 |

---

## 阅读与设计方法：从任务需求到团队落地的四层逻辑

本目录下的每个示例均按以下四个层级展开设计脉络（底层 MCP 协议与工具参数契约详见 [`README.agent.md`](../README.agent.md) 与 [`workflows/`](./workflows/)）：

1. **① 任务需求决定团队拓扑（需求 → 角色拆分与回环结构）**
   分析任务本身的工程特征（是否存在串行契约依赖、可否正交并行、是否需要跨视角独立挑刺或事实核查），确定需要拆出哪些专业角色、由谁把关回环。
2. **② JaXon 核心机制支撑动态运转（团队拓扑 → 运行时协同机制）**
   - **无预画死流程图 + 角色内置三项协作本能**：所有协作站角色均内置三项协作习惯——**① 开工首步先更新自己的角色看板**写明当前目标与做法；**② 先写看板再发同级提醒直接唤醒或引导同事会话**，无需事事绕经主控传话；**③ 在自身专业职责范围内对主控的事实错误、契约冲突或越界微操在看板显著位置直接指出**。
   - **目标级派单把关与纯聊天人机交互**：主控派单只下达目标、参考资料与可观察验收条件（替下级规定具体步骤的微操会被守护进程拦截）；凡属人类用户在聊天中亲口指定的具体做法、字句、位置或命令，均会原样直达角色执行（或由人类在控制台聊天框直接引导角色会话）。
   - **同角色多会话并行与一键克隆**：同一角色可直接多开并行会话或从已有历史分叉探索（共享同一块角色看板）；需要不同模型连接、不同指令或不同工具集的角色变体时，可基于现有角色一键克隆派生。
   - **事件级检查点等待与按阶段拉长**：主控在派单后先用 **20–30 秒（如 25 秒）** 做首探把控；角色一旦更新看板、发同级提醒、进入写文件阶段或报错，均会在 1 秒内立即唤醒主控；确认方向无误或处于健康长耗时推理/编码阶段（流式输出与思考流持续刷新活跃心跳）后，主控按阶段将单次等待拉长至 **60 秒 → 120 秒 → 240 秒**。
3. **③ 角色配置覆盖「模型 — 提示 — 工具 — 技能 — 记忆」全链路（角色身份 → 预设配置）**
   拆解每个角色在模型连接（云端 OAuth/API、企业 Custom 网关、本机 `127.0.0.1` 免凭据端点及已有会话原地换模型）、系统指令、工具权限边界（如评审角色物理锁死纯只读）、会话换用策略与看板记忆上的具体取舍。
4. **④ 落地步骤、回环熔断与实战纪律（配置要点与避坑指南）**
   给出可直接复用的配置要点、文件边界锁定纪律与回环熔断条件。
