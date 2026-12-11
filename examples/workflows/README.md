# 端到端实战轨迹详解 (Workflows)

本目录收录了主控 Agent（如 Claude Code、Codex 或 OpenCode）通过 MCP 协议驱动 **JaXon Agents** 协作站的端到端真实调用轨迹（含完整请求与响应 `structuredContent`）。

| 轨迹文件 | 核心场景 | 涉及团队角色 | 关键状态机与机制 |
|---|---|---|---|
| [`01-dev-loop-e2e.md`](./01-dev-loop-e2e.md) | **有环研发全流程（含两次真实回环）**：<br>冷启动 → 规划定稿 → 编码遇接口硬阻塞退回规划 → 编码完成并发 `cue` 唤醒 `tester` 隔离测试 → `reviewer` 评审发现边界缺陷退回编码 → 复测复评通过关闭 | `master` + `planner` · `coder` · `tester` · `reviewer` | • `promise(station)` 授权与 `station_context(reason="cold_start")` 单次送达<br>• 结构化派单（`prompt / refs / user_mandates`）<br>• 成员内置本能（首步写会话看板 + 显式 `ses_...` / `[NEW:...]` `cue` 直连）<br>• `checkpoint` 事件级等待与按阶段拉长（首探 `20–30s` 如 `25s` → `60s → 120s → 240s`）+ `activity_summary` |
| [`02-human-auth-and-roster-switch.md`](./02-human-auth-and-roster-switch.md) | **凭据门禁恢复与运行中动态换阵**：<br>场景 A：缺凭据触发 `NEEDS_HUMAN_AUTH` → 人类配好后 `resume` 原参续做；<br>场景 B：激活期 `agent_duplicate` + `station_update` 排队增减员 → 收尾后原子“一波切入” | `master` + `planner` · `coder` · `coder-alt` · `reviewer` → `docs-specialist` | • `NEEDS_HUMAN_AUTH` 显式阻塞与 `resume` 载荷<br>• `agent_duplicate` 连接与 `session_switch` 继承及秒级就绪<br>• `station_pending`（`busy_turn` / `must_close_to_leave`）<br>• `station_context(reason="revised")` 原子切入 |

---

## 阅读指南：从轨迹看懂四层协同逻辑

在阅读以下两条轨迹时，建议重点观察四个层面：
1. **① 任务演进决定角色拆分与回环流转**：遇到接口缺失时 `coder` 不硬写而退回 `planner`；任务后期按需克隆专职 `docs-specialist` 并让已完成评审的 `reviewer` 退场。
2. **② 结构化派单与自动看板注入消除上下文搬运**：主控的每一次派单都只传简短的 `prompt`、`refs`（以及人类亲口指定的 `user_mandates`），由守护进程按宿主通道边界自动供给 `<master_board>` 与 `<your_board:<session_id>>`，并通过成员内置协作本能（开工首步更会话看板、主动发显式 `cue` 直连同事）自组织推进。
3. **③ 事件级 `checkpoint` 检查点等待与按阶段拉长**：主控以 `wait_ms: 25000`（默认 `wait_until: "checkpoint"`）做首探，成员首步更新看板即 `< 1 s` 提前唤醒主控；确认方向无误或长步骤 `timeout`（`turn_progress.last_output_age_ms` 随流式输出与 `thinking` 增量持续刷新）后按阶段果断拉长 `wait_ms`（`60000 → 120000 → 240000` ms）。
4. **④ 每个角色严守自身身份与权限边界**：观察 `coder` 遵守“`PLAN.md` 只读”纪律主动停手汇报、观察 `reviewer` 在纯只读权限下给出精确到行号的「实现问题」结论、观察新克隆的 `docs-specialist` 直接继承连接就绪状态。
