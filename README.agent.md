# JaXon Agents — Manual for Master Agents

> 👤 **面向人类开发者的项目导览与快速上手**：[**English (`README.md`)**](./README.md) · [**简体中文 (`README.zh-CN.md`)**](./README.zh-CN.md) · 📦 [**实战示例库 (`examples/`)**](./examples/)
>
> **定位声明**：本手册面向 **主控 Agent（Master Agent，即通过 MCP 前门接入的 Claude Code / Codex / OpenCode 等客户端）**；Station 成员子 Agent 与系统预设 `JaXon` 的契约作为参考章节一并保留。
>
> **单一权威源索引**：本手册与设计基线（`PLAN.md` §0.1 / §0.3 / §23.6）遵循“同一事实只在一处权威声明、其余位置按章节引用”原则：
> - **全局安全与隔离不变量（`I1–I9`）**：见 `§1.4`
> - **MCP 前门工具集（当前实际发布 25 个）与控制台资源**：见 `§2`
> - **三大状态机（Session / Connection / Readiness）**：见 `§3`
> - **结构化错误码与恢复动作**：见 `§4`
> - **Station 看板注入、成员侧工具（`board_read / board_write / cue`）与排队切换**：见 `§5`
> - **主控放权与自适应长轮询策略（`wait_ms`）**：见 `§6`
> - **角色会话换用策略（四档 `session_switch`）与续用权衡**：见 `§7`
> - **`src/ -> dist/` 构建与静默热升级契约**：见 `§8`

---

## 1. 进程拓扑、通信通道与身份边界

### 1.1 运行入口与进程职责（基于 `dist/`）

| 进程 / 入口 | 路径 / 命令 | 生命周期与核心职责 |
|---|---|---|
| **薄中继 (Relay)** | `node <repo>/dist/index.js`（或 `jaxon-agents` 无参） | 随 MCP 客户端生灭。完成首行握手后在 `stdin/stdout` 与守护进程 IPC 端点间透明转发字节流；若守护进程未运行，则以分离方式拉起 `<ROOT>/dist/daemon/main.js` 并自动连接。 |
| **常驻守护进程 (Daemon)** | `node <ROOT>/dist/daemon/main.js` | 全机唯一单例（持有宿主互斥锁），常驻运行。承载 `OperationsCore`、`SessionSupervisor`、`AgentDirectoryStore`、`ConnectionManager`、`ReadinessService`、`StationStore`、`StationActivity`、`BoardStore` 及本地 Web 控制台（默认从 `http://127.0.0.1:7391` 起自动选取可用环回端口）。 |
| **人类 CLI 命令** | `jaxon-agents console \| status`（或 `node <repo>/dist/index.js console \| status`） | 一次性命令：`console` 确保守护进程运行并打印 Web 控制台访问指引（支持 `--json`）；`status` 输出 `service_status` JSON。 |
| **内置 Pi 扩展** | `dist/pi-host/mcp-bridge.entry.js`<br>`dist/stations/station-member.entry.js`<br>`dist/agents/jaxon-admin.entry.js` | 会话启动时通过 `pi -e` 挂载：全员挂载 `mcp-bridge`；Station 成员会话挂载 `station-member`（注入看板上下文并注册成员侧工具，见 `§5.3`）；系统预设 `JaXon` 挂载 `jaxon-admin`。 |

### 1.2 IPC 寻址与首行分流握手

- **IPC 端点**：Linux 下优先使用 `$XDG_RUNTIME_DIR/jaxon-agents/<sha256(ROOT)前16位>.sock`（目录权限 `0700`；无 `XDG_RUNTIME_DIR` 时回退至 `<ROOT>/state/daemon.sock`）。`ROOT` 由运行文件向上定位首个含 `package.json` 的目录。
- **首行握手 JSON**：
  1. **MCP 前门连接**：`{"type":"mcp","fingerprint":"..."}`，后续字节流交由 `StdioServerTransport` 处理标准 MCP JSON-RPC（暴露前门工具集与 `jaxon://console` 资源，权威清单见 `§2`）。
  2. **JaXon 控制连接**：`{"type":"control","identity":"jaxon","fingerprint":"..."}`，供 `JaXon` 会话内的管理工具调用预设与 Station 管理操作。
  3. **Station 成员控制连接**：`{"type":"control","identity":"member","session_id":"...","instance_id":"...","member_token":"..."}`，校验会话三元组通过后开放白名单操作：`member_context`、`board_read`、`board_write` 与 `cue`（见 `§5.3`）。

### 1.3 薄中继透明重连与幂等恢复

- 当守护进程因热升级或重启断开连接时，Relay 自动重连新守护进程，重放已缓存的 `initialize` 请求与 `notifications/initialized` 通知（吞掉重放的 `initialize` 响应）。
- 新守护进程在初始化完成后主动推送 `notifications/tools/list_changed`、`notifications/resources/list_changed` 及已订阅控制台资源的 `notifications/resources/updated`，客户端自动刷新工具与资源视图。
- **切换瞬间的在途请求恢复**：Relay 对断开瞬间的在途请求返回可重试错误 `DAEMON_RESTARTED`（`data: { "retryable": true }`）：
  - **只读操作**（`write: false`）：直接原参重试；
  - **写操作**（`write: true`）：携带原调用的 `client_request_id` 重试，服务端幂等表（`IdempotencyStore`）确保单次执行语义。

### 1.4 主体权限矩阵与全局不变量（`I1–I9`）

| 通道 / 主体 | 凭据管理 (`connection_*` 写操作) | 可用工具集合 | Station 看板写入范围 |
|---|---|---|---|
| **主控 Agent (`front="master"`)** | 由人类在控制台执行（见 `I1`、`I9`） | 前门全部公共 MCP 工具 + `jaxon://console` 资源（见 `§2`） | `owner="master"`（省略 `owner` 时默认 `"master"`） |
| **成员子 Agent (`front="member"`)** | — | 会话内扩展注册的 3 个成员侧工具：`board_read`、`board_write`、`cue`（见 `§5.3`） | 自身所属角色的看板（由会话身份绑定） |
| **内置管家 `JaXon` (`front="jaxon"`)** | 只读查询 `connection_list` | `agent_*`、`connection_list`、`station_*` | 管理预设与 Station 配置 |
| **人类 (`front="human"`，Web 控制台)** | 完整权限（创建、重登、测试、删除连接与 MCP 凭据） | 全部公共操作与控制台内部管理操作 | 可读写、清空任意看板（记录 `updated_by.kind = "human"`） |

**全局安全与隔离不变量（`I1–I9`，全文唯一权威声明，后续章节直接引用编号）**：

| 编号 | 不变量定义 |
|---|---|
| **`I1` 凭据保密** | 凭据与令牌仅存于 `0600` 权限保护的 `state/connections/<id>/auth.json` 及受控连接存储中；MCP 工具返回、Resource、日志、成员 `system`、浮窗与控制台界面仅呈现脱敏值或连接引用。 |
| **`I2` 控制台边界** | Web 控制台仅监听本机回环地址（`127.0.0.1`），静态资源同源加载（CSP）；控制台入口指引仅包含地址与命令。 |
| **`I3` 看板与 `cue` 方向** | `board_write` 仅执行原子落盘并递增 `version`，看板内容不自动触发任何会话调度；`master` 是所有看板的读者，`cue` 仅在 Station 成员之间流动。 |
| **`I4` 会话开闭归主控** | 会话的创建与关闭由主控操作发起（`session_start` / `session_close`）；成员侧工具与 `cue` 对会话数量无写权限（`cue` 不新开会话）。 |
| **`I5` 元数据隔离** | `session_switch`（存储键 `jaxonSessionSwitch`）仅由 JaXon 读写供主控参考；`Pi` 会话请求字节、就绪检测键与成员 `system` 与其取值无关。 |
| **`I6` 前缀稳定** | 会话内 `system` 前缀在常态轮次间保持字节稳定，仅在显式重冻事件（如硬边界变更、上下文压缩、实例重启或 Station 规则切换）时更新。 |
| **`I7` 源对象守恒** | 只读视图（活动图、`session_list` 等待、`session_read`）与克隆操作（`agent_duplicate`）仅读取源对象，源对象自身状态与字节保持原样。 |
| **`I8` 验收隔离** | 隔离测试与验收在独立台架中进行，主工作区与常驻生产实例保持只读。 |
| **`I9` 发布与凭据归人类** | 外部账号登录、API Key 录入与真实 npm 发布操作由人类执行。 |

---

## 2. MCP 工具完整契约（前门 25 个工具）与控制台资源

> **工具总数唯一权威声明**：当前实际发布的 MCP 前门工具集（`tools/list`，对应 `src/ops/catalog.ts` 的 `operationDefs`）共 **25 个工具**（会话 7 + 内置管家 1 + 预设 7 + 连接与状态 2 + Station 与看板 8）。所有 `write: true` 的工具均支持可选幂等键 `client_request_id?: string`；参数带 `*` 表示必填。
> *(注：`PLAN.md` §23 规划的 `station_duplicate` 与 `session_duplicate` 处于「计划中」，当前版本尚未实现，前门工具总数以本节发布的 25 个为准。)*

### 2.1 会话生命周期工具（7 个）

| 工具名 | 读写 | 参数签名 | 返回结构 (`structuredContent`) 与核心语义 |
|---|---|---|---|
| `session_start` | 写 | `*agent: string`（非 `"JaXon"`）<br>`*workspace: string`（绝对路径）<br>`*prompt: string`<br>`attachments?: Attachment[]`<br>`task_id?: string`<br>`station?: string`（Station ID 或名称）<br>`seat?: "claim" \| "renew" \| "none"`<br>`client_request_id?: string` | `{ session_id, turn_id, task_id, workspace, preset_revision, status, leaf_id, station?, renewed_from?, station_context?, station_pending?, station_hint? }`<br>• 启动已就绪（`ready`）预设并冻结当前版本快照。<br>• **`seat` 语义**（传入 `station` 时生效）：省略或传 `"claim"` 占用该角色的延续主席位；传 `"none"` 启动不占主席位的干净并行会话；传 `"renew"` 关闭并替换处于非忙碌态（`idle \| dormant \| failed`）的陈旧席位会话，同时保留该角色看板并返回 `renewed_from`。 |
| `session_read` | 读 | `*session_id: string`<br>`after?: string`（上次返回的 `cursor`）<br>`wait_ms?: number`（`>= 0`，无上限）<br>`wait_until?: "turn_end" \| "change"`（默认 `"turn_end"`）<br>`at_leaf?: string`<br>`include_inline_images?: boolean`<br>`include_thinking?: boolean`（默认 `false`） | `{ status, turn_id, last_turn_outcome, error_code?, leaf_id, pending_request, history, history_reset, turn_progress, return_reason, waited_ms, usage, screen?, cursor }`<br>• **默认剔除 `thinking`**：`include_thinking` 默认为 `false`，`history` 自动剥离推理块并通过每条消息的 `thinking_omitted` 计数（`usage` 仍包含推理 token）；仅在确需排查子 Agent 推理过程时显式传 `true`，日常保持默认以精简主控上下文。<br>• `return_reason`: `"turn_end" \| "waiting_input" \| "not_busy" \| "timeout" \| "change"`。 |
| `session_send` | 写 | `*session_id: string`（非 `JaXon` 会话）<br>`*prompt: string`<br>`attachments?: Attachment[]`<br>`delivery?: "queued" \| "steer"`（默认 `"queued"`）<br>`resolve_unknown_turn?: { turn_id: string, action: "retry" \| "abandon" }`<br>`client_request_id?: string` | `{ turn_id, status, leaf_id, delivery: "started" \| "queued" \| "steered", queued?, queue_position?, steered_turn_id?, steered_turn_outcome?, station_context?, station_pending? }`<br>• 会话处于 `idle \| dormant \| failed` 时立即开始新轮次（`delivery: "started"`；`dormant` 自动挂载原 `session.jsonl` 唤醒）。<br>• **忙碌会话投递语义**：会话忙碌时默认排队（`delivery: "queued"`），当前轮结束后按序自动执行；传 **`delivery: "steer"`** 则立即打断当前轮次、保留已有历史并优先启动本条新指令（`delivery: "steered"`）。 |
| `session_reply` | 写 | `*session_id: string`<br>`*request_id: string`<br>`*answer: { confirm?: boolean, select_index?: number, text?: string }`<br>`client_request_id?: string` | `{ accepted: boolean, status }`<br>• 当会话处于 `waiting_input` 时，按 `pending_request` 所需字段答复阻塞式 TUI 交互提示。 |
| `session_interrupt` | 写 | `*session_id: string`<br>`*turn_id: string`<br>`client_request_id?: string` | `{ status, last_turn_outcome? }`<br>• 中止指定 `turn_id` 的当前轮次并**清空排队消息**，不启动新轮次（若需打断并改派新指令，使用 `session_send(delivery="steer")`）。 |
| `session_close` | 写 | `*session_id: string`<br>`client_request_id?: string` | `{ status: "closed", leaf_id, total_usage, station_context?, station_pending? }`<br>• 发送 `/quit` 优雅退出并终止进程；关闭后历史与 `total_usage` 仍可读。若关闭的是阻碍 Station 切换的最后一个待离职会话，当场完成切换并返回 `station_context(reason="revised")`。 |
| `session_list` | 读 | `agent?: string`<br>`status?: string`<br>`task_id?: string`<br>`session_ids?: string[]`<br>`station?: string`<br>`seat?: boolean`<br>`wait_ms?: number`（`>= 0`，无上限）<br>`wait_any?: boolean`（默认 `false`） | `{ sessions: [{ session_id, agent, status, turn_id, task_id, workspace, station?: { station_id, name, revision, seat, session_switch }, turn_progress?, context?, pending_cues?, ... }], wait: { result: "snapshot" \| "woken" \| "timeout", requested_ms, waited_ms, mode: "none" \| "narrowed" \| "any", reason?, woken_by?, pending?, not_found?, hint? }, snapshot_at, station_context?, station_pending? }`<br>• **快照与等待分离**：仅当传入收窄条件（`agent`、`task_id` 或 `session_ids`；`station` 与 `seat` 仅过滤列表范围、不构成收窄）时，`wait_ms > 0` 才会按收窄集合等待（`mode: "narrowed"`）；未收窄时默认立即返回快照（`result: "snapshot", reason: "no_narrowing"`），显式传 `wait_any: true` 才会等待过滤范围内的任意忙碌会话（`mode: "any"`）。<br>• 目标集合中任一忙碌会话队列排空回到 `idle / dormant`、进入 `waiting_input`（`reason: "needs_input"`）、进入 `failed` 或被关闭时立即唤醒返回；需等待集合全部完成时，循环调用直至 `wait.pending` 为空。 |

**多模态输入附件 (`Attachment`) 格式**：
- `{"type": "image_file", "path": "./rel/or/abs.png"}` 或 `{"type": "text_file", "path": "./rel/or/abs.txt"}`（相对 `workspace` 解析，真实路径位于 `workspace` 内；单文本 ≤1MB）
- `{"type": "image_base64", "mime_type": "image/png" | "image/jpeg" | "image/webp" | "image/gif", "data": "<base64>"}`（单张 ≤10MB；单次附件合计 ≤25MB）

### 2.2 内置预设管家工具（1 个）

| 工具名 | 读写 | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `ask_jaxon` | 写 | `*text: string`<br>`attachments?: Attachment[]`（绝对路径）<br>`session_id?: string`<br>`resolve_unknown_turn?: { turn_id: string, action: "retry" \| "abandon" }`<br>`client_request_id?: string` | `{ session_id, turn_id, status, leaf_id }`<br>• 启动或续聊内置管理角色 `JaXon`（工作目录为 `<ROOT>/agents/`），用自然语言创建/更新 Agent 预设与 Station 预设；随后通过 `session_read(session_id, wait_ms)` 读取执行结果。 |

### 2.3 Agent 预设与就绪检测工具（7 个）

| 工具名 | 读写 | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `agent_list` | 读 | `{}` | `{ agents: [{ name, description, revision, connection, readiness, session_switch? }] }`（成员预设返回生效的 `session_switch`，见 `§7`） |
| `agent_get` | 读 | `*name: string` | `{ name, description, preset_id, revision, connection, session_switch?, files, mcp_credentials_configured, revisions, readiness }`<br>• `files` 中的敏感凭据字段（匹配 `key\|token\|secret\|password\|authorization\|headers\|env`）自动脱敏为 `"***"`。 |
| `agent_create` | 写 | `*name: string`（`^[A-Za-z0-9_-]+$`）<br>`*description: string`<br>`provider?: string`<br>`model?: string`<br>`connection?: string \| null`<br>`thinking?: string`（默认 `"medium"`）<br>`tools?: string[]`<br>`instructions?: string`（写入 `APPEND_SYSTEM.md`）<br>`files?: Record<string, string \| null>`<br>`session_switch?: "strictly_eager" \| "eager" \| "balanced" \| "conservative" \| null`<br>`client_request_id?: string` | `{ name, preset_id, revision: "rev_0001", readiness, session_switch }`<br>• 创建预设并自动启动后台就绪检测；绑定 Custom 连接时自动生成 `models.json` 并同步 `defaultProvider / defaultModel`。 |
| `agent_duplicate` | 写 | `*source: string`<br>`*name: string`<br>`description?: string`<br>`from_revision?: string`<br>`instructions?: string`<br>`tools?: string[]`<br>`thinking?: string`<br>`model?: string`<br>`connection?: string \| null`<br>`patch?: Record<string, string \| null>`<br>`session_switch?: "strictly_eager" \| "eager" \| "balanced" \| "conservative" \| null`<br>`client_request_id?: string` | `{ name, preset_id, revision: "rev_0001", readiness, session_switch, not_copied: { mcp_auth: string[] } }`<br>• 基于源预设版本派生新预设（默认继承源预设的 `session_switch` 与共享模型连接；MCP 专属鉴权不复制）。检测键未变时直接继承 `ready` 状态。源为 `"JaXon"` 时需显式提供 `instructions`。 |
| `agent_update` | 写 | `*name: string`<br>`patch?: Record<string, string \| null>`（`null` 删除文件）<br>`description?: string`<br>`connection?: string \| null`（`null` 解绑）<br>`session_switch?: "strictly_eager" \| "eager" \| "balanced" \| "conservative" \| null`（`null` 恢复默认 `"balanced"`）<br>`from_revision?: string`<br>`expected_rev?: string`<br>`client_request_id?: string` | `{ name, preset_id, revision, description, readiness, session_switch? }`<br>• 发布不可变新版本 `rev_xxxx`（或从 `from_revision` 回滚），已运行会话保持原版本快照；单独修改 `session_switch` 保持原 `readiness` 不变。 |
| `agent_delete` | 写 | `*name: string`（非 `"JaXon"`）<br>`expected_rev?: string`<br>`client_request_id?: string` | `{ deleted: true, preset_id }` |
| `agent_test` | 读 | `*name: string`<br>`wait_ms?: number`（`>= 0`，无上限） | `{ readiness, last_test }`（触发或等待真实一次性 `Pi` 就绪探针）。 |

### 2.4 连接、服务状态工具（2 个）与控制台 MCP 资源

| 工具 / 资源 | 类型 | 参数 / URI | 返回结构与核心语义 |
|---|---|---|---|
| `connection_list` | 读工具 | `{}` | `{ connections: [{ connection_id, label, provider, method, protocol?, base_url?, model_id?, status, generation, created_at, updated_at, last_check?, used_by }] }`（仅含脱敏元数据）。 |
| `service_status` | 读工具 | `{}` | `{ version, fingerprint, outdated, console_url, sessions }` |
| `jaxon://console` | MCP Resource | `jaxon://console`<br>`jaxon://console/stations/{station}` | 返回 JSON（含 `console_url`，Station 模板额外返回 `station_url`），支持 `resources/subscribe` 订阅端口更新。需要人类操作控制台时，主控从 `jaxon://console` 或 `service_status.console_url` 读取地址并转告对应页面链接（人类亦可直接运行 `jaxon-agents console`）。Resource 独立于 MCP 工具集（见 `I1`、`I2`）。 |

### 2.5 Station 协作站与看板工具（8 个）

| 工具名 | 读写 | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `station_search` | 读 | `query?: string`（匹配名称、`station_id`、`DESCRIPTION` 与 `STATION.md`；省略则列出全部） | `{ stations: [{ station_id, name, description, agents, revision, active, active_revision?, active_members, has_pending }] }` |
| `station_get` | 读 | `*station: string`（Station ID 或名称）<br>`revision?: string` | `{ station_id, name, description, revision, active, active_revision?, revisions, agents: [{ name, readiness, session_switch }], members: [{ session_id, agent, status, in_roster }], station_md, station_context, station_pending?, lint: { missing_sections: string[] } }` |
| `station_create` | 写 | `*name: string`<br>`*description: string`（单行非空）<br>`*station_md: string`（≤16KiB）<br>`*agents: string[]`（非空、唯一、皆为已存在成员预设）<br>`client_request_id?: string` | `{ station_id, name, revision: "rev_0001", lint }`<br>• 采用 `z.strictObject` 校验，仅接受自然语言规则 `station_md` 与成员名单 `agents`。 |
| `station_update` | 写 | `*station: string`<br>`description?: string`<br>`station_md?: string`<br>`agents?: string[]`<br>`from_revision?: string`<br>`expected_rev?: string`<br>`client_request_id?: string` | `{ station_id, revision, takes_effect: "now" \| "switched" \| "queued" \| "no_change", lint, station_context?, station_pending? }`<br>• 激活期切换规则见 `§5.4`。 |
| `station_delete` | 写 | `*station: string`<br>`expected_rev?: string`<br>`client_request_id?: string` | `{ deleted: true, station_id }`（需该 Station 下所有成员会话均已 `closed`）。 |
| `board_read` | 读 | `*station: string`<br>`owner?: string`（预设名或 `"master"`） | • 省略 `owner`：`{ boards: [{ owner, version, bytes, updated_at, updated_by, owner_active, owner_session_id?, in_roster }], station_context?, station_pending? }`<br>• 指定 `owner`：`{ board: { owner, content, version, updated_at, updated_by }, station_context?, station_pending? }` |
| `board_write` | 写 | `*station: string`<br>`owner?: string`（MCP 前门固定为 `"master"`）<br>`*content: string`（≤16KiB Markdown）<br>`expected_version?: number`（非负整数乐观锁）<br>`client_request_id?: string` | `{ owner, version, station_context?, station_pending? }`<br>• 原子替换 `master` 看板内容并递增 `version`（写空字符串即清空）。看板仅存储状态与结论，不自动触发任何会话动作。 |
| `board_clear` | 写 | `*station: string`<br>`owners?: string[]`（默认全部）<br>`client_request_id?: string` | `{ cleared: string[], skipped: [{ owner, reason: "owner_active" }], station_context?, station_pending? }`<br>• 清空无活跃会话的看板；当前有活跃会话的成员看板列入 `skipped`。 |

---

## 3. 三大状态机与联动契约

### 3.1 会话状态机（Session）

- **状态枚举 (`status`)**：
  - **忙碌激活态**：`starting`、`running`、`stopping`、`waiting_input`（若会话存在排队消息 `queued_turns > 0`，当前轮定稿后立即衔接启动下一条排队消息，直至队列排空才进入 `idle`）。
  - **静默激活态**：`idle`（Pi 进程存活；空闲满 5 分钟或守护进程静默热升级前自动发送 `/quit` 转为 `dormant`）。
  - **非激活保留态**：`dormant`（进程已退出，磁盘 `session.jsonl` 保留，调用 `session_send` 或被 `cue` 唤醒时自动挂载恢复）、`failed`（异常中断或投递未知，可通过 `session_send` 恢复）。
  - **终态**：`closed`（由 `session_close` 或 `session_start(seat="renew")` 触发，释放进程与席位占用）。
- **轮次结局 (`last_turn_outcome`)**：`completed` | `aborted` | `model_error` | `max_tokens`。
  - 轮次以 `model_error` 结束时，守护进程在进入 `idle` 前自动对所绑连接执行核实性健康检查（≤15s）：若确认为凭据失效，将连接置为 `expired` 并写入 `error_code: "AUTH_EXPIRED"`。
- **两道启动与续用门禁**：
  - **G1（`session_start` / 新建 `ask_jaxon`）**：校验凭据有效（本地免凭据端点除外）且 `readiness === "ready"`。
  - **G2（`session_send` / 续聊 `ask_jaxon`）**：校验该会话冻结快照所绑连接处于 `active` 状态。
- **三态投递与崩溃恢复**：
  - 每轮指令投递依次记录 `staged`（落盘意图）$\rightarrow$ `dispatched`（写入终端）$\rightarrow$ `persisted`（在 `session.jsonl` 观测到对应 `user` 条目）。
  - 守护进程若在 `staged` 阶段重启，自动重投；若在 `dispatched` 后、未 `persisted` 前崩溃，会话标记为 `DELIVERY_UNKNOWN`，下次 `session_send` 需传入 `resolve_unknown_turn: { turn_id, action: "retry" | "abandon" }`。

### 3.2 连接状态机（Connection）与本地免凭据端点

- **连接状态 (`status`)**：`active` | `expired`。健康检查超时等无明确结论的情形保持原状态不变。
- **安全登录更新不变量**：人类在控制台发起的登录流程先在隔离临时目录通过 `pi auth check` 验证可用，随后在文件锁内原子替换 `state/connections/<id>/auth.json`（`0600` 权限）。
- **Custom 兼容连接**：持久化 `protocol`（`"openai" | "anthropic" | "google"`）、`base_url` 与 `model_id`；绑定到预设时自动生成对应的 `models.json`（映射为 `openai-completions`、`anthropic-messages`、`google-generative-ai`）。
- **本地免凭据端点 (`hasLocalModelEndpoint`)**：预设未绑定连接，但 `models.json` 中 `providers[defaultProvider].baseUrl` 指向 `localhost`、`127.x.x.x` 或 `[::1]` 且不含鉴权配置时，系统直接执行真实 Pi 就绪检测，通过后置为 `ready`。

### 3.3 预设就绪状态机（Agent Readiness，实时推导）

按检测键 `(sha256(defaultProvider + defaultModel + defaultThinkingLevel + models.json), connection_id | "none")` 匹配最近一次探针结果（`session_switch` 不参与检测键），按序推导：
1. 未设置 `defaultProvider` 或 `defaultModel` $\rightarrow$ **`draft`**
2. 绑定了 `expired` 连接，或未绑定连接且非本地免凭据端点 $\rightarrow$ **`degraded`**
3. 当前检测键正在执行探针 $\rightarrow$ **`testing`**
4. 当前检测键探针结果为 `passed: true` $\rightarrow$ **`ready`**
5. 当前检测键探针结果为 `passed: false` $\rightarrow$ **`test_failed`**
6. 当前检测键尚无探针记录 $\rightarrow$ **`draft`**（同时自动触发后台探针并转为 `testing`）

---

## 4. 结构化错误码与确定性恢复动作

所有错误均以 `{ error: { code, message, ...details } }` 返回，主控按 `error.code` 分支处理：

| 错误码 (`error.code`) | 触发条件 | 附带字段 (`details`) 与主控恢复动作 |
|---|---|---|
| `NEEDS_HUMAN_AUTH` | 门禁 G1 / G2 缺少有效连接或连接已 `expired` | `{ agent, provider, connection_id, console_url, user_action, resume: { operation, arguments } }`<br>**恢复动作**：将 `console_url` 与 `user_action` 转告人类；人类在浏览器控制台完成配置后，直接使用 `resume.operation` 与 `resume.arguments` 原参重试。 |
| `AGENT_NOT_READY` | 预设 `readiness` 为 `draft \| testing \| test_failed` | `{ readiness, reason, hint: "agent_test" \| "agent_update" }`<br>**恢复动作**：`testing` 或本地服务刚就绪时调 `agent_test(name, wait_ms)` 等待变为 `ready`；配置有误时调 `agent_update` 修正。 |
| `AUTH_EXPIRED` | 轮次因 `model_error` 结束且核实连接凭据失效 | 出现在 `session_read.error_code`；下一次 `session_send` 将返回带 `resume` 的 `NEEDS_HUMAN_AUTH`，交由人类重登后恢复。 |
| `DAEMON_RESTARTED` | 请求在途时守护进程重启 | `{ retryable: true }` —— 按 `§1.3` 重试（写操作复用原 `client_request_id`）。 |
| `DELIVERY_UNKNOWN` | 上一轮在 `dispatched` 与 `persisted` 之间遭遇崩溃 | `{ session_id, turn_id }` —— 先 `session_read` 核对末尾历史，再调用 `session_send(..., resolve_unknown_turn: { turn_id, action: "retry" \| "abandon" })`。 |
| `SESSION_BUSY` | 会话排队队列已满，或对忙碌中的 `JaXon` 会话发起并发请求 | `{ queue_length?, limit? }` —— 用 `session_read(wait_ms)` 等待轮次推进，或用 `session_send(delivery="steer")` / `session_interrupt` 处置。 |
| `STATION_AGENT_TAKEN` | `session_start` 使用默认 `seat="claim"` 时，该角色已有未关闭的主席位会话 | `{ station_id, agent, session_id, status, options, advice }`<br>**恢复动作**：三选一（见 `§2.1 session_start`）：用返回的 `session_id` 调 `session_send` 续用；传 `seat="renew"` 替换陈旧席位；传 `seat="none"` 开独立并行会话。 |
| `STATION_SEAT_BUSY` | `session_start(..., seat="renew")` 时当前席位会话正处于忙碌态 | `{ session_id, status }` —— 先等待当前轮结束，或对该 `session_id` 调用 `session_send(delivery="steer")` / `session_interrupt`。 |
| `STATION_SESSION_LIMIT` | 同一角色下 `seat="none"` 独立会话数量已达上限 | `{ limit, sessions }` —— 复用或关闭 `sessions` 中已完成的独立会话后再启动。 |
| `AGENT_NOT_IN_STATION` | `session_start(station)` 的角色不在当前生效名单中 | `{ station_id, agent, agents, station_pending? }` —— 若含 `station_pending`，按 `§5.4` 完成排队切换后再启动。 |
| `STATION_NOT_FOUND` / `STATION_INVALID` / `STATION_AGENT_NOT_FOUND` / `STATION_IN_USE` | Station 不存在、配置不合 Schema、引用未知预设、或删除时仍有未关闭会话 | 按提示修正参数，或先对 `sessions` 逐一执行 `session_close`。 |
| `BOARD_FORBIDDEN` / `BOARD_VERSION_CONFLICT` / `BOARD_TOO_LARGE` | 看板写入超出自身权限范围、`expected_version` 冲突或内容超 16KiB | `{ owner, current_version?, bytes?, limit? }` —— 重新 `board_read` 获取最新看板内容，合并有效结论并精简后重写。 |
| `REVISION_CONFLICT` | `agent_update / station_update` 的 `expected_rev` 不匹配 | `{ current_revision }` —— 重新 `agent_get / station_get` 后基于最新 revision 更新。 |

---

## 5. Station 协作站、看板注入、成员侧工具与排队切换协议

### 5.1 角色席位（Seat）、独立会话与共享角色看板

1. **席位会话与独立并行会话**：每个角色预设在 Station 中拥有一个主**席位会话**（`seat="claim"`）并支持开启多个**独立并行会话**（`seat="none"`），参数语义见 `§2.1 session_start`。需要同类角色并行处理独立工作时直接使用 `session_start(seat="none")`；`agent_duplicate` 克隆预设用于需要不同指令、不同工具集或不同模型连接的场景。
2. **同角色共用一块看板**：同一角色下的所有会话（含主席位与 `seat="none"` 独立会话）共享同一块 `<your_board>`。当同角色存在并行会话时，服务端自动启用版本校验，成员在改写看板前以最新看板内容为底合并结论。
3. **主控裁决驱动**：看板用于沉淀状态、结论与文件路径指针；推进阶段、回环或换会话均由主控结合看板信息裁决发起。

### 5.2 冷启动与修订描述送达（`station_context`）

守护进程为每个 Station 维护送达状态（`cold | delivered | revised`）：
- **冷启动送达（`reason: "cold_start"`）**：当 Station 处于未激活态且标记为 `cold` 时，主控对该 Station 的第一次成功调用自动附带完整 `station_context`，随后置为 `delivered`，激活期内后续调用不再重复附带。
- **修订送达（`reason: "revised"`）**：激活期内排队变更完成原子切换时，当次调用（或紧随其后的第一次归属调用）自动附带更新后的 `station_context(reason="revised")`。
- **复位**：当 Station 内所有激活成员均转为 `dormant / failed / closed` 退出激活期，或守护进程重启时，状态复位为 `cold`。

### 5.3 成员会话每轮 `system` 自动注入与成员侧专属工具（不占前门）

成员会话在每轮启动前（`before_agent_start`），由 `dist/stations/station-member.entry.js` 拉取 `member_context` 并消费当前收件箱中的待处理 `cue`，按以下固定结构追加到 `system` 末尾：

```xml
<station id="stn_..." name="dev-loop">
...当前生效的共享 Station 描述与 STATION.md 规则...
</station>
<station_member agent="coder" session="ses_..." seat="true">
...角色身份、共享看板合并提示与 cue 使用说明...
</station_member>
<master_board>
...主控 master 看板当前全文...
</master_board>
<your_board>
...该角色看板当前全文...
</your_board>
<station_metadata station_revision="rev_0001" master_board_version="4" your_board_version="2" />
<cues>
from=reviewer session=ses_... seat=true at=2026-... board=reviewer version=3 message="Review notes updated"
</cues>
```

**成员侧注册的 3 个专属工具**（仅在成员会话内部可见，位于 `§2` 前门工具集之外）：

| 成员工具名 | 参数签名 | 核心语义与联动机制 |
|---|---|---|
| `board_read` | `owner?: string` | 省略 `owner` 时列出 Station 所有看板元数据及当前 `pending_cues`；传入同事角色名时读取该同事看板全文（`master` 看板与自身角色看板已在 `system` 中注入，直接阅读即可）。 |
| `board_write` | `*content: string`（≤16KiB）<br>`expected_version?: number` | 更新自身所属角色的看板（见 `I3`）。成员在完成阶段性子步、遇到卡点或收尾交付时更新核心结论与文件引用。 |
| `cue` | `*to: string[]`（1–8 个目标角色名或成员 `session_id`）<br>`message?: string`（可选单行原因，≤100 Unicode 字符） | **同事间平级看板提醒**（见 `I3`、`I4`）：成员先将结论与指针写入自身看板，再发 `cue` 提醒相关同事查阅（`master` 读取所有看板，不属于 `cue` 目标）。<br>• **目标解析（无会话不新开，遵循 `I4`）**：指定角色名且该角色有未关闭会话时，广播给该角色的这些会话；若目标角色当前没有未关闭会话（含对自身角色发 `cue` 但无其他同伴会话），记入 `skipped: "no_session"`（不新开会话，若全部目标均未送达则返回 `CUE_NOT_DELIVERED`，由成员写在看板上交主控开会话）；指定显式 `session_id` 时投递给该会话。<br>• **空闲唤醒与忙碌排队**：目标会话处于 `idle / dormant` 时立即唤醒执行一轮对齐（`failed` 会话不唤醒）；目标正在忙碌时收入其收件箱，待下一轮开始时通过 `<cues>` 注入。<br>• **防循环跳数上限（`hop >= 5`）**：每次由 `cue` 唤醒的轮次递增跳数 `hop`；当 **`hop >= 5`**（`CUE_HOP_LIMIT = 5`）时，后续 `cue` **仅注入目标下一轮的 `<cues>` 收件箱而不触发自动唤醒**（标记 `wake: "hop_limit"`），配合单会话冷却（60s）与唤醒配额（单会话 6次/h、全站 20次/h）保持协作收敛。 |

### 5.4 激活期排队增减员（`station_pending`）与原子切换

在 Station 激活期间调用 `station_update` 修改成员名单或 `STATION.md` 时：
1. **排队提示**：若当场存在阻碍切换的会话，返回 `takes_effect: "queued"`，并在后续该 Station 的工具结果中持续附带 `station_pending: { current_revision, target_revision, join, leave, rules_changed, blocked_by }`（其中 `blocked_by` 列出 `reason: "busy_turn"` 的在途忙碌会话与 `reason: "must_close_to_leave"` 的待离职未关闭会话）。
2. **自动切换条件**：一旦满足 **① 该 Station 无在途忙碌轮次**（留任成员处于 `idle | dormant | failed` 可直接切换）且 **② `leave` 名单中的待离职成员会话均已 `session_close`**，守护进程立即原子切换生效快照并返回 `station_context(reason="revised")`。
3. **主控处置步骤**：看到 `station_pending` 后暂停派发新轮次 $\rightarrow$ 等待 `busy_turn` 会话收尾 $\rightarrow$ 对 `must_close_to_leave` 会话调用 `session_close` $\rightarrow$ 读取返回的 `station_context(reason="revised")` 后向新成员派单。

---

## 6. 主控放权准则与自适应长轮询策略 (`Waiting Policy`)

1. **目标级放权（Delegate Authority）**：
   - 派单前在 `master` 看板写清任务目标、硬边界、定稿 `PLAN.md` 路径与验收标准；
   - `session_start` / `session_send` 的 `prompt` 传递目标、边界与看板引用，将如何规划、如何写代码、如何审校或测试交给各专业角色自主完成。
2. **并行优先，最后阻塞（Non-blocking First）**：
   - 发出 `session_start` 或 `session_send` 后，先启动其他可并行的独立子 Agent 或处理主控侧工作；
   - 无其他并行工作可推进时再进入等待：单会话使用 `session_read(session_id, after=cursor, wait_ms)`；多会话并发时使用 `session_list` 配合收窄条件（`agent` / `task_id` / `session_ids`）或 `wait_any: true` 加 `wait_ms`（详见 `§2.1 session_list`）。
3. **自适应 `wait_ms`（Natural Waiting Instinct）**：
   - `wait_ms` 无上限，轮次一旦结束、进入 `waiting_input` 或失败即刻提前返回。
   - **起步估值**：调研、架构规划、模块编码设 `60000–120000`（60–120s）；简短追问、小修补、复评设 `20000–40000`（20–40s）。
   - **深水区果断拉长**：当等待以 `timeout` 返回，且增量历史或 `turn_progress` 显示子 Agent 仍在持续调用工具（`read / grep / edit / write / bash`）推进实现时，将下一次 `wait_ms` 果断拉长（如 `60s -> 120s -> 240s`）；成员在轮次中途调用 `board_write` 同步阶段进展属于正常过程，待观察到进入最终验证或收尾总结时再将等待缩至 `20000–30000`（20–30s）。
   - **游标连续**：每次续读传入上次返回的 `after=cursor`；若客户端侧等待超时，携带同一 `cursor` 重新调用即可。

---

## 7. 何时该让角色换新会话：四档会话换用策略 (`session_switch`) 与续用权衡

### 7.1 属性定位

每个成员预设可配置 `session_switch: "strictly_eager" | "eager" | "balanced" | "conservative"`（缺省为 `"balanced"`，随预设版本化保存在 `settings.json` 的 `jaxonSessionSwitch` 键中；参数契约见 `§2.3`）。主控可在 `agent_list`、`agent_get`、`station_get.agents` 与 `session_list` 条目的 `station.session_switch` 中直接查看该角色的建议档位。该属性是供主控裁决参考的纯元数据，不注入成员 `system`，也不触发守护进程自动开/关会话。

### 7.2 四档策略定义与主控判断准则 (`strictly_eager / eager / balanced / conservative`)

| 档位 (`session_switch`) | 控制台标签 | 会话换用粒度（主控参考建议） | 主控判断准则（何时 `session_send` 续用 vs 何时新开会话） | 典型适用角色 |
|---|---|---|---|---|
| **`strictly_eager`** | `Strictly eager` | **一个任务一个会话** | 每次派发独立任务时开启新会话（`session_start(seat="renew")` 或新开会话），上一任务结论靠看板与文件交接。 | 独立代码评审（`reviewer`）、隔离测试验收（`sol-test`）、单次专项审计 |
| **`eager`** | `Eager` | **一个场景 / 一个版本一个会话** | 在**同一场景或同一版本**内的子任务、追问与小修补直接复用同一会话（`session_send`）；切换到新场景或下一版本时换开新会话并由看板交接。 | 按版本迭代的验证、分场景调研、阶段性专项角色 |
| **`balanced`**（默认） | `Balanced` | **持续复用，仅当混入过多不同版本的冗余数据致上下文混乱时才考虑换** | 常态下持续复用同一会话；**仅当会话历经多轮不同版本变更、历史中混入太多旧版本的冗余数据导致上下文混乱（如混淆新旧接口、受废弃方案干扰）时**，才考虑新开会话并通过看板交接。 | 架构规划（`planner`）、文档与示例主笔（`writer`）、通用研发与主力编码 |
| **`conservative`** | `Conservative` | **除非明确指定，否则不考虑换** | 始终保持复用同一会话（`session_send`），**除非人类或主控显式指定换会话**（或会话底层损坏无法恢复），否则持续复用。 | 长周期核心生产编码、深水区跨模块重度实现与复杂排障 |

### 7.3 续用 vs 新开的权衡与执行步骤

主控在决定对已有成员会话调用 `session_send`（续用）还是 `session_start(seat="renew")`（换新）时，核心是权衡**「上下文连续性与热缓存收益」**与**「跨版本历史噪音代价」**：
- **续用（`session_send`）**：保留角色对代码库结构与改动脉络的完整记忆并命中提示缓存（$\text{续用成本} \approx \text{历史 Token} \times \text{缓存读价} \times \text{后续轮数}$）；适合同任务追问、同版本修补以及 `balanced / conservative` 角色的常态推进。
- **新开（`seat="renew"` 或新开会话）**：剥离多版本更迭积累的过期历史噪音，让成员依据最新 `<master_board>`、`<your_board>` 与定稿文件干净起步（$\text{新开成本} \approx (\text{看板交接} + \text{重读文件 Token}) \times \text{缓存写价}$）；适合 `strictly_eager` 的每单独立审校/测试、`eager` 的跨版本切换，以及 `balanced` 出现跨版本上下文混乱时的重置。

> **主控权衡口诀**：
> - **`strictly_eager` 按单换，`eager` 按版本/场景换；**
> - **`balanced` 常态只管续，唯有跨版冗余致乱才换；**
> - **`conservative` 一路续到底，非明确指定不换。**

**主控裁决步骤**：
1. 从 `session_list`（`station.session_switch`）或 `station_get.agents` 查看目标角色档位；
2. 对照 `§7.2` 表判断本次派单选择**续用**（直接调 `session_send`）还是**新开**（确认上一轮结论与文件路径已在看板就绪后，调 `session_start(..., seat="renew")` 替换陈旧席位或直接新开会话，以看板完成交接）；
3. **裁决权归属主控**：是否换会话由主控结合角色档位与现场情况统一裁决；成员子 Agent 若察觉上下文受多版本旧数据干扰，可在看板记录情况供主控参考。

---

## 8. 构建产物分离与静默热升级契约 (`src/ -> dist/`)

1. **源码与运行态隔离**：守护进程、薄中继与内置 Pi 扩展均从 `<ROOT>/dist/` 加载。修改 `src/` 或运行 `npm run typecheck`（`tsc --noEmit`）期间，`dist/` 指纹保持不变，运行中的守护进程与会话持续稳定工作。
2. **原子构建发布 (`npm run build` / `scripts/build.mjs`)**：在构建锁内将 `src/` 编译至 `.dist-staging/`，拷贝静态资源并生成含确定性哈希的 `BUILD_INFO.json`，最后通过 `rename` 原子替换 `dist/`。
3. **代码指纹与静默原地热升级 (`execWhenQuiet`)**：守护进程比对 `sha256(dist/BUILD_INFO.json.content_hash + package-lock.json)`；发现新构建后将 `service_status.outdated` 置为 `true`，并在无忙碌会话、无运行中登录流程、无正在执行的操作时，将 `idle` 会话优雅转为 `dormant` 后原地重启切入新版本。

---

## 9. 实战配置与调用轨迹索引 (`examples/`)

- **客户端接入配置**：[`examples/mcp-clients/`](./examples/mcp-clients/)（`codex.toml`、`opencode.json`、`claude-code.json`）
- **Station 拓扑模板**：[`examples/stations/`](./examples/stations/)（`dev-loop`、`parallel-coders`、`research-writer`）
- **Agent 预设范本**：[`examples/agents/`](./examples/agents/)（`planner`、`coder`、`reviewer`、本地免凭据 `local-qwen`、自定义网关 `custom-gateway`）
- **端到端调用轨迹**：
  - [`examples/workflows/01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)
  - [`examples/workflows/02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md)
