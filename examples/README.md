# JaXon Agents 实战示例库 (Examples)

> 🌐 [**English README (`README.md`)**](../README.md) · [**简体中文 README (`README.zh-CN.md`)**](../README.zh-CN.md) · 🤖 [**Manual for Master Agents (`README.agent.md`)**](../README.agent.md)

本目录收录了 **JaXon Agents** 在真实工程环境中的多智能体协作站（Station）模板、角色预设（Agent Presets）、端到端调度轨迹（Workflows）以及主控 CLI 接入配置（MCP Clients）。

> 所有示例均已脱敏，不含本机个人路径、私有连接 ID 或真实 API 密钥，可直接复制、由主控调用 MCP 工具导入，或通过 `ask_jaxon` 委托内置管家 **`JaXon`** 按需装配。

---

## 阅读与设计方法：从任务需求到团队落地的「三级逻辑」

在阅读或复用本目录下的每个示例时，建议顺着以下三个层级理解其设计脉络（各子目录文档均按此结构展开）：

1. **① 为什么这个任务需求对应的团队结构是这样（需求 → 团队拓扑）**
   分析任务本身的工程特征（是否存在串行依赖、可否正交并行、是否需要跨视角独立挑刺或事实核查），确定需要拆出哪些专职席位、由谁拍板回环。
2. **② 为什么用 JaXon 能良好实现（团队拓扑 → JaXon 架构机制）**
   说明 JaXon 的核心机制——无预画 DAG 的自然语言 `STATION.md`、每轮自动注入 `system` 的共享看板（Boards）、跨轮保持上下文与缓存的持久 `Pi` 会话、非阻塞并发等待与激活期排队换阵——如何支撑该团队自然运转。
3. **③ 为什么每个成员是这样设计的身份与配置（席位职责 → 模型-提示-工具-技能-记忆）**
   拆解每位成员在「模型与连接、系统提示（`APPEND_SYSTEM.md`）、工具集权限（`settings.json` / `mcp.json`）、技能与看板记忆」上的具体取舍——例如为何评审员必须从工具层锁死只读、为何编码员对 `PLAN.md` 保持只读、为何不同席位要混编异构模型。
4. **④ 具体怎么设计、有什么值得注意（落地步骤与实战避坑）**
   给出可直接照着做的配置要点、回环熔断条件、边界锁定纪律与常见误区。

---

## 目录导航

| 目录 | 包含示例 | 解决的核心问题 |
|---|---|---|
| [`stations/`](./stations/) | • [`dev-loop/`](./stations/dev-loop/)（规划 ⇄ 编码 ⇄ 交叉评审有环闭环）<br>• [`parallel-coders/`](./stations/parallel-coders/)（正交模块双路并行编码 + 汇合评审）<br>• [`research-writer/`](./stations/research-writer/)（源码契约调研 → 技术主笔 → 事实与脱敏审校） | 如何针对不同任务形态划分团队编制，并用 `STATION.md` + `station.json` 驾驭动态回环与并行协同 |
| [`agents/`](./agents/) | • [`planner/`](./agents/planner/)（架构规划与定稿）<br>• [`coder/`](./agents/coder/)（生产编码实现）<br>• [`reviewer/`](./agents/reviewer/)（只读独立交叉评审）<br>• [`local-qwen/`](./agents/local-qwen/)（`127.0.0.1` 免凭据本地 Ollama / vLLM 端点）<br>• [`custom-gateway/`](./agents/custom-gateway/)（OpenAI / Anthropic / Google 兼容自定义网关） | 如何为每个席位定制「模型 — 提示 — 工具 — 技能 — 记忆」全自由链路，并实现连接凭据与预设配置的安全解耦 |
| [`workflows/`](./workflows/) | • [`01-dev-loop-e2e.md`](./workflows/01-dev-loop-e2e.md)（冷启动、编码硬阻塞退回规划、评审缺陷返工全轨迹）<br>• [`02-human-auth-and-roster-switch.md`](./workflows/02-human-auth-and-roster-switch.md)（`NEEDS_HUMAN_AUTH` 原参续做与激活期 `station_pending` 排队一波切入） | 主控 Agent 在实战中如何通过看板与会话工具实现零上下文搬运、自适应长轮询与运行中动态换阵 |
| [`mcp-clients/`](./mcp-clients/) | • [`claude-code.json`](./mcp-clients/claude-code.json)（Claude Code）<br>• [`codex.toml`](./mcp-clients/codex.toml)（Codex CLI）<br>• [`opencode.json`](./mcp-clients/opencode.json)（OpenCode V2） | 如何将你顺手的编码 CLI 挂载为主控 `master`，配置长轮询超时并与后台常驻守护进程保持无缝连接 |
