# `dev-loop` 协作站示例：规划 ⇄ 编码 ⇄ 交叉评审的有环研发流程

> 所属分类：[`examples/stations/`](../README.md) · 同目录文件：[`DESCRIPTION`](./DESCRIPTION) · [`STATION.md`](./STATION.md) · [`station.json`](./station.json)

---

## ① 为什么这个任务需求对应的团队结构是这样？

在真实工程中，包含架构设计、跨文件实现与正确性验证的研发任务具有两个显著特征：
1. **计划在接触代码后会浮现新情况**：编码推进到深水区时，常会发现既有接口缺少必要参数或存在隐藏边界。如果让同一个单智能体会话包揽「定计划 + 写代码」，模型遇到阻碍时往往会顺手篡改甚至降低原定计划的验收标准。
2. **实现者难以跳出自身思维定势**：刚写完代码的上下文已被具体实现逻辑填满，自己审自己极易放过边界遗漏与契约偏差。

因此，`dev-loop` 采用 **`master`（主控）+ `planner`（规划与定稿）+ `coder` / `coder-alt`（生产编码与替补/并行）+ `reviewer`（只读独立评审）** 的四席位结构：将「定方案」「写代码」「挑毛病」拆成职责边界互不重叠的独立角色，并预留 `coder-alt` 应对突发并行拆分或替补攻坚。

---

## ② 为什么用 JaXon 能良好实现？

- **无预画 DAG，天然支持多向动态回环**：真实研发不是单向流水线——`coder` 遇到接口设计硬阻塞需要退回 `planner` 改方案；`reviewer` 抓出代码 Bug 需要退回 `coder` 修实现，抓出设计缺陷则需要退回 `planner`；若是无伤大雅的细枝末节，`master` 可直接在看板拍板放行。JaXon 不锁定状态转移箭头，由 `master` 根据看板上的新认识实时裁决下一步。
- **看板每轮自动注入（零上下文搬运）**：系统在每个成员每轮启动时自动把 Station 规则、`<master_board>` 和 `<your_board>` 全文注入 `system`。主控派单只需传达目标与看板引用，无需把长篇 `PLAN.md` 或评审报告反复粘贴进提示词。
- **持久会话跨轮复用**：回环返工时，主控通过 `session_send` 直接复用原有的 `planner`、`coder` 或 `reviewer` 会话，完整保留此前探索代码库的上下文记忆并充分命中提示缓存（Prompt Cache）。

---

## ③ 为什么每个成员是这样设计的身份与配置？

| 成员席位 | 对应预设参考 | 工具权限配置 | 身份设计与边界理由 |
|---|---|---|---|
| **`planner`** | [`examples/agents/planner/`](../../agents/planner/) | 全读写 + `context7` MCP，`thinking: "high"` | 专职调研代码库、起草与维护 `PLAN.md`。回环时通过 `board_read` 读取阻塞方或评审方的看板，精准补齐接口契约与验收条件。 |
| **`coder` / `coder-alt`** | [`examples/agents/coder/`](../../agents/coder/)（同配置并行直接多开 `session_start`；需不同配置/连接时用 `agent_duplicate` 克隆 `coder-alt`） | 全读写 + `bash` + `context7` MCP，`thinking: "high"` | 专职按定稿 `PLAN.md` 实现生产代码。**硬边界：对 `PLAN.md` 保持严格只读**；遇到计划缺失或矛盾时立即在自己看板写清卡点与可选方案并停手，交回主控裁决；收尾前跑 `tsc --noEmit` 等轻量检查。适合绑定代码实现与数理分析能力强的模型。 |
| **`reviewer`** | [`examples/agents/reviewer/`](../../agents/reviewer/) | **纯只读**（`read, grep, find, ls`），`thinking: "high"` | **从工具层剥离一切写权限与 `bash`**，杜绝评审员顺手改乱工作区。身份指令要求「抓大放小」，逐项给出「同意 / 不同意」，不同意时必须指明文件行号并区分「方案问题 vs 实现问题」。建议绑定与 `coder` 不同模型家族的模型以消除同源盲区。 |

---

## ④ 具体怎么设计、有什么值得注意？

1. **在 `master` 看板锁定定稿路径与摘要**：`planner` 交稿后，主控应先核对方案并在 `master` 看板写明定稿 `PLAN.md` 的路径（及 `sha256`），作为编码与评审共同对齐的唯一基准。
2. **明确区分「方案问题」与「实现问题」**：在 [`STATION.md`](./STATION.md) 的「异常处理与回环准则」中，凡属 `PLAN.md` 本身的设计缺陷必须退回 `planner`，切勿直接打回给 `coder` 导致死循环；同时设置**同一问题最多回环两轮**的熔断上限。
3. **遵循自然等待直觉**：主控等待子智能体时，只要 `turn_progress` 显示对方仍在持续调用工具（`read / grep / edit / write / bash`），下一次 `wait_ms` 应果断往长拉（`60s → 120s → 240s`）；成员中途调用 `board_write` 更新阶段进展并非收尾信号，需结合写入内容与后续动作判断。
4. **完整实战调用轨迹**：参见 [`examples/workflows/01-dev-loop-e2e.md`](../../workflows/01-dev-loop-e2e.md)。
