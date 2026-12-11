# `dev-loop` 协作站示例：规划 ⇄ 编码 ⇄ 测试 ⇄ 交叉评审的有环研发流程

> 所属分类：[`examples/stations/`](../README.md) · 同目录文件：[`DESCRIPTION`](./DESCRIPTION) · [`STATION.md`](./STATION.md) · [`station.json`](./station.json) · 主 README 正文典型示例

---

## ① 任务需求决定团队拓扑：规划、编码、隔离测试与只读评审四权分立

在真实工程中，包含架构设计、跨文件实现与正确性验证的研发任务具有三个显著特征：
1. **计划在接触代码后会浮现新情况**：编码推进到深水区时，常会发现既有接口缺少必要参数或存在隐藏边界。如果让同一个单智能体会话包揽「定计划 + 写代码」，模型遇到阻碍时往往会顺手篡改甚至降低原定计划的验收标准。
2. **写代码与写验收测试混在一起容易自锁**：如果 `coder` 同时负责编写并跑通所有验收测试，在失败时很容易反复放宽断言或在局部细节里打转自锁；拆出只读生产代码的 `tester` 在隔离环境独立验证，才能给出客观可复现的验收信号。
3. **实现者难以跳出自身思维定势**：刚写完代码的上下文已被具体实现逻辑填满，自己审自己极易放过边界遗漏与契约偏差。

因此，`dev-loop` 采用 **`master`（主控）+ `planner`（规划与定稿）+ `coder` / `coder-alt`（生产编码与并行/替补）+ `tester`（隔离测试执行与验收）+ `reviewer`（只读独立评审）** 的角色结构：将「定方案」「写代码」「跑验收」「挑毛病」拆成职责边界互不重叠的独立角色，并支持多开平等会话或启用 `coder-alt` 应对并行拆分。

---

## ② JaXon 核心机制支撑动态回环与自组织对接

- **无预画 DAG，天然支持多向动态回环**：真实研发不是单向死流水线——`coder` 遇到接口设计硬阻塞可写看板停手退回 `planner` 改方案；`tester` 跑出实现或契约问题按归属退回 `coder` 或 `planner`；`reviewer` 抓出代码 Bug 退回 `coder` 修实现，抓出设计缺陷则退回 `planner`；若是无伤大雅的细枝末节，`master` 可直接在看板拍板放行。
- **看板每轮自动供给 + 成员内置三项协作本能**：系统在具备可信系统通道的宿主（`Pi`）上自动把 Station 规则、`<master_board>`、`<your_board:<session_id>>` 与固定协作协议送达成员。成员开工首步先调用 `board_write` 写明做法，完工或需对齐时先写会话看板再主动发 `cue`（传入显式 `session_id` 或 `[NEW:<角色>]<工作目录>`）直接唤醒/切入同事；主控派单只需在 `prompt` 中传达目标与必要可观察条件，配合引用（`refs`）并原样转达人类亲口指令（`user_mandates`）。
- **无席位平等会话与跨轮热缓存复用**：回环返工时，主控通过 `session_send` 直接复用原有的 `planner`、`coder`、`tester` 或 `reviewer` 会话，完整保留此前上下文记忆并充分命中提示缓存（Prompt Cache）。

---

## ③ 角色身份与权限边界配置

| 角色名称 | 对应预设参考与换用档位 | 工具权限配置 | 身份设计与边界理由 |
|---|---|---|---|
| **`planner`** | [`examples/agents/planner/`](../../agents/planner/)<br>`session_switch: "balanced"` | 全读写 + `context7` MCP，`thinking: "high"` | 专职调研代码库、起草与维护 `PLAN.md`。回环时通过 `board_read` 读取阻塞方或评审方的看板，精准补齐接口契约与验收条件。 |
| **`coder` / `coder-alt`** | [`examples/agents/coder/`](../../agents/coder/)<br>`session_switch: "eager"`<br>（同配置并行直接多开 `session_start`；需不同连接/配置时用 `agent_duplicate` 克隆 `coder-alt`） | 全读写 + `bash` + `context7` MCP，`thinking: "high"` | 专职按定稿 `PLAN.md` 实现生产代码（不同时编写验收测试以避免自锁）。**硬边界：对 `PLAN.md` 保持严格只读**；遇到计划缺失或矛盾时立即在自己看板写清卡点与可选方案并停手；收尾前跑 `tsc --noEmit` 等轻量检查并发 `cue` 唤醒 `tester`。适合绑定代码实现与数理分析能力强的模型。 |
| **`tester`** | [`examples/agents/tester/`](../../agents/tester/)<br>`session_switch: "eager"` | 隔离目录读写 + `bash` + 只读主仓代码，`thinking: "high"` | **对主仓生产代码与 `PLAN.md` 严格只读**，只在指定隔离目录编写并运行构建与功能/回归测试；在看板写明被测版本摘要、实测命令与逐项结论，通过后 `cue` `reviewer`，失败则按归属退回 `coder` 或 `planner`。 |
| **`reviewer`** | [`examples/agents/reviewer/`](../../agents/reviewer/)<br>`session_switch: "strictly_eager"` | **纯只读**（`read, grep, find, ls`），`thinking: "high"` | **从工具层物理剥离一切写权限与 `bash`**，杜绝评审员顺手改乱工作区。结合 `PLAN.md` 与 `coder` / `tester` 看板「抓大放小」独立把关，逐项给出「同意 / 不同意」，不同意时必须指明文件行号并区分「方案问题 vs 实现问题」。建议绑定与 `coder` 不同模型家族的模型以消除同源盲区。 |

---

## ④ 落地步骤与实战纪律

1. **在 `master` 看板锁定定稿路径与摘要**：`planner` 交稿后，主控应先核对方案并在 `master` 看板写明定稿 `PLAN.md` 的路径（及 `sha256`），作为编码与评审共同对齐的基准。
2. **明确区分「方案问题」与「实现问题」**：在 [`STATION.md`](./STATION.md) 的「异常处理与回环准则」中，凡属 `PLAN.md` 本身的设计缺陷必须退回 `planner`，切勿直接打回给 `coder` 导致死循环；同时设置**同一问题最多回环两轮**的熔断上限。
3. **事件级检查点等待与按阶段拉长（首探 `20–30s` 如 `25s` → `60s → 120s → 240s`）**：主控用 `session_read(session_id, after=cursor, wait_ms=25000)`（默认 `wait_until="checkpoint"`，单次上限 `240000` ms）做首探把控；一旦成员已更新看板且方向确认，或长步骤 `timeout` 返回且 `turn_progress.last_output_age_ms`（含 `thinking` 流式心跳）显示仍在健康推进，下一次 `wait_ms` 应按阶段果断拉长（`60000 → 120000 → 240000` ms），依靠 `checkpoint` 事件在 `< 1 s` 内即时提前唤醒。
4. **完整实战调用轨迹**：参见 [`examples/workflows/01-dev-loop-e2e.md`](../../workflows/01-dev-loop-e2e.md)。
