# 端到端实战轨迹详解 (Workflows)

本目录收录了主控 Agent（如 Claude Code、Codex 或 OpenCode）通过 MCP 协议驱动 **JaXon Agents** 协作站的端到端真实调用轨迹（含完整请求与响应 `structuredContent`）。

| 轨迹文件 | 核心场景 | 涉及团队角色 | 关键状态机与机制 |
|---|---|---|---|
| [`01-dev-loop-e2e.md`](./01-dev-loop-e2e.md) | **有环研发全流程（含两次真实回环）**：<br>冷启动 → 规划定稿 → 编码遇接口硬阻塞退回规划 → 编码完成 → 评审发现边界缺陷退回编码 → 复评通过关闭 | `master` + `planner` · `coder` · `reviewer` | • `station_context(reason="cold_start")` 单次送达<br>• `<master_board>` 与 `<your_board>` 自动注入<br>• `session_send` 跨轮会话复用<br>• `wait_ms` 自适应长轮询与提前返回 |
| [`02-human-auth-and-roster-switch.md`](./02-human-auth-and-roster-switch.md) | **凭据门禁恢复与运行中动态换阵**：<br>场景 A：缺凭据触发 `NEEDS_HUMAN_AUTH` → 人类配好后 `resume` 原参续做；<br>场景 B：激活期 `agent_duplicate` + `station_update` 排队增减员 → 收尾后原子“一波切入” | `master` + `planner` · `coder` · `coder-alt` · `reviewer` → `docs-specialist` | • `NEEDS_HUMAN_AUTH` 显式阻塞与 `resume` 载荷<br>• `agent_duplicate` 连接继承与秒级就绪<br>• `station_pending`（`busy_turn` / `must_close_to_leave`）<br>• `station_context(reason="revised")` 原子切入 |

---

## 阅读指南：从轨迹看懂三级协同逻辑

在阅读以下两条轨迹时，建议重点观察三个层面：
1. **① 为什么任务演进需要这样的团队与流转结构**：为什么遇到接口缺失时不能让 `coder` 硬写，而必须退回 `planner`？为什么任务后期需要引入专职 `docs-specialist` 并让已完成评审的 `reviewer` 退场？
2. **② 为什么 JaXon 的工具契约能零摩擦承载这些流转**：为什么主控的每一次 `prompt` 都只有短短一两句话，却能让全体成员精准对齐长篇计划与阻塞细节？（因为看板自动注入 + 会话持久复用）；为什么运行中改名单不会打乱正在写代码的会话？（因为 `station_pending` 排队与“一波切入”状态机）。
3. **③ 每个成员如何按自身身份与权限配置行动**：观察 `coder` 如何遵守“`PLAN.md` 只读”纪律主动停手汇报、观察 `reviewer` 如何在只读权限下给出精确到行号的「实现问题」结论、观察新克隆的 `docs-specialist` 如何直接继承连接就绪状态。
