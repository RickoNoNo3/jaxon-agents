# 实战轨迹 02：`NEEDS_HUMAN_AUTH` 显式凭据阻塞续做与激活期排队增减员

本轨迹演示 **JaXon Agents** 两个极具代表性的生产级状态机机制：
1. **人类介入是显式阻塞而非隐式失败**：缺少凭据或令牌过期时，返回包含 `console_url`、`user_action` 与完整 `resume` 参数的 `NEEDS_HUMAN_AUTH`，人工在浏览器配置后主控零改造原参重试。
2. **激活期动态增减员与自动“一波切入”**：在 Station 运行中途通过 `station_update` 加入新成员、移出旧成员，守护进程持续附带 `station_pending` 指出 `blocked_by` 卡点，待在途轮次收尾且离职会话关闭后原子切换快照并送达 `station_context(reason="revised")`。

---

## 场景 A：遇到 `NEEDS_HUMAN_AUTH` 时的转告与 `resume` 原参续做

### 1. 派单触发凭据门禁（G1）
主控尝试启动 `coder-alt`，但本机尚未绑定 `openrouter` 连接（或该连接已 `expired`）：

```json
// Request: session_start
{
  "agent": "coder-alt",
  "station": "dev-loop",
  "workspace": "/path/to/app",
  "task_id": "task_202",
  "prompt": "按 master 看板实现导出模块"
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
        "prompt": "按 master 看板实现导出模块"
      }
    }
  }
}
```

### 2. 主控向人类转述并原参恢复
- **严禁行为**：主控绝不在对话中向人类索要 API Key，也不自行拆改任务。
- **标准动作**：主控直接把 `console_url`（`http://127.0.0.1:7391`）和 `user_action` 发给人类。
- 人类打开浏览器控制台录入 OpenRouter Key 并绑定到 `coder-alt` 后，告知主控“已配好”。
- 主控**原封不动**使用 `error.resume.operation` 与 `error.resume.arguments` 重新调用：

```json
// Request: session_start (直接使用 resume.arguments)
{
  "agent": "coder-alt",
  "station": "dev-loop",
  "workspace": "/path/to/app",
  "task_id": "task_202",
  "prompt": "按 master 看板实现导出模块"
}
// -> 门禁通过，返回 { "session_id": "ses_example_coder_alt", "status": "running", ... }
```

---

## 场景 B：Station 激活期排队增减员（`station_pending` → 一波切入 `revised`）

假设 `dev-loop` 当前处于激活期：
- `coder`（`ses_example_coder`）正处于 `running` 状态；
- `planner`（`ses_01plan`）处于 `idle` 状态；
- `reviewer`（`ses_03rev`）处于 `dormant`（休眠但未关闭）状态。

现在主控决定：用 `agent_duplicate` 复制出一个专职写文档的变体 `docs-specialist` 加入 `dev-loop`，同时将 `reviewer` 移出名单。

### 1. 复制变体并发布 `station_update`（进入 `queued` 排队态）

```json
// Request: agent_duplicate
{
  "source": "coder-alt",
  "name": "docs-specialist",
  "description": "技术文档专员",
  "instructions": "负责根据定稿与代码编写模块文档，完成后更新看板。"
}
// -> 共享 openrouter 连接且模型未变，直接继承 readiness: "ready"

// Request: station_update
{
  "station": "dev-loop",
  "agents": ["planner", "coder", "coder-alt", "docs-specialist"],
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
      { "session_id": "ses_03rev", "agent": "reviewer", "status": "dormant", "reason": "must_close_to_leave" }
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
    { "session_id": "ses_03rev", "agent": "reviewer", "status": "dormant", "reason": "must_close_to_leave" }
  ]
}
```

2. **关闭待离职成员会话，当场触发原子“一波切入”**：
主控调用 `session_close(session_id="ses_03rev")`。关闭瞬间切换条件（无在途轮次 + 离职者均已关闭）全部满足，守护进程在同一调用内原子替换生效快照，并在本次 `session_close` 返回结果中直接送达 `station_context(reason="revised")`！

```json
// Request: session_close
{
  "session_id": "ses_03rev",
  "client_request_id": "req_close_rev_01"
}

// Response (structuredContent) — 排队区清空，不再有 station_pending，且当场附带切换后的完整描述！
{
  "status": "closed",
  "leaf_id": "leaf_rev_05",
  "total_usage": { "input": 84200, "output": 4120, "totalTokens": 88320, "cost": { "total": 0.21 } },
  "station_context": {
    "station_id": "stn_3c1d...",
    "name": "dev-loop",
    "revision": "rev_0002",
    "reason": "revised",
    "description": "<station id=\"stn_3c1d...\" name=\"dev-loop\" revision=\"rev_0002\">\n...\n## Members\n- planner — 架构规划与定稿\n- coder — 生产代码实现\n- coder-alt — 第二路编码\n- docs-specialist — 技术文档专员\n- master — 主控 Agent（看板 master 为公共任务说明区）\n..."
  }
}
```

### 3. 派发新入职成员 & 旧成员看板保留
- 切换完成后，新入职的 `docs-specialist` 立即可以通过 `session_start(agent="docs-specialist", station="dev-loop", ...)` 启动；留任成员（`planner`、`coder`）在下一轮开始时也会自动注入 `rev_0002` 的新快照。
- 已离职的 `reviewer` 此前写过的非空看板不会丢失，在 `board_read(station="dev-loop")` 索引中标为 `in_roster: false`，仍可正常查阅，直到被 `board_clear` 清理。
