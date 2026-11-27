# JaXon Agents — 智能体操作与技术契约手册 (`README.agent.md`)

> 👤 **面向人类开发者的项目导览与快速上手**：[**English (`README.md`)**](./README.md) · [**简体中文 (`README.zh-CN.md`)**](./README.zh-CN.md) · 📦 [**实战示例库 (`examples/`)**](./examples/)
>
> 本文档面向 **主控统筹 Agent（MCP 客户端，如 Codex / OpenCode / Claude Code）**、**Station 成员子 Agent** 与 **系统维护 Agent**，提供高密度、零歧义的进程拓扑、25 个 MCP 工具完整签名、三大状态机、错误恢复分支、Station 看板与排队切换协议，以及 `src/ -> dist/` 构建热升级规范。

---

## 1. 进程拓扑、通信通道与身份边界

### 1.1 三类进程与运行入口（全部基于 `dist/`）

| 进程 / 入口 | 真实路径 / 命令 | 生命周期与职责 |
|---|---|---|
| **薄中继 (Relay)** | `node <repo>/dist/index.js`（或 `jaxon-agents` 无参） | 随 MCP 客户端生灭。完成首行握手后在 `stdin/stdout` 与守护进程 Unix 套接字间纯字节转发；若守护进程未运行则以分离方式拉起 `<ROOT>/dist/daemon/main.js`（每 100ms 重试连接，最长 15s）。 |
| **常驻守护进程 (Daemon)** | `node <ROOT>/dist/daemon/main.js` | 全机唯一（持有抽象套接字锁 `\0jaxon-agents:<sha256(ROOT):host>`），常驻、**无正常停止命令**。承载 `OperationsCore`、`SessionSupervisor`、`AgentDirectoryStore`、`ConnectionManager`、`ReadinessService`、`StationStore`、`StationActivity`、`BoardStore` 及 Web 控制台（默认 `http://127.0.0.1:7391`）。 |
| **人类 CLI 命令** | `node <repo>/dist/index.js console \| status` | 一次性命令：`console` 确保守护进程运行并打印 `console_url`；`status` 打印 `service_status` JSON。 |
| **内置 Pi 扩展** | `dist/pi-host/mcp-bridge.entry.js`<br>`dist/stations/station-member.entry.js`<br>`dist/agents/jaxon-admin.entry.js` | 会话启动时以绝对路径通过 `pi -e` 挂载：全员挂载 `mcp-bridge`；Station 成员会话额外挂载 `station-member`；系统预设 `JaXon` 额外挂载 `jaxon-admin`。 |

### 1.2 套接字寻址与首行分流协议

- **套接字路径**：`$XDG_RUNTIME_DIR/jaxon-agents/<sha256(ROOT)前16位>.sock`（目录权限 `0700`；无 `XDG_RUNTIME_DIR` 时回退至 `<ROOT>/state/daemon.sock`）。`ROOT` 由运行文件向上定位第一个含 `package.json` 的目录，构建前后恒定不变。
- **首行握手 JSON**：
  1. **MCP 前门连接**：`{"type":"mcp","fingerprint":"..."}`，后续字节流直接交由 `StdioServerTransport` 处理标准 JSON-RPC。
  2. **JaXon 控制连接**：`{"type":"control","identity":"jaxon"}`，供 `JaXon` 会话内的管理工具调用 `OperationsCore`。
  3. **Station 成员控制连接**：`{"type":"control","identity":"member","session_id":"...","instance_id":"...","member_token":"..."}`，三元组校验通过且会话处于 `starting | running | waiting_input` 时才放行；**严格白名单**仅允许调用内部 `member_context` 及 `board_read`、`board_write`。

### 1.3 薄中继透明重连与在途请求恢复

- 当守护进程因代码热升级或崩溃断开套接字时，Relay 自动重连新守护进程，并自动重放已缓存的 `initialize` 请求与 `notifications/initialized` 通知，**仅吞掉重放的 `initialize` 响应**。
- 新守护进程在 `oninitialized` 后主动发送 `notifications/tools/list_changed`，Relay 原样透传给客户端，触发常驻客户端自动刷新 `tools/list`。
- **断开瞬间的在途请求**：由 Relay 直接向客户端返回 JSON-RPC 错误 `DAEMON_RESTARTED`（`data: { "retryable": true }`）。
  - **只读操作**（如 `session_read`、`session_list`、`board_read`）：直接原样重试；
  - **写操作**（如 `session_start`、`session_send`、`board_write`）：复用原调用的 `client_request_id` 重试，服务端幂等表（`IdempotencyStore`）保证绝不双投或重复递增版本。

### 1.4 执行者（Actor）与主体（Subject）权限矩阵

| 通道 / 主体 | 执行者 (`actor`) | 凭据操作 (`connection_create` 等) | MCP 25 个工具 | Station 看板写入权限 |
|---|---|---|---|---|
| **主控 Agent (MCP 前门)** | `agent` (`front="master"`) | 禁止 (`HUMAN_ONLY`) | 全部 25 个可用 | 仅限 `owner="master"`（写其他成员返回 `BOARD_FORBIDDEN`） |
| **成员子 Agent (`identity=member`)** | `agent` (`front="member"`) | 禁止 | 无 `session_* / agent_* / station_*`，仅扩展注册的 `board_read` / `board_write` | 仅限与自身预设同名的看板（由身份推导，参数中不可指定 `owner`） |
| **JaXon (`identity=jaxon`)** | `agent` (`front="jaxon"`) | 禁止 | `agent_*`、`connection_list`、`station_*` | 禁止读写任何看板 (`BOARD_FORBIDDEN`) |
| **人类 (Web 控制台)** | `human` (`front="human"`) | 全部可用 | 全部可用（含控制台专用内部操作） | 可读写、清空任意看板（记录 `updated_by.kind = "human"`） |

---

## 2. MCP 工具完整契约（共 25 个工具）

> 以下工具名集合与 `tools/list`（`src/ops/catalog.ts` 中 `operationDefs`）严格一致。所有 `write: true` 的工具均接受可选参数 `client_request_id?: string`。参数带 `*` 表示必填。

### 2.1 会话生命周期工具（7 个）

| 工具名 | 读写 | 参数签名 | 返回结构 (`structuredContent`) 与核心语义 |
|---|---|---|---|
| `session_start` | 写 | `*agent: string`（禁止 `"JaXon"`）<br>`*workspace: string`（绝对路径）<br>`*prompt: string`<br>`attachments?: Attachment[]`<br>`task_id?: string`<br>`station?: string`（Station 号或名称，**强烈推荐传入**）<br>`client_request_id?: string` | `{ session_id, turn_id, task_id, workspace, preset_revision, status, leaf_id, station?, station_context?, station_pending?, station_hint? }`<br>• 通过门禁 G1 后冻结预设當前版本快照并拉起独立 PTY + Pi。<br>• 若不传 `station` 且该预设属于某 Station 当前名单，返回 `station_hint` 提醒优先在 Station 中运行。 |
| `session_read` | 读 | `*session_id: string`<br>`after?: string`（上次返回的 `cursor`）<br>`wait_ms?: number`（`>= 0`，**无上限**）<br>`wait_until?: "turn_end" \| "change"`（默认 `"turn_end"`）<br>`at_leaf?: string`<br>`include_inline_images?: boolean` | `{ status, turn_id, last_turn_outcome, error_code?, leaf_id, pending_request, history, history_reset, turn_progress, return_reason, waited_ms, usage, screen?, cursor }`<br>• `history` 为剔除 `thinking` 块及签名的动作视图（移除块数记入每条消息的 `thinking_omitted`）。<br>• `return_reason`: `"turn_end" \| "waiting_input" \| "not_busy" \| "timeout" \| "change"`。 |
| `session_send` | 写 | `*session_id: string`（非 JaXon 会话）<br>`*prompt: string`<br>`attachments?: Attachment[]`<br>`resolve_unknown_turn?: { turn_id: string, action: "retry" \| "abandon" }`<br>`client_request_id?: string` | `{ turn_id, status, leaf_id, station_context?, station_pending? }`<br>• 仅当会话处于 `idle`、`dormant`（自动挂载原 `session.jsonl` 唤醒新实例）或 `failed` 时可调；忙碌时返回 `SESSION_BUSY`。<br>• 投递前执行快照连接门禁 G2。 |
| `session_reply` | 写 | `*session_id: string`<br>`*request_id: string`<br>`*answer: { confirm?: boolean, select_index?: number, text?: string }`<br>`client_request_id?: string` | `{ accepted: boolean, status }`<br>• 当会话处于 `waiting_input` 时，按 `pending_request` 的控件类型答复阻塞式 TUI 弹窗。 |
| `session_interrupt` | 写 | `*session_id: string`<br>`*turn_id: string`<br>`client_request_id?: string` | `{ status, last_turn_outcome? }`<br>• 校验 `turn_id` 匹配后向 Pi 发送 `Escape` 进入 `stopping`；若打断前一瞬自然完成，仍记为 `completed`。 |
| `session_close` | 写 | `*session_id: string`<br>`client_request_id?: string` | `{ status: "closed", leaf_id, total_usage, station_context?, station_pending? }`<br>• 先发 `/quit` 优雅等待 ≤5s（保护进行中的 OAuth 令牌写回），再终止 PTY。关闭后 `session_read` 与账本仍可读。若关闭的是阻碍 Station 切换的最后一个待离职会话，当场完成切换并在结果中附带 `station_context(reason="revised")`。 |
| `session_list` | 读 | `agent?: string`<br>`status?: string`<br>`task_id?: string`<br>`station?: string`<br>`wait_ms?: number`（`>= 0`，**无上限**） | `{ sessions: [{ session_id, agent, status, turn_id, task_id, workspace, station?, turn_progress?, ... }], return_reason?, waited_ms?, changed?, station_context?, station_pending? }`<br>• 传入 `wait_ms` 时，等待调用瞬间处于忙碌态（`starting \| running \| stopping`）的任一匹配会话离开忙碌态，一旦有会话率先完成即在 `changed` 中列出并立即返回。 |

**多模态输入附件 (`Attachment`) 格式**：
- `{"type": "image_file", "path": "./rel/or/abs.png"}`（相对 `workspace` 解析，真实路径禁止越出 `workspace`）
- `{"type": "image_base64", "mime_type": "image/png" | "image/jpeg" | "image/webp" | "image/gif", "data": "<base64>"}`（单张 ≤10MB）
- `{"type": "text_file", "path": "./rel/or/abs.txt"}`（≤1MB；单次附件合计 ≤25MB）

### 2.2 内置预设管家工具（1 个）

| 工具名 | 读写 | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `ask_jaxon` | 写 | `*text: string`<br>`attachments?: Attachment[]`（须为绝对路径）<br>`session_id?: string`<br>`resolve_unknown_turn?: { turn_id: string, action: "retry" \| "abandon" }`<br>`client_request_id?: string` | `{ session_id, turn_id, status, leaf_id }`<br>• 启动或续聊系统预设 `JaXon`（工作目录锁定为 `<ROOT>/agents/`），通过自然语言管理 Agent 预设与 Station 预设。<br>• 返回后同样使用 `session_read(session_id, wait_ms)` 读取结果。 |

### 2.3 Agent 预设与就绪检测工具（7 个）

| 工具名 | 读写 | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `agent_list` | 读 | `{}` | `{ agents: [{ name, description, revision, connection, readiness }] }` |
| `agent_get` | 读 | `*name: string` | `{ name, description, preset_id, revision, connection, files, mcp_credentials_configured, revisions, readiness }`<br>• `files` 中所有匹配 `key\|token\|secret\|password\|authorization\|headers\|env` 的 JSON 字段均已脱敏为 `"***"`。 |
| `agent_create` | 写 | `*name: string`（`^[A-Za-z0-9_-]+$`）<br>`*description: string`<br>`provider?: string`<br>`model?: string`<br>`connection?: string \| null`<br>`thinking?: string`（默认 `"medium"`）<br>`tools?: string[]`<br>`instructions?: string`（写入 `APPEND_SYSTEM.md`）<br>`files?: Record<string, string \| null>`<br>`client_request_id?: string` | `{ name, preset_id, revision: "rev_0001", readiness }`<br>• 允许不传 `connection` 先创建预设；若绑定 Custom 连接，自动生成对应 `models.json` 并同步 `defaultProvider / defaultModel`。 |
| `agent_duplicate` | 写 | `*source: string`<br>`*name: string`<br>`description?: string`<br>`from_revision?: string`<br>`instructions?: string`<br>`tools?: string[]`<br>`thinking?: string`<br>`model?: string`<br>`connection?: string \| null`<br>`patch?: Record<string, string \| null>`<br>`client_request_id?: string` | `{ name, preset_id, revision: "rev_0001", readiness, not_copied: { mcp_auth: string[] } }`<br>• 复制源版本并应用覆盖项；共享模型连接。若检测键（`provider + model + thinking + models.json + connection`）未变，直接继承 `ready` 状态，无需重新运行检测。<br>• 源为 `"JaXon"` 时必须传 `instructions`（否则返回 `JAXON_DUPLICATE_NEEDS_INSTRUCTIONS`），且副本不会获得管理扩展权限。 |
| `agent_update` | 写 | `*name: string`<br>`patch?: Record<string, string \| null>`（值 `null` 表示删除该文件）<br>`description?: string`<br>`connection?: string \| null`（`null` 解绑）<br>`from_revision?: string`（以旧版本为基底发布新版本，即回滚）<br>`expected_rev?: string`<br>`client_request_id?: string` | `{ name, preset_id, revision, description, readiness }`<br>• 发布不可变新版本 `rev_xxxx`，不影响已运行会话的快照。 |
| `agent_delete` | 写 | `*name: string`（禁止 `"JaXon"`）<br>`expected_rev?: string`<br>`client_request_id?: string` | `{ deleted: true, preset_id }` |
| `agent_test` | 读 | `*name: string`<br>`wait_ms?: number`（`>= 0`，**无上限**） | `{ readiness, last_test }`（触发或等待真实一次性 Pi 就绪检测：`pi --print --no-session ... "Reply with OK."`）。 |

### 2.4 连接与服务状态工具（2 个）

| 工具名 | 读写 | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `connection_list` | 读 | `{}` | `{ connections: [{ connection_id, label, provider, method, protocol?, base_url?, model_id?, status, generation, created_at, updated_at, last_check?, used_by }] }`<br>• 永不返回任何密钥。 |
| `service_status` | 读 | `{}` | `{ version, fingerprint, outdated, console_url, sessions }` |

### 2.5 Station 协作站与看板工具（8 个）

| 工具名 | 读写 | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `station_search` | 读 | `query?: string`（匹配名称、`station_id`、`DESCRIPTION` 与 `STATION.md` 正文；省略则列出全部） | `{ stations: [{ station_id, name, description, agents, revision, active, active_revision?, active_members, has_pending }] }`（不含描述全文）。 |
| `station_get` | 读 | `*station: string`（Station 号或名称）<br>`revision?: string` | `{ station_id, name, description, revision, active, active_revision?, revisions, agents: [{ name, readiness }], members: [{ session_id, agent, status, in_roster }], station_md, station_context, station_pending?, lint: { missing_sections: string[] } }` |
| `station_create` | 写 | `*name: string`<br>`*description: string`（单行非空）<br>`*station_md: string`（≤16KiB）<br>`*agents: string[]`（非空、唯一、不含 `"JaXon"` 与 `"master"`，且预设必须存在）<br>`client_request_id?: string` | `{ station_id, name, revision: "rev_0001", lint }`<br>• 采用 `z.strictObject` 校验，拒绝任何未知参数。 |
| `station_update` | 写 | `*station: string`<br>`description?: string`<br>`station_md?: string`<br>`agents?: string[]`<br>`from_revision?: string`<br>`expected_rev?: string`<br>`client_request_id?: string` | `{ station_id, revision, takes_effect: "now" \| "switched" \| "queued" \| "no_change", lint, station_context?, station_pending? }`<br>• 激活期产生净差且当场不满足切换条件时返回 `takes_effect: "queued"` 并附带 `station_pending`；当场满足条件则立即切换并返回 `takes_effect: "switched"` 及 `station_context(reason="revised")`。 |
| `station_delete` | 写 | `*station: string`<br>`expected_rev?: string`<br>`client_request_id?: string` | `{ deleted: true, station_id }`；若仍有未关闭的成员会话（含 `dormant / failed`），返回 `STATION_IN_USE`。 |
| `board_read` | 读 | `*station: string`<br>`owner?: string`（预设名或 `"master"`） | • 不传 `owner`：`{ boards: [{ owner, version, bytes, updated_at, updated_by, owner_active, owner_session_id?, in_roster }], station_context?, station_pending? }`<br>• 传 `owner`：`{ board: { owner, content, version, updated_at, updated_by }, station_context?, station_pending? }` |
| `board_write` | 写 | `*station: string`<br>`owner?: string`（MCP 前门只能省略或传 `"master"`）<br>`*content: string`（≤16KiB Markdown）<br>`expected_version?: number`（非负整数乐观锁）<br>`client_request_id?: string` | `{ owner, version, station_context?, station_pending? }`<br>• 整块替换看板内容；写空字符串即清空。看板写入**绝不触发**任何会话调度。 |
| `board_clear` | 写 | `*station: string`<br>`owners?: string[]`（默认全部）<br>`client_request_id?: string` | `{ cleared: string[], skipped: [{ owner, reason: "owner_active" }], station_context?, station_pending? }`<br>• MCP 主控调用时，跳过当前有激活成员会话（`starting \| running \| stopping \| waiting_input \| idle`）的成员看板。 |

---

## 3. 三大状态机与联动契约

### 3.1 会话状态机（Session）

- **状态枚举 (`status`)**：
  - 忙碌态（也是激活态）：`starting`、`running`、`stopping`、`waiting_input`
  - 静默激活态：`idle`（Pi 进程存活，空闲 5 分钟或宿主静默热升级前自动发送 `/quit` 转为 `dormant`）
  - 非激活但未关闭态：`dormant`（进程已退出，磁盘 `session.jsonl` 保留，可由 `session_send` 自动唤醒）、`failed`（崩溃或投递未知，可由 `session_send` 恢复）
  - 终态：`closed`（仅经显式 `session_close` 进入，释放 Station 成员名额）
- **轮次结局 (`last_turn_outcome`)**：`completed` | `aborted` | `model_error` | `max_tokens`。
  - 当轮次以 `model_error` 结束时，会话先保持 `running`，对快照所绑连接执行核实性健康检查（≤15s）：若核实为 `not_ready / invalid`，连接置为 `expired`，该轮定稿 `error_code: "AUTH_EXPIRED"` 后再进入 `idle`；因此调用方一旦读到 `idle`，`last_turn_outcome` 与 `error_code` 已最终确定。
- **两道调用门禁**：
  - **G1（`session_start` / 无 `session_id` 的 `ask_jaxon`）**：先查凭据（缺少所需连接或所绑连接 `expired` $\rightarrow$ 返回 `NEEDS_HUMAN_AUTH`；`models.json` 显式声明的本地免凭据端点除外），再查就绪状态（必须 `readiness === "ready"`，否则返回 `AGENT_NOT_READY`）。
  - **G2（`session_send` / 带 `session_id` 的 `ask_jaxon`）**：仅校验该会话**冻结快照**所绑连接（若缺失或 `expired` $\rightarrow$ 返回带原参数的 `NEEDS_HUMAN_AUTH`）。
- **三态投递与崩溃恢复**：
  - 每轮投递依次经过 `staged`（已落盘意图）$\rightarrow$ `dispatched`（已写入 PTY）$\rightarrow$ `persisted`（已在 `session.jsonl` 观测到对应原生 `user` 条目）。
  - 若守护进程在 `staged` 阶段重启，自动重拉起并重投一次；若在 `dispatched` 但未 `persisted` 阶段崩溃，会话进入 `failed` 且标记 `DELIVERY_UNKNOWN`，后续 `session_send` 必须显式传入 `resolve_unknown_turn: { turn_id, action: "retry" | "abandon" }`。

### 3.2 连接状态机（Connection）与免凭据端点

- **连接状态 (`status`)**：`active` | `expired`。
- **登录流程 (`LoginFlow`)**：仅由人类在控制台发起（`running` $\rightarrow$ `succeeded | failed | cancelled | timed_out`），遵循**“先在临时目录经 `pi auth check` 验证 `ready`，后在 `proper-lockfile` 锁内原子替换 `auth.json`”**原则。失败或取消绝不污染现有连接。
- **无结论不改状态**：健康检查超时或进程异常属于“无结论”，绝不将 `active` 连接误判为 `expired`。
- **Custom 连接**：持久化 `protocol`（`"openai" | "anthropic" | "google"`）、`base_url`、`model_id`；绑定到预设时自动生成 `models.json`（分别映射为 `openai-completions`、`anthropic-messages`、`google-generative-ai`）并同步 `settings.json`。
- **本地免凭据端点 (`hasLocalModelEndpoint`)**：当预设未绑定连接，但 `models.json` 中 `providers[defaultProvider]` 的 `baseUrl` 指向 `localhost`、`127.x.x.x` 或 `[::1]`（HTTP/HTTPS，无用户名密码，且提供方与模型均未配置 `apiKey / oauth / authHeader / Authorization` 等鉴权头）时，系统将其识别为本地免凭据端点，不报 `NEEDS_HUMAN_AUTH`、不标 `degraded`，而是直接执行真实 Pi 就绪检测，检测通过（`ready`）即可启动会话。

### 3.3 预设就绪状态机（Agent Readiness，实时推导不存储）

按检测键 `(sha256(defaultProvider + defaultModel + defaultThinkingLevel + models.json), connection_id | "none")` 索引 `state/readiness/results.json`，按以下严格顺序取第一条成立者推导 `readiness`：

1. 当前版本未设置 `defaultProvider` 或 `defaultModel` $\rightarrow$ **`draft`**
2. 绑定了 `expired` 连接，或未绑定连接且非本地免凭据端点 $\rightarrow$ **`degraded`**
3. 当前检测键正在运行检测 $\rightarrow$ **`testing`**
4. 当前检测键有结果且 `passed: true` $\rightarrow$ **`ready`**
5. 当前检测键有结果且 `passed: false` $\rightarrow$ **`test_failed`**
6. 当前检测键尚无结果 $\rightarrow$ **`draft`**（同时自动排队触发后台就绪检测，随即转为 `testing`）

---

## 4. 结构化错误码与确定性恢复分支

所有错误均以 `{ error: { code, message, ...details } }` 返回。主控 Agent 必须按 `error.code` 走确定性分支，**严禁靠正则猜测错误消息文本**。

| 错误码 (`error.code`) | 触发条件 | 附带字段 (`details`) 与主控标准恢复动作 |
|---|---|---|
| `NEEDS_HUMAN_AUTH` | 门禁 G1 / G2 发现缺少连接或连接为 `expired` | `{ agent, provider, connection_id, console_url, user_action, resume: { operation, arguments } }`<br>**恢复动作**：将 `console_url` 与 `user_action` 原样转告人类，**绝不索要密钥**；人类确认配好后，原封不动调用 `resume.operation(resume.arguments)`。 |
| `AGENT_NOT_READY` | 门禁 G1 通过凭据检查后，`readiness` 仍为 `draft \| testing \| test_failed` | `{ readiness, reason, hint: "agent_test" \| "agent_update" }`<br>**恢复动作**：若为 `testing` 或刚修好本地端点，调 `agent_test(name, wait_ms)` 等待变为 `ready`；若配置有误，调 `agent_update` 修正模型配置。 |
| `AUTH_EXPIRED` | 运行中轮次因 `model_error` 结束且健康检查证实凭据失效 | 出现在 `session_read.error_code`（此时连接已转为 `expired`）。<br>**恢复动作**：下一次对该会话 `session_send` 将返回带 `resume` 的 `NEEDS_HUMAN_AUTH`，按标准流程交人类重新登录。 |
| `DAEMON_RESTARTED` | 请求在途时守护进程重启（由 Relay 返回） | `{ retryable: true }`<br>**恢复动作**：只读操作直接重试；写操作携带原 `client_request_id` 重试。 |
| `DELIVERY_UNKNOWN` | 上一轮在 `dispatched` 后、`persisted` 前遭遇守护进程崩溃 | `{ session_id, turn_id }`<br>**恢复动作**：先 `session_read` 查看历史末尾状态，再调用 `session_send` 并传入 `resolve_unknown_turn: { turn_id, action: "retry" \| "abandon" }`。 |
| `SESSION_BUSY` | 对处于 `starting \| running \| stopping \| waiting_input` 的会话调用 `session_send` | 先用 `session_read(wait_ms)` 等待轮次结束，或对 `waiting_input` 调用 `session_reply`，或调用 `session_interrupt`。 |
| `CONNECTION_NOT_FOUND` / `CONNECTION_PROVIDER_MISMATCH` | 预设引用的连接不存在，或连接 `provider` 与 `settings.json` 的 `defaultProvider` 不符 | `{ connection_id, expected_provider? }` —— 调用 `connection_list` 核对可用连接并用 `agent_update` 修正。 |
| `STATION_NOT_FOUND` | `station` 参数既非现存 `station_id` 也非 Station 名称 | `{ station }` —— 调用 `station_search` 查找正确的 Station。 |
| `STATION_INVALID` / `STATION_AGENT_NOT_FOUND` | `station.json` 含未知字段、名单为空/重复、`STATION.md` >16KiB，或引用了不存在的预设 / `"JaXon"` | `{ issues }` / `{ agent }` —— 修正参数后重调 `station_create / station_update`。 |
| `AGENT_NOT_IN_STATION` | `session_start(station)` 的预设不在当前可启动名单中（含正在排队 `join` 或 `leave` 的预设） | `{ station_id, agent, agents, station_pending? }`<br>**恢复动作**：若附带 `station_pending`，先停止派发新轮次，处理完 `blocked_by` 中的会话触发自动切换后再启动该成员。 |
| `STATION_AGENT_TAKEN` | 同一 Station 中该预设已有未关闭的成员会话（含 `idle / dormant / failed`） | `{ station_id, agent, session_id, status }`<br>**恢复动作**：直接使用返回的 `session_id` 调用 `session_send` 复用原会话，或先 `session_close(session_id)` 再新开。 |
| `STATION_IN_USE` | `station_delete` 时仍有未关闭的成员会话 | `{ sessions }` —— 先对列出的会话逐一调用 `session_close`。 |
| `BOARD_FORBIDDEN` | 越权写看板（主控写成员看板、成员写他人看板、JaXon 读写看板） | `{ owner }` —— 主控只写 `"master"`，成员只写自己的看板。 |
| `BOARD_VERSION_CONFLICT` / `BOARD_TOO_LARGE` | `expected_version` 与当前版本不符，或看板 Markdown 超过 16KiB | `{ owner, current_version }` / `{ bytes, limit }` —— 重新 `board_read` 获取最新版本并精简为结论与路径指针后重写。 |
| `REVISION_CONFLICT` | `agent_update / station_update` 的 `expected_rev` 与当前 `CURRENT` 不符 | `{ current_revision }` —— 重新 `agent_get / station_get` 后基于最新 revision 更新。 |

---

## 5. Station 协作站、看板注入与排队切换协议

### 5.1 核心约束：每预设单会话 & 零自动调度
1. **单成员单活会话**：同一 Station 内，每个预设同时最多允许**一个未关闭（非 `closed`）的成员会话**。回环返工时必须通过 `session_send` 复用该会话（保留上下文与提示缓存），保证每块成员看板永远只有一个 Agent 写入者。如需两个同类编码并行，先用 `agent_duplicate` 克隆出新预设（如 `coder-alt-2`）并加入 Station 名单。
2. **看板绝不触发动作**：`board_write` 只做原子落盘与递增 `version`，守护进程绝不根据看板内容启动、唤醒、打断或关闭任何会话。

### 5.2 冷启动与修订描述送达（`station_context`）
守护进程为每个 Station 维护内存送达标记（`cold | delivered | revised`）：
- **冷启动送达（`reason: "cold_start"`）**：当 Station 处于**未激活**状态（无 `starting | running | stopping | waiting_input | idle` 的成员会话）且标记为 `cold` 时，主控对该 Station 发起的第一次成功调用（如 `board_write`、`board_read`、`session_start(station)`）会自动附带完整 `station_context`，并将标记置为 `delivered`。后续激活期内调用不再重复附带，避免浪费主控上下文。
- **修订送达（`reason: "revised"`）**：当激活期内的排队变更完成原子切换时，标记置为 `revised`，并在触发切换的那次调用（如最后一个 `session_close` 或当场切换的 `station_update`）或紧接着的下一次归属调用中自动送达一次新快照全文。
- **自动复位**：当最后一个激活成员转为 `dormant / failed / closed` 使 Station 退出激活期，或守护进程重启时，标记复位为 `cold`。

### 5.3 成员会话每轮 `system` 自动注入与缓存友好设计
成员会话在每轮 `before_agent_start` 时，由 `dist/stations/station-member.entry.js` 经控制通道拉取 `member_context`，按**变化频率从低到高**固定追加四块内容到 `system` 末尾：

```xml
<station id="stn_..." name="dev-loop" revision="rev_0001">
...当前生效的共享 Station 描述快照（激活期内除切换点外字节恒定，保护提示缓存前缀）...
</station>
<station_member agent="coder" session="ses_...">
你是该 Station 的成员 coder。下方已给出 master 看板与你自己看板的当前全文，无需再读取；
你只能修改自己的看板（board_write），需要其他同事的看板时用 board_read。
</station_member>
<master_board version="4" updated_at="...">
...主控 master 看板当前全文...
</master_board>
<your_board version="2" updated_at="...">
...该成员自己看板当前全文...
</your_board>
```

- **看板更新准则**：
  - 成员开工前**无需调用 `board_read(owner="master")`**，直接阅读 `system` 中的 `<master_board>`。
  - 同一轮内多次调用 `board_write` 不会重刷当轮 `system`，提示缓存代价只取决于“两轮之间看板是否变化”，与单轮写入次数无关。因此主控与成员在**推进阶段、完成关键子步、发现卡点或收尾交付时均可随时更新看板**，收尾时必须更新。
  - 看板只写核心结论、文件路径、定稿 `sha256`、测试命令与逐项评审结论（≤16KiB），绝不粘贴长代码或思考过程。

### 5.4 激活期排队增减员（`station_pending`）与自动“一波切入”
在 Station 激活期间调用 `station_update` 修改成员名单或 `STATION.md` 时：
1. **派生排队区**：只要生效快照（`active_revision`）与最新 `CURRENT` 存在净差，主控对该 Station 归属工具的**每一次成功调用**都会持续附带：
   ```json
   "station_pending": {
     "current_revision": "rev_0001",
     "target_revision": "rev_0002",
     "join": ["docs-specialist"],
     "leave": ["reviewer"],
     "rules_changed": false,
     "blocked_by": [
       { "session_id": "ses_02", "agent": "coder", "status": "running", "reason": "busy_turn" },
       { "session_id": "ses_03", "agent": "reviewer", "status": "dormant", "reason": "must_close_to_leave" }
     ]
   }
   ```
2. **自动切换的两条充要条件**：
   - **条件 a（无在途轮次）**：该 Station 无处于 `starting | running | stopping | waiting_input` 或准入中的成员会话（留任成员处于 `idle | dormant | failed` **不阻挡**切换）；
   - **条件 b（离职者已关闭）**：`leave` 名单中的每个预设在该 Station 均已无未关闭的成员会话（必须 `session_close`）。
3. **主控标准处置序列**：一旦看到 `station_pending`，**立即停止派发新轮次** $\rightarrow$ 等待 `busy_turn` 会话收尾（或答复/打断 `waiting_input`）$\rightarrow$ 对 `must_close_to_leave` 的待离职会话调用 `session_close` $\rightarrow$ 守护进程当场原子切换快照并返回 `station_context(reason="revised")` $\rightarrow$ 读完新描述后再向新入职（`join`）成员派单。

---

## 6. 主控放权准则与自适应长轮询策略 (`Waiting Policy`)

1. **彻底放权（Delegate Authority）**：
   - 主控在 `master` 看板写清任务目标、硬边界、定稿 `PLAN.md` 路径与验收条件；
   - 派单 `prompt` 只写目标与看板引用（如 `"按 master 看板定稿实现模块 A，完成后更新你的看板"`），**严禁微操步骤、严禁替下级指定改哪几行代码或替其写检查清单**。
2. **非阻塞优先（Non-blocking First）**：
   - 调用 `session_start` 或 `session_send` 后**不要立即阻塞等待**！先启动其他可并行的独立子 Agent，或处理主控侧可并行的工作。
   - 仅当无其他并行工作可推进时才发起阻塞等待：单个会话用 `session_read(session_id, after=cursor, wait_ms)`；多个成员同时忙碌时用 `session_list(station=..., wait_ms)` 等待最先完成者。
3. **自适应 `wait_ms` 与自然等待直觉（Natural Waiting Instinct）**：
   - `wait_ms` **无上限**，且轮次一旦结束即提前返回（给大 `wait_ms` 在提前完成时零额外耗时）。
   - **起步估值**：调研、架构规划、模块编码设 `60000–120000`（60–120s）；简短追问、小修补、复评设 `20000–40000`（20–40s）。
   - **深水区果断拉长**：若等待以 `return_reason: "timeout"` 返回，且增量历史或 `turn_progress` 显示子 Agent 仍在持续调用工具（`read / grep / edit / write / bash`）、看不到收尾迹象，说明它仍在深水区干活，**下一次 `wait_ms` 必须果断拉长（如 `60s -> 120s -> 240s`），绝不因为“已经跑了一会儿”而缩短**！
   - **`board_write` 本身不是收尾信号**：成员在轮次中途也会调用 `board_write` 同步阶段进展；只有当看板写入内容明确为最终交付结论/测试报告、或动作确已进入最终验证/收尾总结时，才将下一次等待缩短至 `20000–30000`（20–30s）。
   - **游标连续**：每次调用 `session_read` 必须传入上一次返回的 `cursor`（`after=cursor`），绝不在紧密循环中无等待轮询。

---

## 7. 构建产物分离与静默热升级契约 (`src/ -> dist/`)

1. **源码与运行态严格隔离**：
   - 守护进程、薄中继与内置 Pi 扩展全部从 `<ROOT>/dist/` 加载运行，运行期禁止动态 `import()` 内部模块。
   - 首次启动从 `dist/templates/JaXon/` 创建未绑定模型的 `JaXon` 预设。Station 不会自动创建；使用 `station_create` 或控制台按需导入示例。
   - **修改 `src/` 下任何文件不会改变代码指纹，也不会触发守护进程重启**。子 Agent 在本仓库修改 `src/` 或运行 `npm run typecheck`（`tsc --noEmit`）期间，本机运行中的守护进程与会话 100% 稳定。
2. **原子构建发布 (`npm run build` / `scripts/build.mjs`)**：
   - 获取构建锁 `\0jaxon-agents:<sha256(ROOT):build>`；
   - 执行 `tsc -p tsconfig.build.json` 编译至 `.dist-staging/`（`noEmitOnError: true`），编译失败直接非零退出，`dist/` 原封不动；
   - 拷贝非 TS 静态资源，赋予 `index.js` 可执行权限，最后计算全部产物确定性哈希并写入 `.dist-staging/BUILD_INFO.json`（`{ build_id, built_at, content_hash }`）；
   - 通过 `rename(dist, .dist-old)` $\rightarrow$ `rename(.dist-staging, dist)` 原子替换发布，并清理 `.dist-old`。
3. **代码指纹与静默原地重启 (`execWhenQuiet`)**：
   - `computeFingerprint()` = `sha256(dist/BUILD_INFO.json.content_hash + package-lock.json)`。`BUILD_INFO.json` 缺失或交换瞬间视为“无结论”，不标 `outdated`。
   - 守护进程在新 MCP 握手、每 30s 定时检查（先比对 `stat` 元数据）以及每次会话离开忙碌态 / 登录结束 / 操作完成后的 `scheduleRestartCheck()` 中比对指纹。
   - 一旦发现不一致，立即标记 `service_status.outdated = true`，并在**同时满足无忙碌会话（`starting | running | stopping | waiting_input`）、无运行中登录流程、无正在执行的操作**时（长轮询等待不计入忙碌操作），先将 `idle` 会话优雅转为 `dormant`，再原地 `exec` `<ROOT>/dist/daemon/main.js` 完成热升级。

---

## 8. 实战配置与调用轨迹索引 (`examples/`)

- **客户端接入配置**：[`examples/mcp-clients/`](./examples/mcp-clients/)（`codex.toml`、`opencode.json`、`claude-code.json`）
- **Station 拓扑模板**：[`examples/stations/`](./examples/stations/)（`dev-loop`、`parallel-coders`、`research-writer`）
- **Agent 预设范本**：[`examples/agents/`](./examples/agents/)（`planner`、`coder`、`reviewer`、本地免凭据 `local-qwen`、自定义网关 `custom-gateway`）
- **端到端调用轨迹**：
  - [`examples/workflows/01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)
  - [`examples/workflows/02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md)
