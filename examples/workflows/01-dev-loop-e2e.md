# 实战轨迹 01：`dev-loop` 有环研发全流程（含冷启动、内置本能 `cue` 直连、编码阻塞回环与评审返工）

> 所属分类：[`examples/workflows/`](./README.md) · 对应协作站：[`examples/stations/dev-loop/`](../stations/dev-loop/) · 主 README 正文典型示例配套完整轨迹

本轨迹展示主控 Agent（MCP 客户端，如 Claude Code、Codex 或 OpenCode）如何在 `dev-loop` Station 中完成一次包含**两次真实回环**（编码发现计划硬阻塞退回 `planner`、评审发现实现缺陷退回 `coder`）以及**成员内置三项协作本能（首步写看板 + 同级 `cue` 直连）**的完整研发闭环。

---

## 设计解析：从需求到轨迹的四层逻辑

### ① 任务需求决定团队拓扑：规划、编码、隔离测试与只读审查职责分离
本任务要求在既有 `src/ratelimit/` 模块中新增滑动窗口限流器并保持向后兼容。这类需求在接触真实代码时极易暴露出**预先未知的接口约束**（如本例中现有 `LimiterStore.increment()` 接口缺少上一窗口计数支持），在实现代码里也容易出现**数值边界疏漏**（如 `windowMs <= 0` 除零）。
- 若由单智能体包揽，模型遇到接口不足时常会擅自破坏向后兼容或降低验收标准，且编码兼任测试易在局部断言中自锁；
- 拆分为 **`master`（主控裁决）+ `planner`（定接口与改方案）+ `coder`（按定稿写代码）+ `tester`（隔离环境跑验收）+ `reviewer`（只读审边界）** 后，方案变更归 `planner`、代码落地归 `coder`、隔离验证归 `tester`、独立挑刺归 `reviewer`，职责清晰且形成闭环制约。

### ② JaXon 核心机制支撑零上下文搬运与事件级等待
1. **结构化目标派单（`prompt / refs / user_mandates`）+ `promise` 作用域授权**：主控先调用 `promise(station="dev-loop")` 读取当前站规与提示快照并取得一次性 `promise_key`（仅在受管工具 `promise_key` 参数回传，不复制或落盘）；整个轨迹中从不在 `prompt` 里粘贴 `PLAN.md` 全文或评审意见，而是在 `prompt` 中陈述期望达成的结果与必要可观察条件，通过 `refs` 指向看板或文件，并将人类用户亲口指定的约束原样放入 `user_mandates`。
2. **成员内置三项协作本能（首步 `board_write` + 显式目标 `cue` 直连）**：每个 `Pi` 成员收到任务后第一步先调用 `board_write` 更新自己的会话看板（确保 `JaXon's clerk` 生成活动图 `topic` 时读到最新看板）；`coder` 完工后直接调用 `cue(to=["ses_04test"])`（或按策略许可传 `[NEW:tester]<工作目录>`）唤醒测试，`tester` 跑完隔离测试后 `cue(to=["ses_03rev"])` 唤醒评审，无需主控居中传话。
3. **事件级 `checkpoint` 检查点等待与按阶段拉长（首探 `20–30s` 如 `25s` → `60s → 120s → 240s`）**：`session_read` 默认 `wait_until="checkpoint"`（单次上限 `MAX_WAIT_MS = 240000` ms），在成员写看板、发 `cue`、首次写文件、每 3 步工具、报错偏航或同站异动时 `< 1 s` 即时提前返回，并附带监控区间活动摘要 `activity_summary`；长思考或长编码期间，流式输出与 `thinking` 流式增量实时刷新 `turn_progress.last_output_age_ms`，主控确认方向后按阶段拉长 `wait_ms`。
4. **持久会话复用与 `thinking` 默认剥离**：回环时通过 `session_send` 直接复用原有的 `ses_01plan` 和 `ses_example_coder` 会话（命中热缓存）；`session_read` 默认剔除庞大的 `thinking` 正文（计入 `thinking_omitted`），保护主控上下文。

### ③ 角色身份与权限边界在轨迹中的体现
- **`planner`（`ses_01plan`，`session_switch: "balanced"`）**：首轮调研代码并写出 `PLAN.md`；在 Step 3 回环中读取 `coder` 看板的阻塞报告，精准修订 `PLAN.md` 第 2.2 节。
- **`coder`（`ses_example_coder`，`session_switch: "eager"`）**：系统提示严令**保持 `PLAN.md` 只读**且不兼任验收测试。因此在 Step 3 发现 `LimiterStore` 接口不足时，它没有擅自篡改 `PLAN.md`，而是在看板写明卡点与两个可选方案并停手交由 `master` 裁决。
- **`tester`（`ses_04test`，`session_switch: "eager"`）**：对主仓库生产代码与 `PLAN.md` 保持只读，只在 `/tmp` 隔离工作目录运行功能与边界测试并写回实测结论。
- **`reviewer`（`ses_03rev`，`session_switch: "strictly_eager"`）**：仅配备 `["read", "grep", "find", "ls"]` 只读工具，无法修改代码；在 Step 4 中结合 `coder` 与 `tester` 看板精准指出 `src/ratelimit/sliding-window.ts:42` 的除零漏洞，并明确标注为**「实现问题」**，使 `master` 直接将问题派回 `coder`。

### ④ 编排与实战注意事项
- **定稿哈希锁定**：`master` 在 Step 2 定稿及 Step 3 修订定稿后，均在 `master` 看板与 `refs` 中锁定 `PLAN.md`，防止计划版本混淆。
- **首探短切片 + 健康长步骤果断拉长**：首探使用 `wait_ms: 25000` 观察成员首步更新看板确认方向；当 `session_read` 因 `timeout` 返回且 `turn_progress.last_output_age_ms` 显示仍在健康流式输出或思考时，下一次 `wait_ms` 按阶段拉长（`60000 → 120000 → 240000`）。
- **收尾及时关闭会话**：全部验收通过后，依次调用 `session_close` 关闭各成员会话并回收 `total_usage`，让 Station 干净退出激活期。

---

## Step 1：查找 Station、获取 `promise_key` 并初始化 `master` 看板（触发冷启动描述送达）

主控首先通过 `station_search` 确认目标 Station，调用 `promise(station="dev-loop")` 读取当前站规与提示快照取得一次性 `promise_key`（以下以 `"<promise_key>"` 占位，实际仅在匹配受管调用参数中使用），随后清理旧看板并写入本任务的 `master` 看板。由于此时 `dev-loop` 尚未激活，第一次成功调用会自动附带完整 `station_context`。

### 1.1 `station_search` + `promise`
```json
// Request: station_search
{ "query": "dev-loop" }

// Response (structuredContent)
{
  "stations": [
    {
      "station_id": "stn_3c1d...",
      "name": "dev-loop",
      "description": "规划 → 编码 → 测试 → 交叉评审的有环研发流程",
      "agents": ["planner", "coder", "coder-alt", "reviewer", "tester"],
      "blocked_terms": [],
      "revision": "rev_0001",
      "active": false,
      "active_members": [],
      "has_pending": false
    }
  ]
}

// Request: promise (获取 dev-loop 作用域授权凭证)
{ "station": "dev-loop" }
// -> 返回 { scope: "stn_3c1d...", prompt, promise_block, issued_at, expires_at, prompt_revision }
```

### 1.2 `board_clear` + `board_write`（首次调用带回 `station_context`）
```json
// Request: board_clear
{
  "station": "dev-loop",
  "promise_key": "<promise_key>",
  "client_request_id": "req_init_clear_01"
}

// Response (structuredContent) — 此时 dev-loop 未激活，标记为 cold，首次成功调用自动附带 station_context
{
  "cleared": ["master", "planner", "coder", "coder-alt", "reviewer", "tester"],
  "skipped": [],
  "station_context": {
    "station_id": "stn_3c1d...",
    "name": "dev-loop",
    "revision": "rev_0001",
    "reason": "cold_start",
    "description": "规划 → 编码 → 测试 → 交叉评审的有环研发流程"
  }
}
```

主控阅读完 `promise.prompt` 中的 `STATION.md` 协作规则后，派单前先写好 `master` 看板：
```json
// Request: board_write
{
  "station": "dev-loop",
  "promise_key": "<promise_key>",
  "content": "# 任务：为速率限制器模块增加滑动窗口算法 (task_201)\n\n- **工作区**：`/path/to/app`\n- **目标**：在 `src/ratelimit/` 下设计并实现滑动窗口限流器，保持现有令牌桶接口向后兼容。\n- **交付标准**：\n  1. 产出定稿 `/path/to/app/PLAN.md`；\n  2. 完成 `src/ratelimit/sliding-window.ts` 并通过 `tsc --noEmit`；\n  3. 通过 `tester` 在 `/tmp` 隔离台架的功能与回归测试；\n  4. 通过 `reviewer` 独立交叉评审。",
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

## Step 2：派发 `planner` 起草计划（含 `user_mandates`、首探与按阶段拉长等待）

人类用户在聊天中特别交代了一句：“导出的类名必须叫 `SlidingWindowLimiter`”。主控将其原样放入 `user_mandates`，其余通过目标级 `prompt` 派发（在 `prompt` 中直接说明期望结果与必要可观察条件）：

```json
// Request: session_start
{
  "agent": "planner",
  "station": "dev-loop",
  "workspace": "/path/to/app",
  "task_id": "task_201",
  "prompt": "调研 src/ratelimit/ 现有接口并编写滑动窗口限流器实施计划 PLAN.md，保持现有令牌桶调用方式向后兼容，落盘计划并更新你的会话看板记录设计决策与路径。",
  "user_mandates": [
    "导出的类名必须叫 SlidingWindowLimiter"
  ],
  "promise_key": "<promise_key>",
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

主控先以 `wait_ms: 25000`（默认 `wait_until: "checkpoint"`）做**首探把控**。`planner` 按内置协作本能第一步调用 `board_write` 写明当前目标与调研做法，第 6.2 秒即触发 `checkpoint`（`board_update`）提前唤醒主控；主控确认方向无误后，将下一次等待拉长至 `120000` ms，`planner` 在第 42 秒定稿并立即提前返回：

```json
// Request: session_read（方向确认后拉长至 120000 ms）
{
  "session_id": "ses_01plan",
  "after": "cur_plan_01",
  "wait_ms": 120000
}

// Response — 轮次在 42.1 秒定稿，立即提前返回
{
  "status": "idle",
  "turn_id": "turn_1",
  "last_turn_outcome": "completed",
  "aborts": [],
  "leaf_id": "leaf_08",
  "pending_request": null,
  "history": [
    { "id": "msg_02", "role": "assistant", "thinking_omitted": 1, "content": [{ "type": "toolCall", "name": "write", "arguments": { "path": "PLAN.md" } }] },
    { "id": "msg_04", "role": "assistant", "thinking_omitted": 1, "content": [{ "type": "toolCall", "name": "board_write", "arguments": { "content": "..." } }] }
  ],
  "has_more_earlier": false,
  "return_reason": "turn_end",
  "waited_ms": 42110,
  "effective_wait_ms": 120000,
  "wait_clamped": false,
  "activity_summary": {
    "since": "2026-11-30T10:00:06.200Z",
    "since_kind": "last_poll",
    "until": "2026-11-30T10:00:48.310Z",
    "cues": { "sent": [], "received": [] },
    "user_segments": { "count": 0, "omitted": 0, "items": [] }
  },
  "turn_progress": null,
  "cursor": "cur_plan_02"
}
```

主控读取 `planner` 会话看板并核对 `/path/to/app/PLAN.md` 后，在 `master` 看板锁定定稿路径与 `sha256`：
```json
// Request: board_read (可传 session_id 读特定会话看板，或仅传 owner="planner" 读角色聚合看板)
{ "station": "dev-loop", "session_id": "ses_01plan" }

// Request: board_write
{
  "station": "dev-loop",
  "promise_key": "<promise_key>",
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
  "prompt": "按定稿 PLAN.md 实现 src/ratelimit/sliding-window.ts 并完成 tsc --noEmit 自检，完成后在你的会话看板记录改动文件清单与自检结果。",
  "refs": [
    { "file": "PLAN.md" },
    { "board": "planner/ses_01plan@2" }
  ],
  "promise_key": "<promise_key>",
  "client_request_id": "req_start_code_01"
}
// -> 返回 { "session_id": "ses_example_coder", "turn_id": "turn_1", "status": "running", ... }
```

主控等待 `coder`，随后读取 `coder` 会话看板，发现编码成员报告了**计划硬阻塞**并主动停止了本轮（严守纪律未篡改 `PLAN.md`）：
```json
// Request: board_read
{ "station": "dev-loop", "session_id": "ses_example_coder" }

// Response
{
  "board": {
    "session_id": "ses_example_coder",
    "owner": "coder",
    "status": "running",
    "version": 2,
    "content": "## 状态：计划硬阻塞（已停手，PLAN.md 未修改）\n- **卡点**：`PLAN.md` 要求 `SlidingWindowLimiter` 实现 `LimiterStore` 接口，但现有 `src/ratelimit/types.ts` 的 `LimiterStore.increment()` 只返回当前桶计数，缺少滑动窗口必需的上一窗口计数或原子时间戳查询方法。\n- **可选方案**：\n  1. 在 `LimiterStore` 新增可选方法 `getWindowCounts(key, windowMs)`；\n  2. 允许 `SlidingWindowLimiter` 接收专用的 `SlidingStore` 接口。",
    "updated_by": { "kind": "member", "session_id": "ses_example_coder" }
  }
}
```

**主控动态裁决（回环一）**：该阻塞涉及跨模块接口设计，更新 `master` 看板并通过 `session_send` 复用原有的 `ses_01plan` 会话让 `planner` 修订计划（只传 `refs` 引用 `coder` 会话看板，不转抄大段原文，命中热缓存）：
```json
// Request: board_write
{
  "station": "dev-loop",
  "promise_key": "<promise_key>",
  "content": "# 任务：为速率限制器模块增加滑动窗口算法 (task_201)\n\n- **当前裁决**：采纳 `coder` 看板方案 1（在 `LimiterStore` 扩展可选 `getWindowCounts`），交回 `planner` 修订 `PLAN.md`。",
  "expected_version": 2,
  "client_request_id": "req_master_v3"
}

// Request: session_send (复用 ses_01plan)
{
  "session_id": "ses_01plan",
  "prompt": "结合 coder 看板上的接口硬阻塞报告与 master 看板的裁决，更新 PLAN.md 中向后兼容的窗口计数接口契约并更新你的会话看板。",
  "refs": [
    { "board": "coder/ses_example_coder@2" }
  ],
  "promise_key": "<promise_key>",
  "client_request_id": "req_send_plan_02"
}
```

待 `planner` 修订完成，主控在 `master` 看板更新新定稿 `sha256`，同时先行启动 `tester`（`ses_04test`）与 `reviewer`（`ses_03rev`）会话就位，并通过 `session_send` 唤醒原编码会话 `ses_example_coder` 继续实现：
```json
// Request: session_send (复用 ses_example_coder)
{
  "session_id": "ses_example_coder",
  "prompt": "PLAN.md 已补齐存储接口契约，请继续完成实现并通过 tsc --noEmit，完成后更新你的会话看板并调用 cue 唤醒 ses_04test（tester）。",
  "refs": [
    { "file": "PLAN.md" },
    { "board": "planner/ses_01plan@3" }
  ],
  "promise_key": "<promise_key>",
  "client_request_id": "req_send_code_02"
}
```

### 按阶段拉长 `wait_ms` 与 `thinking` 流式心跳演示
主控首探确认 `coder` 已更新看板开始编码后，调用 `session_read(session_id="ses_example_coder", after="cur_sol_01", wait_ms=60000)`。第 60 秒收到 `return_reason: "timeout"`，同时看到 `turn_progress` 显示 `phase: "mutating"`、流活跃度心跳 `last_output_age_ms: 420`（由模型流式 token 与 `thinking` 流式增量实时刷新，说明正在健康深水区编码而非假死）：
```json
// 60s 等待切片超时返回摘要
{
  "status": "running",
  "return_reason": "timeout",
  "waited_ms": 60003,
  "effective_wait_ms": 60000,
  "wait_clamped": false,
  "turn_progress": {
    "phase": "mutating",
    "recent_actions": [
      { "tool": "edit", "target": "src/ratelimit/sliding-window.ts", "status": "ok" },
      { "tool": "bash", "target": "npm run typecheck", "status": "running" }
    ],
    "current_text_preview": "Running typecheck and verifying edge cases...",
    "last_output_age_ms": 420
  },
  "cursor": "cur_sol_02"
}
```
主控据此将下一次等待**按阶段果断拉长至 `120000` ms**（最高可拉长至 `240000` ms）：
```json
// Request: session_read
{
  "session_id": "ses_example_coder",
  "after": "cur_sol_02",
  "wait_ms": 120000
}
// -> 18 秒后 coder 更新看板并调用 cue(to=["ses_04test"])（若尚未开测会话且策略为 wake_or_create，也可传 [NEW:tester]/tmp/test-ratelimit），
//    立即触发 checkpoint (cue_sent) 在 < 1 s 内提前唤醒主控！
// 返回的 activity_summary.cues.sent 显示: [{ "to": "tester", "count": 1 }]
```

---

## Step 4：`tester` 隔离测试与 `reviewer` 独立交叉评审 → 回环二（修复边界缺陷） → 放行关闭

1. **`tester` 隔离测试验收**：`coder` 发出的 `cue` 唤醒了 `tester`（`ses_04test`）。`tester` 保持主仓库生产代码与 `PLAN.md` 只读，在 `/tmp/test-ratelimit` 下运行功能与边界用例，并在 `tester` 会话看板写明实测结果后调用 `cue(to=["ses_03rev"])` 唤醒 `reviewer`。
2. **`reviewer` 独立只读审查**：`reviewer`（`ses_03rev`）结合 `PLAN.md`、`coder` 看板、`tester` 看板与实际代码进行只读审查。完成后，主控读取其会话看板，发现第 2 项为「不同意（实现问题：当 `windowMs <= 0` 时除零产生 `NaN`，位于 `src/ratelimit/sliding-window.ts:42`）」。
3. **回环二（修复并复测复评）**：
   - 主控通过 `session_send(session_id="ses_example_coder", prompt="修复 reviewer 看板指出的非正窗口参数边界缺陷，补齐校验并确保 tsc --noEmit 通过。", refs=[{ "board": "reviewer/ses_03rev@2" }], promise_key="<promise_key>")` 派回 `coder`；
   - `coder` 修复后更新看板并直接 `cue(to=["ses_04test"])` 唤醒 `ses_04test` 补充边界回归测试；
   - `tester` 验证通过并 `cue(to=["ses_03rev"])` 唤醒 `ses_03rev` 增量复评；
   - `reviewer` 会话看板更新为 **「全部同意」**。
4. **收尾交付**：主控验收无误，依次调用 `session_close`（带 `promise_key`）关闭 `ses_01plan`、`ses_example_coder`、`ses_04test`、`ses_03rev`，汇总 `total_usage` 并向人类交付。最后一个成员会话关闭后，`dev-loop` 自动退出激活期（各会话看板随之自动从活跃视图隐藏，历史记录仍可通过 `session_read` 只读翻阅）。
