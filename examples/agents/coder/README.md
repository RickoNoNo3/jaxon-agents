# `coder` 角色预设示例：生产代码实现

> 所属分类：[`examples/agents/`](../README.md) · 同目录文件：[`DESCRIPTION`](./DESCRIPTION) · [`APPEND_SYSTEM.md`](./APPEND_SYSTEM.md) · [`settings.json`](./settings.json) · [`mcp.json`](./mcp.json)

---

## ① 专职编码角色的工程价值：聚焦定稿落地与类型自检

在多智能体研发团队中，编码角色的核心使命是**将已定稿的设计方案一步成型转化为高质量生产代码，并完成基础编译/类型自检**。将其与规划（`planner`）和评审（`reviewer`）拆开，可以让 `coder` 的上下文窗口高度聚焦于目标模块的实现细节与工具调用，避免被发散的方案讨论或长篇文档撰写稀释注意力。

---

## ② JaXon 运行机制对编码角色的支撑

- **定稿契约自动注入与首步看板对齐**：`master` 看板每轮自动注入 `coder` 的 `system`；`coder` 收到任务后按内置协作本能第一步先调用 `board_write` 写明当前目标与实现路径，再调用写文件或 `bash` 工具。
- **无席位平等会话并行（`session_start` / `session_duplicate`）与差异化克隆（`agent_duplicate`）**：需要同一编码角色并行推进多项独立子任务时，直接调用 `session_start(agent="coder", station="...")` 开启平等新会话（或用 `session_duplicate` 分叉既有上下文）即可；当需要绑定不同模型连接或不同配置的第二编码预设（如 `coder-alt`）时，通过 `agent_duplicate(source="coder", name="coder-alt", ...)` 秒级克隆预设。
- **事件级 `checkpoint` 等待与流式心跳**：编码往往涉及密集的 `read / edit / bash` 工具调用与深度思考；主控以 `session_read(wait_ms=25000)`（默认 `wait_until="checkpoint"`）首探后，在长编码轮次按阶段拉长 `wait_ms`（`60000 → 120000 → 240000` ms，单次上限 240 秒），期间模型流式 token 与 `thinking` 流式增量持续刷新 `turn_progress.last_output_age_ms`，且在写看板、发 `cue`、每 3 步工具或报错时 `< 1 s` 即时提前唤醒主控。

---

## ③ 身份与权限配置细节

- **系统提示（[`APPEND_SYSTEM.md`](./APPEND_SYSTEM.md)）的三条硬约束**：
  1. **首步写看板且 `PLAN.md` 严格只读**：每轮开工先用 `board_write` 写明做法，严格按照 `<master_board>` 指定的定稿 `PLAN.md`（及 `User mandates`）实现生产代码，绝不擅自修改计划文档；
  2. **遇设计硬阻塞立即写看板停手**：当发现 `PLAN.md` 缺失关键接口契约或与现有代码存在矛盾时，不硬猜、不私改公共契约，而是在自己看板（`board_write`）写清卡点、涉及文件与可选方案（可 `cue` `planner`），并立即结束本轮交回主控裁决；
  3. **收尾必附自检结论并 `cue` 下游**：收尾时在看板附上改动文件清单与类型检查（如 `tsc --noEmit`）结果，并调用 `cue` 唤醒下游测试（如 `tester`）或 `reviewer`。
- **工具与推理配置（[`settings.json`](./settings.json) + [`mcp.json`](./mcp.json)）**：
  - `defaultThinkingLevel: "high"`：保障复杂算法与边界逻辑实现的严密性；
  - `defaultTools: ["read", "write", "edit", "bash", "grep", "find", "ls"]`：开放全套文件读写与终端命令执行能力；
  - `jaxonSessionSwitch: "eager"`：同一特性/版本内跨轮返工直接续用（命中热缓存），切换新特性或新版本时换开干净会话；
  - 挂载 `@upstash/context7-mcp`（[`mcp.json`](./mcp.json)）：编码时随时核对第三方 SDK 与框架 API 签名。

---

## ④ 落地与选模注意事项

1. **模型选配建议**：`coder` 非常适合绑定代码实现与数理分析能力强的模型（包括 Claude Sonnet/Opus、GPT 6 及以上编码模型、DeepSeek 等）。根据作者实测经验，GPT 6 及以上模型在专注承担代码实现与数理分析工作时表现出色（请谨慎将其用于其他工作，尤其不要让它担任主控 Agent）。
2. **并行编码时的文件边界纪律**：当多名编码员（如 `coder` 与 `coder-alt`）在同一工作区并行时，务必遵循 `<master_board>` 划定的正交文件集合，不触碰对方负责的文件；若需完全独立的构建环境，可在 `session_start` 时为不同编码会话传入各自的 `git worktree` 路径作为 `workspace`。
