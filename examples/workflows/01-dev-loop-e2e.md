# 实战轨迹 01：`dev-loop` 有环研发全流程（含冷启动、编码硬阻塞回环与评审返工）

> 所属分类：[`examples/workflows/`](./README.md) · 对应协作站：[`examples/stations/dev-loop/`](../stations/dev-loop/)

本轨迹展示主控 Agent（MCP 客户端，如 Claude Code、Codex 或 OpenCode）如何在 `dev-loop` Station 中完成一次包含**两次真实回环**（编码发现计划硬阻塞退回 `planner`、评审发现实现缺陷退回 `coder`）的完整研发闭环。

---

## 设计解析：从需求到轨迹的三级逻辑

### ① 为什么这个任务需求对应的团队结构是这样？
本任务要求在既有 `src/ratelimit/` 模块中新增滑动窗口限流器并保持向后兼容。这类需求在接触真实代码时极易暴露出**预先未知的接口约束**（如本例中现有 `LimiterStore.increment()` 接口缺少上一窗口计数支持），在实现代码里也容易出现**数值边界疏漏**（如 `windowMs <= 0` 除零）。
- 若由单智能体包揽，模型遇到接口不足时常会擅自破坏向后兼容或降低验收标准；
- 拆分为 **`master`（主控裁决）+ `planner`（定接口与改方案）+ `coder`（按定稿写代码）+ `reviewer`（只读审边界）** 后，方案变更归 `planner`、代码落地归 `coder`、独立挑刺归 `reviewer`，职责清晰且形成闭环制约。

### ② 为什么用 JaXon 能良好实现？
1. **零上下文搬运（自动看板注入）**：主控在整个轨迹中从不在 `prompt` 里粘贴 `PLAN.md` 全文、阻塞报告或评审意见——因为所有成员每轮 `system` 已自动注入共享 Station 描述、`<master_board>` 与 `<your_board>`，跨成员信息只需按需调一次 `board_read`。
2. **冷启动描述单次送达（`cold_start`）**：首次针对未激活 Station 的成功调用（本例 Step 1.2 的 `board_clear`）自动附带完整 `station_context(reason="cold_start")`，后续激活期内不再重复返回，节省主控上下文开销。
3. **持久会话复用与 `thinking` 剥离**：回环时通过 `session_send` 直接复用原有的 `ses_01plan` 和 `ses_example_coder` 会话（保留完整代码库记忆与提示缓存）；同时 `session_read` 默认自动剔除庞大的 `thinking` 块（计入 `thinking_omitted`），保护主控上下文不被推理过程淹没。
4. **自适应长轮询（`wait_ms`）**：`wait_ms` 不设上限，轮次一旦结束即毫秒级提前返回（如 Step 2 传 `120000ms`，48 秒定稿即刻返回）；子 Agent 仍在深水区调用工具时果断拉长 `wait_ms`。

### ③ 为什么每个成员在轨迹中这样行动（身份与配置映射）？
- **`planner`（`ses_01plan`）**：拥有读写工具与高推理配置，首轮调研代码并写出 `PLAN.md`；在 Step 3 回环中读取 `coder` 看板的阻塞报告，精准修订 `PLAN.md` 第 2.2 节。
- **`coder`（`ses_example_coder`）**：系统提示严令**保持 `PLAN.md` 只读**。因此在 Step 3 发现 `LimiterStore` 接口不足时，它没有擅自篡改 `PLAN.md`，而是立即在看板写明卡点与两个可选方案并主动停手，交由 `master` 裁决。
- **`reviewer`（`ses_03rev`）**：仅配备 `["read", "grep", "find", "ls"]` 只读工具，无法直接修改代码；在 Step 4 中精准指出 `src/ratelimit/sliding-window.ts:42` 的除零漏洞，并明确标注为**「实现问题」**，使 `master` 能够直接将问题派回 `coder` 而非误退给 `planner`。

### ④ 具体怎么设计编排、有什么值得注意？
- **定稿哈希锁定**：`master` 在 Step 2 定稿及 Step 3 修订定稿后，均在 `master` 看板写入 `PLAN.md` 的 `sha256`，防止计划版本混淆。
- **深水区等待切忌越等越短**：如 Step 3 所示，当 `session_read` 超时返回且 `turn_progress.last_tool` 仍为 `"edit"` 时，说明 `coder` 正在密集改代码，下一次 `wait_ms` 必须果断拉长（`60000 → 120000`）。
- **收尾及时关闭会话**：全部验收通过后，依次调用 `session_close` 关闭各成员会话并回收 `total_usage`，让 Station 干净退出激活期。

---

## Step 1：查找 Station 并初始化 `master` 看板（触发冷启动描述送达）

主控首先通过 `station_search` 确认目标 Station，随后清理旧看板并写入本任务的 `master` 看板。由于此时 `dev-loop` 尚未激活，第一次成功调用会强行附带完整 `station_context`。

### 1.1 `station_search`
```json
// Request: station_search
{ "query": "dev-loop" }

// Response (structuredContent)
{
  "stations": [
    {
      "station_id": "stn_3c1d...",
      "name": "dev-loop",
      "description": "规划 → 编码 → 交叉评审的有环研发流程",
      "agents": ["planner", "coder", "coder-alt", "reviewer"],
      "revision": "rev_0001",
      "active": false,
      "active_members": [],
      "has_pending": false
    }
  ]
}
```

### 1.2 `board_clear` + `board_write`（首次调用带回 `station_context`）
```json
// Request: board_clear
{
  "station": "dev-loop",
  "client_request_id": "req_init_clear_01"
}

// Response (structuredContent) — 此时 dev-loop 未激活，标记为 cold，首次成功调用自动附带 station_context！
{
  "cleared": ["master", "planner", "coder", "coder-alt", "reviewer"],
  "skipped": [],
  "station_context": {
    "station_id": "stn_3c1d...",
    "name": "dev-loop",
    "revision": "rev_0001",
    "reason": "cold_start",
    "description": "<station id=\"stn_3c1d...\" name=\"dev-loop\" revision=\"rev_0001\">\n规划 → 编码 → 交叉评审的有环研发流程\n...(STATION.md 全文)...\n## Members\n- planner — 架构规划与定稿\n- coder — 生产代码实现\n- coder-alt — 第二路编码\n- reviewer — 独立交叉评审\n- master — 主控 Agent（看板 master 为公共任务说明区）\n## Boards\nRead boards with board_read. Members may update only their own boards with board_write.\nKeep conclusions and file references on boards, not transcripts or thinking. Boards never trigger actions.\n</station>"
  }
}
```

主控阅读完 `station_context.description` 中的协作规则后，派单前先写好 `master` 看板：
```json
// Request: board_write
{
  "station": "dev-loop",
  "content": "# 任务：为速率限制器模块增加滑动窗口算法 (task_201)\n\n- **工作区**：`/path/to/app`\n- **目标**：在 `src/ratelimit/` 下设计并实现滑动窗口限流器，保持现有令牌桶接口向后兼容。\n- **验收条件**：\n  1. 产出定稿 `/path/to/app/PLAN.md`；\n  2. 完成 `src/ratelimit/sliding-window.ts` 并通过 `tsc --noEmit`；\n  3. 通过 `reviewer` 独立交叉评审。\n- **本任务计量预算上限**：US$ 3.00",
  "expected_version": 0,
  "client_request_id": "req_master_v1"
}

// Response (structuredContent) — 冷启动已送达过，不再重复附带 station_context
{
  "owner": "master",
  "version": 1
}
```

---

## Step 2：派发 `planner` 起草计划，自适应长轮询等待并定稿

```json
// Request: session_start
{
  "agent": "planner",
  "station": "dev-loop",
  "workspace": "/path/to/app",
  "task_id": "task_201",
  "prompt": "请按 master 看板的要求调研代码库并编写 /path/to/app/PLAN.md，完成后更新你的看板。",
  "client_request_id": "req_start_plan_01"
}

// Response
{
  "session_id": "ses_01plan",
  "turn_id": "turn_1",
  "task_id": "task_201",
  "workspace": "/path/to/app",
  "preset_revision": "rev_0005",
  "status": "running",
  "leaf_id": "leaf_01",
  "station": {
    "station_id": "stn_3c1d...",
    "name": "dev-loop",
    "revision": "rev_0001"
  }
}
```

规划是串行前置步骤，主控当前无其他并行工作，发起 `session_read(wait_ms=120000)`。`planner` 在第 48 秒完成并结束轮次，服务端立即提前返回：
```json
// Request: session_read
{
  "session_id": "ses_01plan",
  "wait_ms": 120000,
  "wait_until": "turn_end"
}

// Response — 轮次在 48.3 秒定稿，立即提前返回（不傻等满 120 秒）
{
  "status": "idle",
  "turn_id": "turn_1",
  "last_turn_outcome": "completed",
  "leaf_id": "leaf_08",
  "pending_request": null,
  "history": [
    // 仅含 text / toolCall / toolResult，所有 thinking 块已被剔除并通过 thinking_omitted 计数
    { "id": "msg_02", "role": "assistant", "thinking_omitted": 1, "content": [{ "type": "toolCall", "name": "write", "arguments": { "path": "PLAN.md" } }] },
    { "id": "msg_04", "role": "assistant", "thinking_omitted": 1, "content": [{ "type": "toolCall", "name": "board_write", "arguments": { "content": "..." } }] }
  ],
  "return_reason": "turn_end",
  "waited_ms": 48310,
  "turn_progress": null,
  "cursor": "cur_plan_01"
}
```

主控读取 `planner` 看板并核对 `/path/to/app/PLAN.md` 后，在 `master` 看板写入定稿路径与 `sha256`：
```json
// Request: board_read
{ "station": "dev-loop", "owner": "planner" }

// Request: board_write
{
  "station": "dev-loop",
  "content": "# 任务：为速率限制器模块增加滑动窗口算法 (task_201)\n\n- **定稿计划**：`/path/to/app/PLAN.md`（`sha256: 8f3a9b2c...`，编码期间保持只读）\n- **当前阶段**：定稿已锁定，派发 `coder` 编码实现。",
  "expected_version": 1,
  "client_request_id": "req_master_v2"
}
```

---

## Step 3：派发 `coder` 编码 → 遇到计划硬阻塞 → 回环一（退回 `planner` 修订）

```json
// Request: session_start
{
  "agent": "coder",
  "station": "dev-loop",
  "workspace": "/path/to/app",
  "task_id": "task_201",
  "prompt": "请按 master 看板中锁定的 PLAN.md 实现滑动窗口限流器，完成后更新你的看板。",
  "client_request_id": "req_start_code_01"
}
// -> 返回 { "session_id": "ses_example_coder", "turn_id": "turn_1", "status": "running", ... }
```

主控等待 `coder`，随后读取 `coder` 看板，发现编码成员报告了**计划硬阻塞**并主动停止了本轮（未篡改 `PLAN.md`）：
```json
// Request: board_read
{ "station": "dev-loop", "owner": "coder" }

// Response
{
  "board": {
    "owner": "coder",
    "version": 1,
    "content": "## 状态：计划硬阻塞（已停手，PLAN.md 未修改）\n- **卡点**：`PLAN.md` 第 2.2 节要求 `SlidingWindowLimiter` 实现 `LimiterStore` 接口，但现有 `src/ratelimit/types.ts` 的 `LimiterStore.increment()` 只返回当前桶计数，缺少滑动窗口必需的上一窗口计数或原子时间戳查询方法。\n- **可选方案**：\n  1. 在 `LimiterStore` 新增可选方法 `getWindowCounts(key, windowMs)`；\n  2. 允许 `SlidingWindowLimiter` 接收专用的 `SlidingStore` 接口。",
    "updated_by": { "kind": "member", "session_id": "ses_example_coder" }
  }
}
```

**主控动态裁决（回环一）**：该阻塞涉及跨模块接口设计，更新 `master` 看板并通过 `session_send` 复用原有的 `ses_01plan` 会话让 `planner` 修订计划（充分利用提示缓存！）：
```json
// Request: board_write
{
  "station": "dev-loop",
  "content": "# 任务：为速率限制器模块增加滑动窗口算法 (task_201)\n\n- **当前裁决**：采纳 `coder` 看板方案 1（在 `LimiterStore` 扩展 `getWindowCounts`），交回 `planner` 修订 `PLAN.md` 第 2.2 节。",
  "expected_version": 2,
  "client_request_id": "req_master_v3"
}

// Request: session_send (复用 ses_01plan)
{
  "session_id": "ses_01plan",
  "prompt": "请阅读 coder 看板上的硬阻塞报告与 master 看板的裁决，修订 PLAN.md 第 2.2 节并更新你的看板。",
  "client_request_id": "req_send_plan_02"
}
```

待 `planner` 修订完成，主控在 `master` 看板更新新定稿 `sha256`，再通过 `session_send` 唤醒原编码会话 `ses_example_coder` 继续实现：
```json
// Request: board_write
{
  "station": "dev-loop",
  "content": "# 任务：为速率限制器模块增加滑动窗口算法 (task_201)\n\n- **定稿计划（v2）**：`/path/to/app/PLAN.md`（`sha256: d41e7c09...`）\n- **当前阶段**：接口契约已补齐，`coder` 继续完成实现。",
  "expected_version": 3,
  "client_request_id": "req_master_v4"
}

// Request: session_send (复用 ses_example_coder)
{
  "session_id": "ses_example_coder",
  "prompt": "PLAN.md 已按方案 1 更新定稿（见 master 看板与 planner 看板），请继续完成实现与类型检查。",
  "client_request_id": "req_send_code_02"
}
```

### 自然等待直觉演示：深水区拉长 `wait_ms`
主控首次调用 `session_read(session_id="ses_example_coder", after="cursor_coder_01", wait_ms=60000)` 后收到 `return_reason: "timeout"`，同时看到 `turn_progress` 显示 `last_tool: "edit"` 且没有收尾迹象：
```json
// 第一次等待超时返回摘要
{
  "status": "running",
  "return_reason": "timeout",
  "waited_ms": 60004,
  "turn_progress": {
    "elapsed_ms": 60120,
    "assistant_messages": 4,
    "tool_calls": 6,
    "last_tool": "edit",
    "last_activity_ago_ms": 820
  },
  "cursor": "cur_sol_02"
}
```
遵循**自然等待直觉**，子 Agent 仍在深水区持续写代码，主控将下一次等待果断拉长至 `120000`（而不是缩短）：
```json
// Request: session_read
{
  "session_id": "ses_example_coder",
  "after": "cur_sol_02",
  "wait_ms": 120000
}
// -> 32 秒后提前返回 return_reason: "turn_end"，coder 看板已更新完成结论与 tsc --noEmit 通过记录。
```

---

## Step 4：派发 `reviewer` 独立交叉评审 → 回环二（修复边界缺陷） → 放行关闭

```json
// Request: session_start
{
  "agent": "reviewer",
  "station": "dev-loop",
  "workspace": "/path/to/app",
  "task_id": "task_201",
  "prompt": "请结合 master 看板定稿、coder 看板上的检查记录与实际代码进行独立交叉评审，结论写入你的看板。",
  "client_request_id": "req_start_rev_01"
}
```

`reviewer` 完成后，主控读取其看板，发现第 2 项为「不同意（实现问题：当 `windowMs <= 0` 时除零产生 `NaN`，位于 `src/ratelimit/sliding-window.ts:42`）」。

1. 主控通过 `session_send(session_id="ses_example_coder", prompt="请按 reviewer 看板第 2 项修复 sliding-window.ts:42 的非正窗口校验并更新看板。")` 派回 `coder`。
2. `coder` 修复后，主控通过 `session_send(session_id="ses_03rev", prompt="coder 已修复第 2 项并更新看板，请复评。")` 派回 `reviewer`。
3. `reviewer` 看板更新为 **「全部同意」**。
4. 主控验收无误，依次调用 `session_close` 关闭 `ses_01plan`、`ses_example_coder`、`ses_03rev`，汇总 `total_usage` 并向人类交付。最后一个成员会话关闭后，`dev-loop` 自动退出激活期。
