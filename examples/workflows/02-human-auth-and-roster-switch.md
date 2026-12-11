# 实战轨迹 02：`NEEDS_HUMAN_AUTH` 显式凭据阻塞续做与激活期排队增减员

> 所属分类：[`examples/workflows/`](./README.md) · 对应协作站：[`examples/stations/dev-loop/`](../stations/dev-loop/)

本轨迹演示 **JaXon Agents** 在真实长周期任务中应对「外部凭据缺失」与「团队中途变阵」两大动态场景的生产级机制。

---

## 设计解析：从需求到轨迹的四层逻辑

### ① 真实任务演进需要弹性凭据就位与动态变阵
在真实工程推进中，团队配置会随项目进展动态演进：
1. **多模型混编时的凭据按需就位**：当团队为第二编码角色 `coder-alt` 分配了新的提供商（如 `openrouter`），首次派单时可能发现本机尚未录入该提供商凭据或 OAuth 令牌已过期；此时团队不能崩溃丢失现场，也不能诱导人类在聊天窗口明文粘贴密钥。
2. **任务阶段演进催生新角色与旧角色退场**：当核心代码实现与 `reviewer` 审查接近尾声、临时需要补齐模块文档时，最合理的做法是**动态克隆引入一名专职文档成员（`docs-specialist`），并在 `reviewer` 完成使命后将其移出编制**，而不是让编码员分心写长篇文档。

### ② JaXon 核心机制支撑原参无损续做与原子换阵
1. **显式凭据门禁（`NEEDS_HUMAN_AUTH`）+ 原参无损续做（`resume`）**：当预设缺少有效连接时，守护进程在入口门禁直接拦截并返回结构化的 `NEEDS_HUMAN_AUTH`，内含本地控制台地址 `console_url`、人类操作指引 `user_action` 以及完整的 `resume` 调用载荷。人类在浏览器配好凭据后，主控无需重新拼装上下文，直接用 `resume` 原参即可一键续做。
2. **激活期排队切换（`station_pending`）+ 原子“一波切入”（`revised`）**：当 Station 正有成员处于 `running` 状态时，直接修改名单若立即生效会导致上下文撕裂。JaXon 的 `station_update` 会将新版本放入排队区（`takes_effect: "queued"`），并在后续响应中持续附带 `station_pending` 清晰列出 `blocked_by` 卡点（如正在运行的 `busy_turn` 和待离职未关闭的 `must_close_to_leave`）。一旦在途轮次收尾且离职者会话关闭，守护进程当场原子切换快照并送达 `station_context(reason="revised")`。

### ③ 角色预设与克隆继承配置细节
- **`coder-alt`（触发凭据门禁的编码角色）**：预设本身只声明模型与提供商需求，不包含任何密钥；人类在 Web 控制台完成连接绑定后自动通过真实 `Pi` 探针转为 `ready`（若需将站内已有会话切换到新连接，可通过对应 Station Promise 调用 `agent_update(apply_to_sessions=["ses_..."])` 显式指定目标会话）。
- **`docs-specialist`（中途克隆入阵的专职角色）**：主控无需从头手写全套配置文件，只需调用 `agent_duplicate(source="coder-alt", name="docs-specialist", instructions="...")` 覆盖系统指令。由于复用了 `coder-alt` 已就绪的 `openrouter` 连接且未改模型，**新预设自动继承 `session_switch` 与 `readiness: "ready"`**，切入名单后立即可用。

### ④ 编排与实战注意事项
- **严禁向人类索要明文 API Key**：遇到 `NEEDS_HUMAN_AUTH` 时，主控只需把 `console_url` 和 `user_action` 转告人类，待人类确认后再用 `error.resume` 重试。
- **看到 `station_pending` 后立即停派新活**：收到 `station_pending` 意味着协作站正在等待安全切换窗口——主控应先等待 `busy_turn` 的在途会话自然收尾，再调用 `session_close` 关闭 `must_close_to_leave` 的待离职会话，切勿在切换前继续派发新轮次。
- **离职成员的看板应在关闭会话前读完**：会话一旦转为 `closed`，其独立会话看板会自动从活跃看板视图中隐藏；若仍需查阅离职成员的历史过程，可通过 `session_read` 读取其完整历史记录。

---

## 场景 A：遇到 `NEEDS_HUMAN_AUTH` 时的转告与 `resume` 原参续做

### 1. 派单触发凭据门禁（G1）
主控先调用 `promise(station="dev-loop")` 获取凭证，随后尝试启动 `coder-alt`，但本机尚未绑定 `openrouter` 连接（或该连接已 `expired`）：

```json
// Request: session_start
{
  "agent": "coder-alt",
  "station": "dev-loop",
  "workspace": "/path/to/app",
  "task_id": "task_202",
  "prompt": "按 master 看板锁定的导出契约完成导出子模块实现，通过 tsc --noEmit 并在你的会话看板记录改动文件清单。",
  "refs": [
    { "file": "PLAN.md" }
  ],
  "promise_key": "<promise_key>"
}

// Response (isError: true, structuredContent)
{
  "error": {
    "code": "NEEDS_HUMAN_AUTH",
    "message": "NEEDS_HUMAN_AUTH: Preset coder-alt requires an active openrouter connection",
    "agent": "coder-alt",
    "provider": "openrouter",
    "connection_id": null,
    "console_url": "http://127.0.0.1:7391",
    "user_action": "Open the web console, create or re-authenticate an openrouter connection, and bind it to preset 'coder-alt'.",
    "resume": {
      "operation": "session_start",
      "arguments": {
        "agent": "coder-alt",
        "station": "dev-loop",
        "workspace": "/path/to/app",
        "task_id": "task_202",
        "prompt": "按 master 看板锁定的导出契约完成导出子模块实现，通过 tsc --noEmit 并在你的会话看板记录改动文件清单。",
        "refs": [
          { "file": "PLAN.md" }
        ]
      }
    }
  }
}
```

### 2. 主控向人类转述并原参恢复
- **严禁行为**：主控绝不在对话中向人类索要 API Key，也不自行拆改任务。
- **标准动作**：主控直接把 `console_url`（`http://127.0.0.1:7391`）和 `user_action` 发给人类。
- 人类打开浏览器控制台录入 OpenRouter Key 并绑定到 `coder-alt` 后，告知主控“已配好”。
- 主控**原封不动**使用 `error.resume.operation` 与 `error.resume.arguments`（并附带当前有效的 `promise_key`）重新调用：

```json
// Request: session_start (直接使用 resume.arguments + 有效 promise_key)
{
  "agent": "coder-alt",
  "station": "dev-loop",
  "workspace": "/path/to/app",
  "task_id": "task_202",
  "prompt": "按 master 看板锁定的导出契约完成导出子模块实现，通过 tsc --noEmit 并在你的会话看板记录改动文件清单。",
  "refs": [
    { "file": "PLAN.md" }
  ],
  "promise_key": "<promise_key>"
}
// -> 门禁通过，返回 { "session_id": "ses_example_coder_alt", "status": "running", ... }
```

---

## 场景 B：Station 激活期排队增减员（`station_pending` → 一波切入 `revised`）

假设 `dev-loop` 当前处于激活期：
- `coder`（`ses_example_coder`）正处于 `running` 状态；
- `planner`（`ses_01plan`）处于 `idle` 状态；
- `reviewer`（`ses_03rev`）处于 `idle`（空闲但未关闭）状态。

现在主控决定：用 `agent_duplicate`（需全局 `promise()` 凭证）复制出一个专职写文档的变体 `docs-specialist` 加入 `dev-loop`，同时将 `reviewer` 移出名单。

### 1. 复制变体并发布 `station_update`（进入 `queued` 排队态）

```json
// Request: agent_duplicate (使用全局 promise() 返回的 promise_key)
{
  "source": "coder-alt",
  "name": "docs-specialist",
  "description": "技术文档专员",
  "instructions": "负责根据定稿与代码编写模块文档，完成后更新你的会话看板。",
  "promise_key": "<global_promise_key>"
}
// -> 共享 openrouter 连接且模型未变，直接继承 readiness: "ready" 与 session_switch: "eager"

// Request: station_update (使用 promise(station="dev-loop") 返回的 promise_key)
{
  "station": "dev-loop",
  "agents": ["planner", "coder", "coder-alt", "docs-specialist"],
  "promise_key": "<station_promise_key>",
  "client_request_id": "req_station_upd_01"
}

// Response (structuredContent)
{
  "station_id": "stn_3c1d...",
  "revision": "rev_0002",
  "takes_effect": "queued",
  "lint": { "missing_sections": [] },
  "station_pending": {
    "current_revision": "rev_0001",
    "target_revision": "rev_0002",
    "join": ["docs-specialist"],
    "leave": ["reviewer"],
    "rules_changed": false,
    "blocked_by": [
      { "session_id": "ses_example_coder", "agent": "coder", "status": "running", "reason": "busy_turn" },
      { "session_id": "ses_03rev", "agent": "reviewer", "status": "idle", "reason": "must_close_to_leave" }
    ]
  }
}
```

> **注意**：
> - 留任成员 `planner` 处于 `idle`，**完全不阻挡切换**（因此不在 `blocked_by` 中）。
> - 在切换完成前，对归属 `dev-loop` 的任何工具调用（如 `board_read`、`session_read`、`session_list(station="dev-loop")`）的成功结果都会**持续附带 `station_pending`**。
> - 此时若尝试提前启动 `session_start(agent="docs-specialist", station="dev-loop")`，会收到附带 `station_pending` 的 `AGENT_NOT_IN_STATION` 错误。

### 2. 主控停派新轮次，收尾 `blocked_by` 卡点

1. **等待在途轮次收尾**：主控调用 `session_read(session_id="ses_example_coder", wait_ms=90000)`。当 `coder` 轮次定稿转为 `idle` 时，`blocked_by` 中的 `busy_turn` 自动消失，只剩 `ses_03rev` 的 `must_close_to_leave`：
```json
// session_read(ses_example_coder) 返回中的 station_pending
{
  "current_revision": "rev_0001",
  "target_revision": "rev_0002",
  "join": ["docs-specialist"],
  "leave": ["reviewer"],
  "rules_changed": false,
  "blocked_by": [
    { "session_id": "ses_03rev", "agent": "reviewer", "status": "idle", "reason": "must_close_to_leave" }
  ]
}
```

2. **关闭待离职成员会话，当场触发原子“一波切入”**：
主控先确认已读完 `ses_03rev` 看板结论，随后调用 `session_close(session_id="ses_03rev", promise_key="<station_promise_key>")`。关闭瞬间切换条件（无在途轮次 + 离职者均已关闭）全部满足，守护进程在同一调用内原子替换生效快照，并在本次 `session_close` 返回结果中直接送达 `station_context(reason="revised")`（因成员名单与规则快照变更，需重新调用 `promise(station="dev-loop")` 获取新版凭证后再派单）！

```json
// Request: session_close
{
  "session_id": "ses_03rev",
  "promise_key": "<station_promise_key>",
  "client_request_id": "req_close_rev_01"
}

// Response (structuredContent) — 排队区清空，不再有 station_pending，且当场附带切换后的修订摘要
{
  "status": "closed",
  "leaf_id": "leaf_rev_05",
  "total_usage": { "usage_status": "complete", "pricing_status": "known", "estimated_cost_usd": 0.21, "input": 84200, "output": 4120, "totalTokens": 88320 },
  "station_context": {
    "station_id": "stn_3c1d...",
    "name": "dev-loop",
    "revision": "rev_0002",
    "reason": "revised",
    "description": "规划 → 编码 → 测试 → 交叉评审的有环研发流程"
  }
}
```

### 3. 读取新提示快照并启用新成员
- `ses_03rev` 转为 `closed` 后，其独立会话看板自动从活跃看板视图中隐藏（历史过程仍可通过 `session_read` 只读查阅）；
- 主控重新调用 `promise(station="dev-loop")` 获取新版 `STATION.md` 与凭证，随后调用 `session_start(agent="docs-specialist", station="dev-loop", ...)` 立即拉起文档专员；留任成员（`planner`、`coder`）在后续请求中也会按宿主通道边界获得新版 `rev_0002` 上下文。
