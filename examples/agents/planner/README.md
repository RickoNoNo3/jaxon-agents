# `planner` 角色预设示例：架构规划与定稿

> 所属分类：[`examples/agents/`](../README.md) · 同目录文件：[`DESCRIPTION`](./DESCRIPTION) · [`APPEND_SYSTEM.md`](./APPEND_SYSTEM.md) · [`settings.json`](./settings.json) · [`mcp.json`](./mcp.json)

---

## ① 为什么团队结构中需要独立的 `planner` 席位？

在中大型研发任务中，如果让编码员（`coder`）不经独立规划直接边看代码边改文件，极易出现两类问题：
1. **局部视野导致跨模块契约破损**：编码员往往盯着眼前报错的单个文件打补丁，忽略了全局状态机或上下游接口边界；
2. **遇阻时悄悄降低标准**：当同一个会话既负责定方案又负责写代码时，一旦遇到棘手边界，模型很容易顺手把方案改简单以求快速交差。

设立独立的 `planner` 席位，就是为了把**「调研代码库、划定模块边界、定义接口签名与可验证验收条件（`PLAN.md`）」**独立出来，作为后续编码实现与交叉评审共同遵守的客观基准。

---

## ② 为什么用 JaXon 能良好实现这一角色？

- **看板联动实现「设计 ⇄ 现场」双向闭环**：`planner` 每轮自动接收 `<master_board>` 中的任务目标与裁决；当 `coder` 在实现中遇到接口硬阻塞或 `reviewer` 指出方案缺陷时，`planner` 只需通过 `board_read` 读取对应成员的看板，就能在不搬运冗长聊天记录的情况下精准修订 `PLAN.md`。
- **持久会话保留全仓认知**：`planner` 在首轮起草 `PLAN.md` 时已经遍历了相关目录与类型定义；后续若触发设计回环，主控通过 `session_send` 复用该会话，`planner` 无需重新扫描整个仓库即可秒级定位修订点。

---

## ③ 为什么 `planner` 是这样设计的身份与配置？

- **系统提示（[`APPEND_SYSTEM.md`](./APPEND_SYSTEM.md)）**：
  - 聚焦三大动作：① 依据 `<master_board>` 编写或修订 `PLAN.md`，明确模块边界、接口契约与可验证验收条件；② 维护定稿计划时，用 `board_read` 读取阻塞方或评审方看板并逐条回应落地；③ 完成后用 `board_write` 在自己看板记录 `PLAN.md` 路径、关键设计决策与未决问题。
- **工具与推理配置（[`settings.json`](./settings.json) + [`mcp.json`](./mcp.json)）**：
  - `defaultThinkingLevel: "high"`：开启深度思考，确保复杂状态机与边界条件推演充分；
  - `defaultTools: ["read", "write", "edit", "bash", "grep", "find", "ls"]`：支持检索代码库并写入 `PLAN.md`；
  - 挂载 `@upstash/context7-mcp`（[`mcp.json`](./mcp.json)）：需要引入或对接外部依赖库时，可直接拉取最新官方文档，避免依赖过时的预训练记忆。

---

## ④ 具体怎么设计、有什么值得注意？

1. **模型选配建议**：建议为 `planner` 绑定长上下文、架构推理与归纳能力强的模型（如 Claude Opus / Sonnet 或 Gemini Pro）。
2. **职责边界**：若在严格隔离的生产研发站中运行，可在 Station 规则或指令中进一步限定 `planner` **只编写和维护 `PLAN.md`，不直接修改 `src/` 生产代码**，确保规划与实现彻底解耦。
3. **正交并行任务中的分包职责**：在 [`parallel-coders`](../../stations/parallel-coders/) 等并行协作站中，`planner` 需在 `PLAN.md` 里先行冻结跨模块共享类型，并明确列出互不相交的模块文件清单。
