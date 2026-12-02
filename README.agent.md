# JaXon Agents — Manual for Master Agents

> 🤖 **本文档是主控 Agent（Master Agent，即通过 MCP 接入的 Claude Code、Codex、OpenCode 等编码客户端）的技术与协议手册**；Station 成员子 Agent 与系统预设 `JaXon` 的契约作为参考章节一并保留。👤 **首次了解本项目的读者请先阅读主 README**：[**English (`README.md`)**](./README.md) · [**简体中文 (`README.zh.md`)**](./README.zh.md) · 📦 [**实战示例库 (`examples/`)**](./examples/)。
>
> **单一权威源索引**：本手册与设计基线（`PLAN.md` §0.1 / §0.3 / §23.6）遵循“同一事实只在一处权威声明、其余位置按章节引用”原则：
> - **全局安全与隔离不变量（`I1–I14`）**：见 `§1.4`
> - **主控侧 MCP 工具集（28 个）与控制台资源**：见 `§2`（内置管家冷启动单次初始化 `init_jaxon` 流程见 `§2.2.1`）
> - **三大状态机（Session / Connection / Readiness）与会话来源切换（`source`）**：见 `§3`
> - **结构化错误码与恢复动作**：见 `§4`
> - **Station 看板注入、成员内置协作本能、成员侧工具（`board_read / board_write / cue`）与排队切换**：见 `§5`
> - **主控放权与事件级检查点按阶段拉长等待策略（`wait_ms`）**：见 `§6`
> - **角色会话换用策略（四档 `session_switch`）与「续用 / 分叉 / 新开 / 换源」权衡**：见 `§7`
> - **`src/ -> dist/` 构建与静默热升级契约**：见 `§8`
> - **向外部读者取样（`layman` 协议）**：见 `§9`
> - **文档类任务中主控的职责与双层派单形式门（`user_mandates` + `JaXon's clerk`）**：见 `§10`
> - **实战配置与调用轨迹索引（`examples/`）**：见 `§11`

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
  1. **主控侧 MCP 连接**：`{"type":"mcp","fingerprint":"..."}`，后续字节流交由 `StdioServerTransport` 处理标准 MCP JSON-RPC（暴露对外 MCP 工具集与 `jaxon://console` 资源，权威清单见 `§2`）。
  2. **JaXon 控制连接**：`{"type":"control","identity":"jaxon","fingerprint":"..."}`，供 `JaXon` 会话内的管理工具调用预设与 Station 管理操作。
  3. **Station 成员控制连接**：`{"type":"control","identity":"member","session_id":"...","instance_id":"...","member_token":"..."}`，校验会话三元组通过后开放白名单操作：`member_context`、`board_read`、`board_write` 与 `cue`（见 `§5.3`）。

### 1.3 薄中继透明重连与幂等恢复

- 当守护进程因热升级或重启断开连接时，Relay 自动重连新守护进程，重放已缓存的 `initialize` 请求与 `notifications/initialized` 通知（吞掉重放的 `initialize` 响应）。
- 新守护进程在初始化完成后主动推送 `notifications/tools/list_changed`、`notifications/resources/list_changed` 及已订阅控制台资源的 `notifications/resources/updated`，客户端自动刷新工具与资源视图。
- **切换瞬间的在途请求恢复**：Relay 对断开瞬间的在途请求返回可重试错误 `DAEMON_RESTARTED`（`data: { "retryable": true }`）：
  - **只读操作**（`write: false`）：直接原参重试；
  - **写操作**（`write: true`）：携带原调用的 `client_request_id` 重试，服务端幂等表（`IdempotencyStore`）确保单次执行语义。

### 1.4 主体权限矩阵与全局不变量（`I1–I14`）

| 通道 / 主体 | 凭据管理 (`connection_*` 写操作) | 可用工具集合 | Station 看板写入范围 |
|---|---|---|---|
| **主控 Agent (`front="master"`)** | 由人类在控制台执行（见 `I1`、`I9`） | 主控侧全部公共 MCP 工具 + `jaxon://console` 资源（见 `§2`） | `owner="master"`（省略 `owner` 时默认 `"master"`） |
| **成员子 Agent (`front="member"`)** | — | 会话内扩展注册的 3 个成员侧工具：`board_read`、`board_write`、`cue`（见 `§5.3`） | 自身所属角色的看板（由会话身份绑定） |
| **内置管家 `JaXon` (`front="jaxon"`)** | 只读查询 `connection_list` | `agent_*`、`connection_list`、`station_*`（不含 `session_*` 与 `init_jaxon`） | 管理预设与 Station 配置 |
| **轻量内务角色 `JaXon's clerk` (`clerk`)** | — | 零工具、无持久化会话（`--print --no-session`、`thinking` 最低档） | 严格只读（承担活动图 `topic` 批量生成 `task_id: "activity-topic"` 与派单门 Tier 2 跨语言语义裁决 `task_id: "dispatch-gate"`） |
| **人类 (`front="human"`，Web 控制台)** | 完整权限（创建、重登、测试、删除连接与 MCP 凭据；配置 `config.dispatch`、`config.continuity` 与 `config.clerk`） | 全部公共操作与控制台内部管理操作（聊天输入框对运行中会话一律按 `delivery: "steer"` 切入） | 可读写、清空任意看板（记录 `updated_by.kind = "human"`） |

**全局安全与隔离不变量（`I1–I14`，全文唯一权威声明，后续章节直接引用编号）**：

| 编号 | 不变量定义 |
|---|---|
| **`I1` 凭据保密** | 凭据与令牌仅存于 `0600` 权限保护的 `state/connections/<id>/auth.json` 及受控连接存储中；MCP 工具返回、Resource、日志、成员 `system`、浮窗与控制台界面仅呈现脱敏值或连接引用。 |
| **`I2` 控制台边界** | Web 控制台仅监听本机回环地址（`127.0.0.1`），静态资源同源加载（CSP）；控制台入口指引仅包含地址与命令。 |
| **`I3` 看板与 `cue` 方向** | `board_write` 仅执行原子落盘并递增 `version`，写看板本身只承载结论、不自动触发任何会话动作；成员更新看板后如需同伴查阅，显式调用 `cue` 发送主动提醒（会唤醒空闲同伴或切入运行中同伴对齐看板）；`master` 是所有看板的读者并负责全局裁决与派单。 |
| **`I4` 会话开闭与分叉归主控** | 会话的创建、分叉与关闭由主控操作发起（`session_start` / `session_duplicate` / `session_close` 及 `session_send(on_replace)`）；成员侧工具与 `cue` 对会话数量无写权限（`cue` 不新开或分叉会话）。 |
| **`I5` 元数据隔离** | `session_switch`（存储键 `jaxonSessionSwitch`）仅由 JaXon 读写供主控参考；`Pi` 会话请求字节、就绪检测键与成员 `system` 与其取值无关。 |
| **`I6` 前缀稳定** | 会话内 `system` 前缀在常态轮次间及模型/连接来源切换（`§3.4`）时保持字节稳定，仅在显式重冻事件（如硬边界变更、上下文压缩、实例重启、Station 规则切换或 `session_duplicate` 分叉按当前头条冻结）时更新。 |
| **`I7` 源对象守恒** | 只读视图（活动图、`session_list`、`session_read`）与复制操作（`agent_duplicate`、`station_duplicate`、`session_duplicate`）仅读取源对象，源对象自身状态与字节保持原样。 |
| **`I8` 验收隔离** | 隔离测试与验收在独立台架中进行，主工作区与常驻生产实例保持只读。 |
| **`I9` 发布与凭据归人类** | 外部账号登录、API Key 录入与真实 npm 发布操作由人类执行。 |
| **`I10` 会话平等** | 同一 `(Station, 角色)` 的所有会话地位平等，各自拥有独立生命周期、上下文与轮次记录，共用同一块角色看板，`session_switch` 属于角色而不隶属单个会话。 |
| **`I11` 会话来源守恒** | 切换模型或连接（`§3.4`）保留全部历史（`session.jsonl` 只追加）与全部排队轮次的顺序和内容。 |
| **`I12` 派单形式归产品** | 主控对 Station 成员的派单形式由守护进程双层派单形式门检查并按固定信封渲染（`§10`），对所有 MCP 客户端行为一致。 |
| **`I13` 派单与内务策略归人类** | 派单形式门（`config.dispatch.gate`）、续用检查（`config.continuity`）与 `JaXon's clerk`（`config.clerk`，控制台 `/settings` 与 `/agents/JaXon` 双入口同步）只能由人类经控制台或本机配置文件修改；主控侧 MCP 工具、`JaXon` 与成员工具均无写入口，派单参数无绕过开关；派单形式门不设控制台人工放行控制带、人工放行链接或例外规则/token，人机交互通过纯聊天（向主控下达指令填入 `user_mandates`，或在控制台聊天框直接 `steer` 成员会话）完成。 |
| **`I14` 自然语言分工** | 自然语言文档、提示词、文案与测试语料由文档角色撰写、评审角色审定；编码与测试角色只原样搬运已定稿文字，不自行改写或编造。 |

---

## 2. MCP 工具完整契约（主控侧 28 个对外 MCP 工具）与控制台资源

> **工具总数唯一权威声明**：当前发布的主控侧对外 MCP 工具集（`tools/list`，对应 `src/ops/catalog.ts` 的 `operationDefs`）共 **28 个工具**（会话 8 + 内置管家 2 + 预设 7 + 连接与状态 2 + Station 与看板 9）；成员侧工具（`board_read / board_write / cue`）由成员扩展注册，位于对外 MCP 工具集之外（见 `§5.3`）。
> - **三个 `*_duplicate` 工具的共同规则**：均在主控侧 MCP 工具与控制台提供（`agent_duplicate` 与 `station_duplicate` 同时开放给 `JaXon`，`session_duplicate` 为主控专属，见 `I4`）；参数均以 `*source` 指定源对象，返回结果与详情均记录 `duplicated_from`（副本与源随后各自独立演进）；**复制的是配置或已定稿会话上下文，运行状态（进程、队列、交互、成本账本、激活态）由新对象自行产生**；创建过程原子化，源对象字节与运行态保持原样（`I7`）。
> - 所有 `write: true` 的工具均支持可选幂等键 `client_request_id?: string`；参数带 `*` 表示必填。

### 2.1 会话生命周期工具（8 个）

| 工具名 | 读写 | 参数签名 | 返回结构 (`structuredContent`) 与核心语义 |
|---|---|---|---|
| `session_start` | 写 | `*agent: string`（非 `"JaXon"`）<br>`*workspace: string`（绝对路径）<br>`*prompt: string`（目标 `<= 500` 码点，过双层派单形式门，见 `§10`）<br>`user_mandates?: string[]`（1–6 项人类亲口指定指令，单条 `<= 240` 码点、总长 `<= 800` 码点，豁免 D1–D4 与 S3，见 `§10`）<br>`refs?: DispatchRef[]`（`<= 12` 项 `board / file / session / url` 引用）<br>`done_when?: string[]`（`<= 6` 条可观察验收条件，单条 `<= 160` 码点）<br>`limits?: { time_ms?, budget?, size?: { value, unit, source } }`（`size.source` 须指向独立仓库文件或非 `master` 角色看板）<br>`attachments?: Attachment[]`<br>`task_id?: string`<br>`station?: string`（Station ID 或名称）<br>`client_request_id?: string` | `{ session_id, turn_id, task_id, workspace, preset_revision, status, leaf_id, station?, same_role_sessions?, advisory?, station_context?, station_pending?, station_hint? }`<br>• **只负责新建**：启动已就绪（`ready`）预设并冻结当前版本快照。对已有未关闭会话的角色再次 `session_start`，得到的是**另一个平等的新会话**（结果中的 `same_role_sessions` 列出该角色其他未关闭会话）；要续用某个会话改用 `session_send`。<br>• 每个 (Station, 角色) 的未关闭会话数 ≤ `MAX_SESSIONS_PER_ROLE`（默认 5），超限返回 `STATION_SESSION_LIMIT`。 |
| `session_duplicate` | 写 | `*source: string`（源 `session_id`，可为 `idle \| running \| dormant \| failed \| closed`，只要磁盘 `session.jsonl` 仍存在；已清理则 `SESSION_NOT_FOUND`）<br>`at_leaf?: string`（分叉点，缺省取源最近一个已定稿叶子，运行中未定稿部分不复制；也可取 `session_read` 返回的更早叶子）<br>`prompt?: string`（首轮目标指示；**缺省不起轮**，新会话处于 `idle`、零费用，待后续 `session_send`；传入时受 `§10` 双层派单形式门约束并立即启动首轮）<br>`user_mandates?: string[]`<br>`refs?: DispatchRef[]`<br>`done_when?: string[]`<br>`limits?: DispatchLimits`<br>`workspace?: string`（绝对路径，缺省沿用源）<br>`task_id?: string`（缺省沿用源，可覆盖）<br>`preset_revision?: "same" \| "latest"`（默认 `"same"`，沿用源当前的来源记录与指令层快照；`"latest"` 取预设 `CURRENT` 的来源与指令层，常用于已 `closed` 会话换新模型续用上下文）<br>`client_request_id?: string` | `{ session_id, duplicated_from: { session_id, leaf }, state, preset_revision, task_id, workspace, station?, history: { entries, tokens_est? }, turn_id?, advisory?, station_context?, station_pending? }`（采用 `z.strictObject` 校验，无 `seat` 参数）<br>• **逐字节历史分叉**：将源会话截至分叉点的 `session.jsonl` 条目（含工具结果与磁盘思考签名）复制为该角色另一个平等独立的新会话；排队消息、待送达 `cue`、等待中交互、进程状态与旧成本账本留在源会话（新会话账本从零计，`tokens_est` 在提供方上报时提示首轮整段重发规模）。<br>• **同一 Station 与门禁**：副本留在源所在 Station（与同角色会话共享角色看板与 `cue` 广播），遵守与 `session_start` 相同的 G1/G2、预设就绪、Station 准入、分叉点 `exhausted` 检查与 `MAX_SESSIONS_PER_ROLE` 限制；创建时按所选预设快照与当前最新头条冻结 `system`（记录 `refreeze.reason = "duplicate"`）。 |
| `session_read` | 读 | `*session_id: string`<br>`after?: string`（上次返回的 `cursor`）<br>`wait_ms?: number`（`>= 0`，单次上限 `MAX_WAIT_MS = 240000` ms / 240 秒；传入 `> 240000` 自动截断为 `240000`，返回 `effective_wait_ms: 240000, wait_clamped: true`）<br>`wait_until?: "checkpoint" \| "change" \| "turn_end"`（**默认 `"checkpoint"`**，见 `§6`）<br>`watch_station?: boolean`（Station 会话默认 `true`，同站异动提前唤醒并附带 `station_digest`）<br>`at_leaf?: string`<br>`include_inline_images?: boolean`<br>`include_thinking?: boolean`（默认 `false`） | `{ status, turn_id, turn_delivery, source?, last_turn_outcome, abort_reason, last_error, error_code, queue, queued_turns, turn_outcomes, pending_cues, unknown_turn, leaf_id, view_leaf_id, pending_request, duplicated_from?, preset_revision, history, history_reset, return_reason, waited_ms, effective_wait_ms, wait_clamped, wake_detail?, station_digest?, activity_summary, load?, advice?, signals?, turn_progress, usage, screen?, cursor, station_events?, station_context?, station_pending? }`<br>• **事件级检查点等待、按阶段拉长与 `thinking_delta` 流式心跳（见 `§6`）**：默认 `wait_until="checkpoint"` 在看板更新、发 `cue`、首次写/执行工具、每 3 步工具、报错/偏航或同站异动时 `< 1 s` 即时唤醒；首探 `wait_ms=20000–30000`，方向确认或健康长步骤 `timeout` 时按阶段拉长 `60000 -> 120000 -> 240000` ms。`turn_progress` 含 `phase`、`recent_actions`、`current_text_preview` 与流活跃度心跳 **`last_output_age_ms`**（由正文流 `text_delta`、**思考流 `thinking_delta` 限频无正文心跳**与工具事件实时刷新 `turn_event_at` 及会话 `last_activity_at`，消除长思考假死；`current_text_preview` 仍仅反映正文尾部预览，不含思考正文）。<br>• **监控区间活动摘要（`activity_summary`）**：按 `(caller_id, session_id)` 维护观察水位 `(since, until]`（`since_kind: "start" \| "last_poll"`），每次返回汇报本区间内的 `cues: { sent: [{ to, count }], received: [{ from, count }] }` 与外部介入 `user_segments: { count, omitted, items: [{ at, turn_id, source: "human" \| "other_master", text }] }`（排除当前主控自身派单与内部 `origin: "cue"` 触发轮；`text` 按 Unicode 码点截取前 `100` 个码点预览，原文 `> 100` 码点时追加纯文本 `" (truncated to 100)"`，`<= 100` 码点原样返回；最多保留最近 20 条）。<br>• **默认剔除 `thinking`** 与 **来源可观测（`source`）**：`include_thinking` 默认 `false`；发生过模型切换时 `history` 呈现 `type: "source_change"` 条目。<br>• **`station_events`**：返回并消费所属 Station 未读的 `cue_context_exhausted` 事件（五入口读即消费语义与高优唤醒见 `§5.3`）。<br>• `return_reason`: `"checkpoint" \| "turn_end" \| "waiting_input" \| "not_busy" \| "timeout" \| "change" \| "station_event"`。 |
| `session_send` | 写 | `*session_id: string`（非 `JaXon` 会话）<br>`prompt?: string`（或 `text?: string`；除传入 `promote_turn_id / promote` 外必填，受 `§10` 双层派单形式门约束）<br>`user_mandates?: string[]`<br>`refs?: DispatchRef[]`<br>`done_when?: string[]`<br>`limits?: DispatchLimits`<br>`attachments?: Attachment[]`<br>`delivery?: "queued" \| "steer"`（常规默认 `"queued"`；传入 `promote_turn_id` 时默认 `"steer"`）<br>`promote_turn_id?: string`（兼容别名 `promote?: string`：将队列中指定已排队 `turn_id` 移至队首并按 `steer` 打断当前运行轮次立即执行；禁止同时传入 `text / prompt / refs / done_when / limits / user_mandates` 或 `delivery: "queued"`，否则报 `INVALID_ARGUMENT`；免重复执行派单门与续用检查）<br>`follows?: string` / `proceed?: string` / `on_replace?: "start_new" \| "close_and_start_new"`（回应会话续用检查，见 `§4`、`§7`）<br>`resolve_unknown_turn?: { turn_id: string, action: "retry" \| "abandon" }`<br>`client_request_id?: string` | `{ session_id?, turn_id, status, leaf_id, delivery: "started" \| "queued" \| "steered", promoted?: boolean, recovered?, queued?, queue_position?, steered_turn_id?, steered_turn_outcome?, continuity?, replacement?, advisory?, station_context?, station_pending? }`<br>• **状态自适应**：`idle / dormant` 立即开始新轮次（`delivery: "started"`）；忙碌时默认排队（`delivery: "queued"`），或 `delivery: "steer"` 打断当前轮并优先执行本条（`delivery: "steered"`）。<br>• **排队轮次提升（`promote_turn_id`）**：目标 `turn_id` 在队列中时移至队首并打断当前轮立即执行（返回 `delivery: "steered", promoted: true, steered_turn_id, steered_turn_outcome`，其余排队项顺序不变）；目标 `turn_id` 已成为当前运行轮次时幂等返回 `delivery: "started", promoted: false`；已定稿或不存在时报 `INVALID_ARGUMENT`（`reason: "turn_already_finished" \| "turn_not_found"`）。<br>• **`failed`**：先重过门禁并在原 `session.jsonl` 上恢复，成功后带 `recovered: true`。`closed` 返回 `SESSION_CLOSED`。 |
| `session_reply` | 写 | `*session_id: string`<br>`*request_id: string`<br>`*answer: { confirm?: boolean, select_index?: number, text?: string }`<br>`client_request_id?: string` | `{ accepted: boolean, status }`<br>• 当会话处于 `waiting_input` 时，按 `pending_request` 所需字段答复阻塞式 TUI 交互提示。 |
| `session_interrupt` | 写 | `*session_id: string`<br>`turn_ids?: string[]`（可选非空数组，1–8 个排队 `turn_id`；传入空数组 `[]` 返回 `INVALID_ARGUMENT`；schema 无单数 `turn_id`）<br>`client_request_id?: string` | • **缺省 `turn_ids`（整批叫停）**：结束当前现场轮次（`abort_reason: "interrupt"`）并把全部排队消息以 `cancelled` 结束；忙碌时返回 `{ interrupted: true, turn_id, outcome }`，`idle / dormant / closed` 时返回 `{ interrupted: false, status }`（不是错误；未知单数 `turn_id` 字段被忽略）。<br>• **传入 `turn_ids: string[]`（单条/多条排队轮次定向撤销）**：**只撤销指定的排队中轮次**（记为 `outcome: "cancelled", abort_reason: "interrupt"`），**绝不打断或影响当前正在运行的现场轮次**，也不改变其余排队轮次的顺序与 `turn_id`；返回 `{ interrupted: false, results: [{ turn_id, result: "cancelled" \| "running" \| "finished" \| "not_found" }], queue: [{ turn_id, position }] }`（重复撤销已取消的同一 `turn_id` 幂等返回 `"finished"`；部分项非排队不回滚其余合法排队项的原子撤销）。 |
| `session_close` | 写 | `*session_id: string`<br>`client_request_id?: string` | `{ status: "closed", leaf_id, total_usage, handoff?, station_context?, station_pending? }`<br>• 发送 `/quit` 优雅退出并终止进程；关闭后历史与 `total_usage` 仍可读（并取消任何 `pending` 的来源切换）。若关闭的是阻碍 Station 切换的最后一个待离职会话，当场完成切换并返回 `station_context(reason="revised")`。 |
| `session_list` | 读 | `agent?: string`<br>`status?: string`<br>`task_id?: string`<br>`station?: string` | `{ sessions: [{ session_id, agent, workspace, task_id, status, duplicated_from?: { session_id, leaf }, preset_revision, leaf_id, has_pending_request, updated_at, source?: { provider, model, thinking, connection, preset_revision, current_revision, source_differs, confirmed, switch?: { state, target, reason?, error_code?, since } }, queue, queued_turns, pending_cues, last_turn_outcome, abort_reason, station?: { station_id, name, revision, session_switch }, in_roster?, turn_progress, activity_summary, advice?, signals?, window_pct?, lingering? }], station_events?, station_context?, station_pending? }`<br>• **带监控区间活动摘要的纯集体快照**：恒定立即返回（`< 1 s`），不等待任何会话（传入 `wait_ms` 或 `wait_any` 返回 `INVALID_ARGUMENT`）；每个会话条目携带与 `session_read` 同水位的 `activity_summary`（汇报自上次观察以来的 `cues.{sent, received}` 与外部 `user_segments` 100 码点截断预览）。指定 `station` 时返回并消费该站未读 `station_events`；未指定 `station` 的全局调用返回并消费所有存在未读事件的站（见 `§5.3`）。<br>• **等待归 `session_read`**：要等某个成员，用 `session_read(session_id, after=cursor, wait_ms)`。 |

**多模态输入附件 (`Attachment`) 格式**：
- `{"type": "image_file", "path": "./rel/or/abs.png"}` 或 `{"type": "text_file", "path": "./rel/or/abs.txt"}`（相对 `workspace` 解析，真实路径位于 `workspace` 内；单文本 ≤1MB）
- `{"type": "image_base64", "mime_type": "image/png" | "image/jpeg" | "image/webp" | "image/gif", "data": "<base64>"}`（单张 ≤10MB；单次附件合计 ≤25MB）

### 2.2 内置预设管家工具（2 个）

| 工具名 | 读写 | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `init_jaxon` | 写 | `connection?: string`（别名 `connection_id`；通路 A 绑定已注册连接，支持 `connection_id` 或 `label`，不可与 `base_url` 并用；缺省时仅当 `usable === 1` 自动选中）<br>`*model: string`（别名 `model_id`；必填非空模型 ID，优先级最高，不被连接 `meta.model_id` 覆盖）<br>`thinking?: "off" \| "minimal" \| "low" \| "medium" \| "high" \| "xhigh"`<br>`base_url?: string`（通路 B 本机回环免凭据直连，仅限 `http(s)` 下 `127.0.0.1 / localhost / ::1 / [::1]`，不可与 `connection` 并用）<br>`protocol?: "openai-completions" \| "openai-responses" \| "anthropic-messages"`（仅传 `base_url` 时有效，默认 `"openai-completions"`）<br>`provider?: string`（仅传 `base_url` 时有效，默认 `"local"`）<br>`client_request_id?: string` | `{ initialized: true, agent: "JaXon", revision, connection, provider, model, thinking, readiness: { state: "ready", tested_at }, clerk: { same_as_jaxon, connection, model } }`<br>• **单次冷启动初始化**：为未初始化的 `JaXon` 绑定已注册连接或本机回环端点与模型，并在 `lock:init_jaxon` 下于 `preset:JaXon` 锁外执行同步真实就绪探测（失败不写入修订、不消耗额度，可修正重试）；探测通过后短锁二次核验并原子提交 `CURRENT`（`same_as_jaxon: true` 时同步继承给 `JaXon's clerk`）。<br>• **红线与门禁**：严禁传入任何凭据字段（`api_key / apiKey / token / access_token / secret / password / auth / credentials` 等报 `INVALID_ARGUMENT`）；不受 `§10` 派单形式门拦截；成功后入口永久关闭（再调优先对账 `client_request_id`，否则报 `JAXON_ALREADY_INITIALIZED`）；仅暴露于主控侧对外 MCP 工具面。 |
| `ask_jaxon` | 写 | `*text: string`<br>`attachments?: Attachment[]`（绝对路径）<br>`session_id?: string`<br>`delivery?: "steer"`<br>`resolve_unknown_turn?: { turn_id: string, action: "retry" \| "abandon" }`<br>`client_request_id?: string` | `{ session_id, turn_id, status, leaf_id }`<br>• 启动或续聊内置管理角色 `JaXon`（工作目录为 `<ROOT>/agents/`），用自然语言创建/更新 Agent 预设与 Station 预设；随后通过 `session_read(session_id, wait_ms)` 读取执行结果。<br>• 若 `JaXon` 尚未初始化（`readiness.state === "draft"` 或缺 `defaultProvider / defaultModel`），固定返回 `AGENT_NOT_READY`（含 `agent: "JaXon", readiness: "draft", hint: "init_jaxon"`），提示先调用一次 `init_jaxon`。 |

#### 2.2.1 冷启动单次初始化 `JaXon` 流程（`init_jaxon` → `ask_jaxon`）

新安装或冷启动实例自举时，`JaXon` 默认处于未初始化态（`readiness.state === "draft"`），**无需人类前往 Web 控制台 `Agents` 页手动为其绑定模型**。主控按以下流程一次完成初始化并转入日常使用：
1. **检查可用连接（`connection_list`）**：
   - **通路 A（绑定已注册连接）**：调用 `connection_list` 查看连接状态：若 `total === 0`（无任何连接）报 `CONNECTION_NOT_FOUND`，若 `total >= 1` 且可用数 `usable === 0`（全部缺凭据/已过期）报 `NEEDS_HUMAN_AUTH`——两种情况均将 `jaxon://console` 的 `/connections` 地址转告人类先填写或重登凭据；若 `usable === 1`，调用 `init_jaxon` 时可省略 `connection` 自动选中；若 `usable >= 2`，需显式传入目标 `connection_id` 或唯一 `label`（重名报 `INVALID_ARGUMENT`）。
   - **通路 B（本机回环免凭据直连）**：若使用运行于 `127.0.0.1`、`localhost` 或 `[::1]` 的 Ollama / vLLM / LM Studio 等本地服务，无需预建连接，直接向 `init_jaxon` 传入 `base_url`（及可选 `protocol`、`provider`）与 `model`（目标 `connection` 记为 `null`）。
2. **单次调用 `init_jaxon` 并同步验证就绪**：传入必填 `model`（严禁传入任何凭据/密钥字段）。若因参数、凭据缺失或就绪探测未通过（`AGENT_NOT_READY`）失败，不写入正式修订也不消耗单次额度，补齐凭据或修正参数后可继续重试直至首次成功；成功后 `JaXon` 的 `CURRENT` 修订立即置为 `ready`（`config.clerk.same_as_jaxon === true` 时同步继承给 `JaXon's clerk`）。
3. **永久封门并统一转入 `ask_jaxon`**：一旦 `init_jaxon` 成功一次（或 `JaXon` 已具备有效 `defaultProvider / defaultModel` 且 `readiness.state === "ready"`），`init_jaxon` 永久关闭（同 `client_request_id` 同参重放首次成功结果、异参报 `REQUEST_ID_CONFLICT`，其余再调报 `JAXON_ALREADY_INITIALIZED`）；此后预设与 Station 的创建、演进或换源统一通过 `ask_jaxon`（或人类控制台）完成。

### 2.3 Agent 预设与就绪检测工具（7 个）

| 工具名 | 读写 | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `agent_list` | 读 | `{}` | `{ agents: [{ name, description, revision, connection, readiness, session_switch? }] }`（成员预设返回生效的 `session_switch`，见 `§7`） |
| `agent_get` | 读 | `*name: string` | `{ name, description, preset_id, revision, connection, session_switch?, duplicated_from?: { name, revision }, files, mcp_credentials_configured, revisions, readiness, sessions: { total, by_source_revision: Record<string, number>, source_differs, switch_pending } }`<br>• `files` 中的敏感凭据字段（匹配 `key\|token\|secret\|password\|authorization\|headers\|env`）自动脱敏为 `"***"`；`sessions` 汇总该预设未关闭会话的来源修订分布、与 `CURRENT` 来源不一致数及待办切换数。 |
| `agent_create` | 写 | `*name: string`（`^[A-Za-z0-9_-]+$`）<br>`*description: string`<br>`provider?: string`<br>`model?: string`<br>`connection?: string \| null`<br>`thinking?: string`（默认 `"medium"`）<br>`tools?: string[]`<br>`instructions?: string`（写入 `APPEND_SYSTEM.md`）<br>`files?: Record<string, string \| null>`<br>`session_switch?: "strictly_eager" \| "eager" \| "balanced" \| "conservative" \| null`<br>`client_request_id?: string` | `{ name, preset_id, revision: "rev_0001", readiness, session_switch }`<br>• 创建预设并自动启动后台就绪检测；绑定 Custom 连接时自动生成 `models.json` 并同步 `defaultProvider / defaultModel`。 |
| `agent_duplicate` | 写 | `*source: string`<br>`*name: string`<br>`description?: string`<br>`from_revision?: string`<br>`instructions?: string`<br>`tools?: string[]`<br>`thinking?: string`<br>`model?: string`<br>`connection?: string \| null`<br>`patch?: Record<string, string \| null>`<br>`session_switch?: "strictly_eager" \| "eager" \| "balanced" \| "conservative" \| null`<br>`client_request_id?: string` | `{ name, preset_id, revision: "rev_0001", readiness, session_switch?, duplicated_from: { name, revision }, not_copied: { mcp_auth: string[] } }`<br>• 基于源预设版本派生新预设（默认继承源预设的 `session_switch` 与共享模型连接；MCP 专属凭据不复制）。检测键未变时直接继承 `ready` 状态；**复制出的预设不在任何 Station 名单中**（需入阵时调用 `station_update` 或用于 `station_duplicate.agent_map`）。源为 `"JaXon"` 时需显式提供 `instructions`。 |
| `agent_update` | 写 | `*name: string`<br>`patch?: Record<string, string \| null>`（`null` 删除文件）<br>`description?: string`<br>`connection?: string \| null`（`null` 解绑）<br>`session_switch?: "strictly_eager" \| "eager" \| "balanced" \| "conservative" \| null`（`null` 恢复默认 `"balanced"`）<br>`from_revision?: string`<br>`expected_rev?: string`<br>`apply_to_sessions?: "all" \| "none" \| string[]`（将目标来源层推送给该预设的哪些未关闭会话；新修订来源字段变化时缺省 `"all"`，仅改指令层或 `session_switch` 时缺省 `"none"`）<br>`source_revision?: string`（将某个已有修订的来源应用到选中会话而不发布新修订；不可与 `patch / description / connection / from_revision / session_switch` 并用；此形态下 `apply_to_sessions` 缺省 `"all"`）<br>`client_request_id?: string` | `{ name, preset_id, revision, description, connection?, readiness, session_switch?, switch?: { target: { preset_revision, provider, model, thinking, connection }, results: [{ session_id, station?, state: "switched" \| "recorded" \| "pending" \| "rejected" \| "unchanged", path?: "in_place" \| "relaunch" \| "recorded", reason?, error_code?, console_url? }], summary: { switched, recorded, pending, rejected, unchanged }, truncated?: true } }`<br>• 发布不可变新版本 `rev_xxxx`（或从 `from_revision` 回滚），或通过 `source_revision` 将已有修订来源推给存活会话。会话指令层快照保持创建时版本，来源层按 `§3.4` 在轮次边界切换（`results` 至多 100 条，超出带 `truncated: true`）；单独修改 `session_switch` 保持原 `readiness`。 |
| `agent_delete` | 写 | `*name: string`（非 `"JaXon"`）<br>`expected_rev?: string`<br>`client_request_id?: string` | `{ deleted: string, preset_id }` |
| `agent_test` | 读 | `*name: string`<br>`wait_ms?: number`（`>= 0`，无上限） | `{ readiness, last_test }`（触发或等待真实一次性 `Pi` 就绪探针）。 |

### 2.4 连接、服务状态工具（2 个）与控制台 MCP 资源

| 工具 / 资源 | 类型 | 参数 / URI | 返回结构与核心语义 |
|---|---|---|---|
| `connection_list` | 读工具 | `{}` | `{ connections: [{ connection_id, label, provider, method, protocol?, base_url?, model_id?, status, generation, created_at, updated_at, last_check?, used_by }] }`（仅含脱敏元数据）。 |
| `service_status` | 读工具 | `{}` | • **源码/开发运行态（`mode: "source"`）**：返回 `{ mode: "source", version, console_url, sessions, dispatch_gate: "enforce" \| "advisory" \| "off", dispatch_gate_clerk: "ready" \| "degraded", continuity_gate }`，**不含 `runtime`、`update`、`outdated` 或 `update_notice`**（`UpdateService` 不运行，彻底静默，见 `§8`）。<br>• **打包安装版（`mode: "npm"`，`RELEASE` 存在）**：额外包含 `runtime` 与 `update` 状态块；仅当已发现或已暂存的目标版本严格高于当前版本（`semver(candidate) > semver(version)`）时附带纯结构化提示 `update_notice: { current, latest, state, tier, blocked_reason }`（无自然语言 `message` 字段；`service_status` 每次返回均携带，其余主控侧 MCP 工具对同一连接同一 `latest` 仅首次成功调用附带一次；成员侧工具与 Web 控制台均不呈现任何更新或重载横幅）。 |
| `jaxon://console` | MCP Resource | `jaxon://console`<br>`jaxon://console/stations/{station}` | 返回 JSON（含 `console_url`，Station 模板额外返回 `station_url`），支持 `resources/subscribe` 订阅端口更新。需要人类操作控制台时，主控从 `jaxon://console` 或 `service_status.console_url` 读取地址并转告对应页面链接（人类亦可直接运行 `jaxon-agents console`）。Resource 独立于 MCP 工具集（见 `I1`、`I2`）。 |

### 2.5 Station 协作站与看板工具（9 个）

| 工具名 | 读写 | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `station_search` | 读 | `query?: string`（匹配名称、`station_id`、`DESCRIPTION` 与 `STATION.md`；省略则列出全部） | `{ stations: [{ station_id, name, description, agents, revision, duplicated_from?: { station_id, revision }, active, active_revision?, active_members, has_pending }], station_events? }`<br>• 仅返回并消费本次命中站（`stations`）的未读 `station_events`（见 `§5.3`）。 |
| `station_get` | 读 | `*station: string`（Station ID 或名称）<br>`revision?: string` | `{ station_id, name, description, revision, duplicated_from?: { station_id, revision }, active, active_revision?, revisions, agents: [{ name, readiness, session_switch }], members: [{ session_id, agent, status, in_roster }], station_md, station_events?, station_context, station_pending?, lint: { missing_sections: string[] } }` |
| `station_create` | 写 | `*name: string`<br>`*description: string`（单行非空）<br>`*station_md: string`（≤16KiB）<br>`*agents: string[]`（非空、唯一、皆为已存在成员预设）<br>`client_request_id?: string` | `{ station_id, name, revision: "rev_0001", lint }`<br>• 采用 `z.strictObject` 校验，仅接受自然语言规则 `station_md` 与成员名单 `agents`。 |
| `station_duplicate` | 写 | `*source: string`（源 Station ID 或名称）<br>`*name: string`（新 Station 名称，重名返回 `STATION_NAME_TAKEN`）<br>`description?: string`（缺省沿用源所选修订描述）<br>`from_revision?: string`（基底修订，缺省取源最新 `CURRENT`）<br>`station_md?: string`（覆盖 `STATION.md`，≤16KiB）<br>`agent_map?: Record<string, string>`（`{ <源角色>: <目标预设名> }`，未列出角色保持原预设；源角色须在源名单中，目标预设须存在且结果名单无重复、不含 `JaXon / master`）<br>`include_boards?: "none" \| "master" \| "all"`（默认 `"none"`；`"master"` 复制 master 看板当前内容含头条权威区标记；`"all"` 另复制各角色看板并按 `agent_map` 归属新角色名，复制出的看板 `version = 1`、`updated_by.kind = "duplicate"`）<br>`client_request_id?: string` | `{ station_id, name, revision: "rev_0001", lint, agents, copied_boards: string[], left_in_source: ["sessions", "cues", "activity", "topics", "active_state", "revision_history"], duplicated_from: { station_id, revision } }`（采用 `z.strictObject` 校验）<br>• 新建 Station 从 `rev_0001` 起步，处于**未激活态**（无会话、无待切换排队区）；会话、`cue` 日志、活动图与主题、激活状态、历史修订与成本账本全部留在源 Station（`I7`）。 |
| `station_update` | 写 | `*station: string`<br>`description?: string`<br>`station_md?: string`<br>`agents?: string[]`<br>`from_revision?: string`<br>`expected_rev?: string`<br>`client_request_id?: string` | `{ station_id, revision, takes_effect: "now" \| "switched" \| "queued" \| "no_change", lint, station_context?, station_pending? }`<br>• 激活期切换规则见 `§5.4`。 |
| `station_delete` | 写 | `*station: string`<br>`expected_rev?: string`<br>`client_request_id?: string` | `{ deleted: true, station_id }`（需该 Station 下所有成员会话均已 `closed`）。 |
| `board_read` | 读 | `*station: string`<br>`owner?: string`（预设名或 `"master"`） | • 省略 `owner`：`{ boards: [{ owner, version, bytes, updated_at, updated_by, owner_active, owner_session_id?, in_roster }], station_events?, station_context?, station_pending? }`<br>• 指定 `owner`：`{ board: { owner, content, version, updated_at, updated_by }, station_events?, station_context?, station_pending? }` |
| `board_write` | 写 | `*station: string`<br>`owner?: string`（主控侧 MCP 工具固定为 `"master"`）<br>`*content: string`（≤16KiB Markdown）<br>`expected_version?: number`（非负整数乐观锁）<br>`client_request_id?: string` | `{ owner, version, station_context?, station_pending? }`<br>• 原子替换 `master` 看板内容并递增 `version`（写空字符串即清空）。看板仅存储状态与结论，不自动触发任何会话动作。 |
| `board_clear` | 写 | `*station: string`<br>`owners?: string[]`（默认全部）<br>`client_request_id?: string` | `{ cleared: string[], skipped: [{ owner, reason: "owner_active" }], station_context?, station_pending? }`<br>• 清空无活跃会话的看板；当前有活跃会话的成员看板列入 `skipped`。 |

---

## 3. 三大状态机与联动契约

### 3.1 会话状态机（Session）

- **状态枚举 (`status`)**：
  - **忙碌激活态**：`starting`、`running`、`stopping`、`waiting_input`（若会话存在排队消息 `queued_turns > 0`，当前轮定稿后立即衔接启动下一条排队消息，直至队列排空才进入 `idle`）。
  - **静默激活态**：`idle`（Pi 进程存活；空闲满 5 分钟或守护进程静默热升级前自动发送 `/quit` 转为 `dormant`）。
  - **非激活保留态**：`dormant`（进程已退出，磁盘 `session.jsonl` 保留，调用 `session_send` 或被 `cue` 唤醒时自动挂载恢复）、`failed`（异常中断或投递未知，可通过 `session_send` 恢复）。
  - **终态**：`closed`（由 `session_close` 触发，释放进程；同角色其他会话不受影响）。
- **轮次结局 (`last_turn_outcome`)**：`completed` | `aborted` | `model_error` | `max_tokens`。
  - 轮次以 `model_error` 结束时，守护进程在进入 `idle` 前自动对所绑连接执行核实性健康检查（≤15s）：若确认为凭据失效，将连接置为 `expired` 并写入 `error_code: "AUTH_EXPIRED"`。
- **两道启动与续用门禁**：
  - **G1（`session_start` / `session_duplicate` / 新建 `ask_jaxon`）**：校验凭据有效（本地免凭据端点除外）且预设 `readiness === "ready"`。
  - **G2（`session_send` / `cue` 唤醒 / 续聊 `ask_jaxon`）**：校验该会话当前来源记录（`source`）所绑连接处于 `active` 状态。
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

### 3.4 会话的模型与连接来源切换（Source Switching）

1. **快照分层（来源层 vs 指令层）**：
   - **来源层（`source`）**：`provider`、`model`、`thinking` 以及由连接派生的 `connection`、`models.json`、`auth.json` 软链、`settings.json` 中的 `defaultProvider / defaultModel`，可在会话生命周期内经 `agent_update(apply_to_sessions / source_revision)` 动态切换，对话历史 `session.jsonl` 逐字节保留（仅由 Pi 追加 `model_change` 条目）。
   - **指令层**：`APPEND_SYSTEM.md`、工具集、技能与扩展文件，在会话创建时快照并在该会话内保持恒定（避免 `system` 前缀变化导致提示缓存失效，`I6`）；若需应用新版指令层，使用 `session_start` 新开会话或 `session_duplicate(preset_revision="latest")`。
2. **权威归属与轮前对账**：会话元数据 `source` 是该会话运行来源的唯一权威记录，仅在会话创建或显式执行 `agent_update` 切换时变更。每轮开始前及 Pi 启动/恢复后，`mcp-bridge` 扩展比对 `ctx.model` 与 `source` 记录；若不一致则自动调用 `pi.setModel` 与 `pi.setThinkingLevel` 对齐到记录，并在 `events.jsonl` 写入 `source_reconciled`。
3. **凭据与端点先验后换**：执行任何来源层替换前，先校验目标连接凭据（G1/G2）及运行中会话的目标端点可达性。凭据不通过时该会话返回 `state: "rejected", reason: "auth_required"`（附 `error_code: "NEEDS_HUMAN_AUTH"` 与 `console_url`）；目标连接缺失或目标端点不可达时返回 `state: "rejected", reason: "provider_unavailable"`（附 `error_code: "PROVIDER_UNREACHABLE"` 或 `"CONNECTION_NOT_FOUND"`，恢复动作见 `§4`）。上述情形下会话均留在原来源继续工作，`agent_update` 本身正常返回逐会话 `results`。
4. **按会话状态的切换路径（均在会话串行队列的轮次边界执行，绝不打断进行中轮次，排队轮次顺序与内容守恒）**：

| 会话状态 / 条件 | 切换路径与结果 (`switch.results[]`) |
|---|---|
| **`idle`（有 Pi 进程）**，且 `provider` 与 `connection` 未变（仅换 `model` / `thinking`） | **就地切换（`state: "switched", path: "in_place"`）**：通过 `inbox/` 控制信封通知 `mcp-bridge` 调用 `pi.setModel`（追加 `model_change` 条目）与 `pi.setThinkingLevel`，进程 PID 不变，更新 `source` 记录与 `preset-snapshot/` 来源层。若目标模型在当前 provider 下不可用则返回 `state: "rejected", reason: "model_unavailable"`，保持原来源。 |
| **`idle`（有 Pi 进程）**，且 `connection` 或 `provider` 变化 | **边界重启（`state: "switched", path: "relaunch"`）**：暂停该会话队列开轮 $\rightarrow$ 优雅停止旧 Pi 进程 $\rightarrow$ 原子替换 `preset-snapshot/` 来源层（含 `auth.json` 临时软链 `rename`、`harness.json`、`models.json`、`settings.json`）$\rightarrow$ 在同一份 `session.jsonl` 上拉起新 Pi 进程并于首轮前对账追加 `model_change` $\rightarrow$ 恢复队列。任一步骤失败均自动回退旧来源层并拉起旧进程（`state: "rejected", reason: "relaunch_failed"`）。 |
| **忙碌态（`starting / running / stopping / waiting_input`）** | **边界待办（`state: "pending", reason: "busy"`）**：当前轮次（含 `waiting_input` 弹窗）按原来源跑完；定稿后、取队首开轮之前自动执行 `in_place` 或 `relaunch` 切换，队首在新来源上过门禁并开轮（若需立即切换，主控可先 `session_interrupt`）。连续多次 `agent_update` 以最新目标为准；`session_close` 取消待办。 |
| **无进程非激活态（`dormant / failed`）** | **静默记录（`state: "recorded", path: "recorded"`）**：不唤醒进程，原子更新 `source` 记录与 `preset-snapshot/` 来源层并置 `source.confirmed = false`。下次唤醒（`session_send` / `cue`）或 `failed` 恢复拉起 Pi 时，在首轮输入投递前对账确认（`confirmed = true`）；若此时 `setModel` 失败则回退至切换前来源并在旧来源上运行首轮（标为 `rejected: model_unavailable`）。 |
| **`closed`** | **`state: "rejected", reason: "session_closed"`**：已关闭会话保持历史运行记录；要用新来源续这份上下文，调用 `session_duplicate(source, preset_revision="latest")`。 |
| **目标修订尚未就绪（`readiness` 非 `ready`）** | **`state: "pending", reason: "awaiting_ready"`**：待探针（可由 `agent_test` 触发或等待）通过变为 `ready` 后自动按上表执行；若变为 `test_failed` 则取消为 `state: "rejected", reason: "not_ready"`（附 `error_code: "AGENT_NOT_READY"`），保持原来源。 |
| **已在目标来源上** | **`state: "unchanged"`**：幂等返回，不产生额外的 `model_change`。 |

---

## 4. 结构化错误码与确定性恢复动作

所有错误均以 `{ error: { code, message, ...details } }` 返回，主控按 `error.code` 分支处理：

| 错误码 (`error.code`) | 触发条件 | 附带字段 (`details`) 与主控恢复动作 |
|---|---|---|
| `NEEDS_HUMAN_AUTH` | 门禁 G1 / G2 缺少有效连接或连接已 `expired`；或 `init_jaxon` 省略 `connection` 且 `total >= 1, usable === 0` | `{ agent, provider, connection_id, console_url, user_action, resume?: { operation, arguments } }`<br>**恢复动作**：将 `console_url`（`/connections`）与 `user_action` 转告人类；人类在浏览器控制台完成配置后，直接使用 `resume.operation` 与 `resume.arguments` 原参重试（`init_jaxon` 场景补齐凭据后重调 `init_jaxon`）。 |
| `AGENT_NOT_READY` | 预设 `readiness` 为 `draft \| testing \| test_failed`，或冷启动时 `JaXon` 未初始化即调用 `ask_jaxon` | `{ agent?, readiness, reason, hint: "init_jaxon" \| "agent_test" \| "agent_update" }`<br>**恢复动作**：当 `agent: "JaXon", readiness: "draft", hint: "init_jaxon"` 时，先检查 `connection_list`（必要时请人类在 `/connections` 配好凭据）或准备本机回环 `base_url`，调用一次 `init_jaxon` 后再调 `ask_jaxon`；普通预设处于 `testing` 或本地服务刚就绪时调 `agent_test(name, wait_ms)` 等待变为 `ready`；配置有误时调 `agent_update` 修正。 |
| `JAXON_ALREADY_INITIALIZED` | `JaXon` 已完成首次初始化且处于 `ready` 后再次调用 `init_jaxon`（非同 `client_request_id` 同参幂等重放） | 固定英文提示 `"JaXon is already initialized and ready. Use ask_jaxon for subsequent agent or station management."`<br>**恢复动作**：`init_jaxon` 为单次冷启动工具，已永久关闭；后续预设与 Station 管理一律改用 `ask_jaxon`。 |
| `REQUEST_ID_CONFLICT` | 同一 `client_request_id` 以不同参数重发（`init_jaxon` 等写操作优先于业务门禁检查） | 核对是否误用旧请求 ID；修正为原参重放，或更换新的 `client_request_id` 提交新请求。 |
| `AUTH_EXPIRED` | 轮次因 `model_error` 结束且核实连接凭据失效 | 出现在 `session_read.error_code`；下一次 `session_send` 将返回带 `resume` 的 `NEEDS_HUMAN_AUTH`，交由人类重登后恢复。 |
| `CONNECTION_NOT_FOUND` | `init_jaxon` 在 `total === 0` 时省略 `connection`、或显式传入的 `connection_id / label` 未命中任何已注册连接（亦见下方 `agent_update` 换源） | `{ console_url? }` —— 若本机尚无已注册连接，将 `<console_url>/connections` 转告人类添加连接（或改传本机回环 `base_url`）；若名称有误，先调 `connection_list` 查明规范 `connection_id` 后重试 `init_jaxon`。 |
| `provider_unavailable`（附 `PROVIDER_UNREACHABLE` / `CONNECTION_NOT_FOUND`） | `agent_update` 的会话来源切换结果（`switch.results[]` 及 `session_list / session_read` 的 `source.switch`）返回 `state: "rejected", reason: "provider_unavailable"`（或操作直接报 `CONNECTION_NOT_FOUND`） | `{ state: "rejected", reason: "provider_unavailable", error_code: "PROVIDER_UNREACHABLE" \| "CONNECTION_NOT_FOUND" }`（**含义：本次换源被拒，该会话留在原来源继续工作**）<br>**恢复动作**：① 若 `error_code` 为 `PROVIDER_UNREACHABLE`（目标端点连不上，如本地 Ollama/vLLM 或自定义 `baseUrl` 未响应）：确认或请人类启动/修复目标端点服务，调 `agent_test(name, wait_ms)` 验证就绪后，用 `agent_update(name, source_revision, apply_to_sessions)` 重新推送换源；② 若为 `CONNECTION_NOT_FOUND`（目标连接不存在或已被删除）：先调 `connection_list` 查明可用连接（或请人类在控制台创建），再调 `agent_update(name, connection=..., apply_to_sessions)` 绑定有效连接并切换。 |
| `DAEMON_RESTARTED` | 请求在途时守护进程重启 | `{ retryable: true }` —— 按 `§1.3` 重试（写操作复用原 `client_request_id`）。 |
| `HANDOFF_STUCK` | 发布或热重执行（handoff）接棒时，看门狗（`handoff-watchdog`）在时限内未能让旧守护进程退出，或候选进程未释放宿主锁（旧进程仍持 `host` 互斥锁） | **含义**：版本热切换接棒卡住，旧守护进程仍占用宿主锁，新守护进程暂无法完成接管。<br>**恢复动作**：① **等待重试**：稍候片刻再调 `service_status`（或执行 `jaxon-agents status`），看门狗可能正在完成超期终止与自动回滚；② **检查残留进程**：若重试仍报 `HANDOFF_STUCK`，请人类结合报错中的 `pid` 与 `state/logs/handoff-*.log` 检查本机残留的 `jaxon-agents` 守护进程（`dist/daemon/main.js`）并结束卡住的旧进程，随后运行 `jaxon-agents console` 或 `jaxon-agents status` 恢复服务；③ **反馈**：若重复发生，请人类保留 `state/logs/handoff-*.log` 与 `state/logs/daemon.log` 反馈排查。 |
| `DELIVERY_UNKNOWN` | 上一轮在 `dispatched` 与 `persisted` 之间遭遇崩溃 | `{ session_id, turn_id }` —— 先 `session_read` 核对末尾历史，再调用 `session_send(..., resolve_unknown_turn: { turn_id, action: "retry" \| "abandon" })`。 |
| `SESSION_BUSY` | 会话排队队列已满，或对忙碌中的 `JaXon` 会话发起并发请求 | `{ queue_length?, limit? }` —— 用 `session_read(wait_ms)` 等待轮次推进，或用 `session_send(delivery="steer")` / `session_interrupt` 处置。 |
| `STATION_SESSION_LIMIT` | `session_start` 或 `session_duplicate` 时，同一 (Station, 角色) 的未关闭会话数已达 `MAX_SESSIONS_PER_ROLE`（默认 5） | `{ limit, sessions }` —— 续用或关闭 `sessions` 中的会话后再新建或分叉。 |
| `DISPATCH_PRESCRIPTIVE` | 主控对 Station 成员的派单（`session_start` / `session_send` / `session_duplicate`）命中双层派单形式门（Tier 1 `S1–S4` 或 Tier 2 `JaXon's clerk` `CLERK_D1–CLERK_D4`，见 `§10`） | `{ findings: [{ class: "D1".."D6", rule: "S1".."S4" \| "CLERK_D1".."CLERK_D4", span, reason? }], allowed, fix }`（无论连续拒收多少次均不含人工放行链接、控制台放行带或例外 token）<br>**恢复动作（三条纯聊天化解路径）**：整条派单未送达、未分配 `turn_id`、会话状态不变。① 常规按 `fix` 指引改写为目标（`text` 仅写期望达成的结果与原因，`done_when` 写可观察结果，看板/文件通过 `refs` 引用，带独立出处的尺寸放入 `limits.size`）；② 若具体字句、位置或命令确系人类用户在聊天中亲口指定，将其原样放入 `user_mandates` 重发；③ 若人类需亲自向某成员交代做法，直接在控制台聊天框发送消息（`source: "human", delivery: "steer"`）。 |
| `SESSION_REPLACE_REQUIRED` | `session_send` 续用会话或 `session_duplicate` 分叉历史时触发会话续用检查信号（`exhausted / wrong_version / drift / lingering / follow_chain / window_high`） | `{ session_id, signals: [{ code, fact }], options, handoff?, window_pct?, hint? }`<br>**恢复动作**：若属于同一任务跟进或有明确理由继续，按 `options` 传入 `follows` 或 `proceed`（每个信号配额 2 次）；若上下文已耗尽（`exhausted`）或应换新会话，将交接信息写入看板后传入 `on_replace: "close_and_start_new"`（或分叉时改用更早的 `at_leaf`）。 |
| `CUE_NOT_DELIVERED` | 成员侧调用 `cue` 时全部目标均未送达（`reason: "no_session" \| "context_exhausted" \| "hop_limit" \| "mixed"`） | `{ reason, skipped: [{ target, session_id?, reason, detail? }], cue_ids?, escalated_to_master?, hint? }`<br>**恢复动作**：① 当 `reason` 为 `"context_exhausted"`（或混合原因中含 `escalated_to_master`）时，表明目标角色近期活跃会话窗口占比 `>= 90%`、已触发 `exhausted` 信号或仅余超期陈旧会话：守护进程已为每个耗尽目标将 `{ kind: "cue_context_exhausted", cue_id, station_id, from, to, board, detail, exhausted_sessions }` 落盘并 `flush` 到 `state/stations/<id>/cues.jsonl`，同时触发同站高优检查点唤醒 `master`；**发件成员不需要再做任何后续动作（无需补写看板、无需重试或再转告 `master`）**。`master` 从等待唤醒（`session_read` 返回 `return_reason: "station_event"`）或五入口（`station_get / board_read / session_read / session_list / station_search`）读取一次消费的 `station_events` 后，应立即为对应角色新开干净会话并关闭已耗尽及陈旧的旧会话（部分目标送达、部分耗尽时，`cue` 正常成功返回 `{ cue_ids, delivered_to, skipped, escalated_to_master }`，耗尽目标同样自动冒泡给 `master`）；② 仅当全部未送达、无耗尽冒泡且含 `no_session` 时返回 `hint: "Write the conclusion on your board so the master can open a session."`，由成员将结论留在看板等待 `master` 开设会话。 |
| `INVALID_ARGUMENT` | `init_jaxon` 传凭据字段、`connection` 与 `base_url` 并用、非回环 `base_url`、`usable >= 2` 未指定连接或 `label` 重名、`protocol / provider` 脱离 `base_url`；或 `session_switch` 取值非法或对 `JaXon` 设置、`apply_to_sessions` 含非该预设的 `session_id`（附 `not_of_preset`）、`source_revision` 与改动参数并用、`station_duplicate.agent_map` 含未知源角色、`session_interrupt(turn_ids: [])` 为空数组、`session_send(promote_turn_id)` 同时携带正文参数或 `delivery: "queued"`、或 `user_mandates` 为空/空白 | `{ field?, not_of_preset?, role?, reason? }` —— 按字段提示修正参数（整次调用原子拒绝，不产生半成品改动；`init_jaxon` 参数错误不消耗单次额度）。 |
| `AGENT_NOT_IN_STATION` | `session_start(station)` 的角色不在生效名单中 | `{ station_id, agent, agents, station_pending? }` —— 若含 `station_pending`，按 `§5.4` 完成排队切换后再启动。 |
| `STATION_NOT_FOUND` / `STATION_INVALID` / `STATION_AGENT_NOT_FOUND` / `STATION_IN_USE` | Station 不存在、配置不合 Schema、引用未知预设、或删除时仍有未关闭会话 | 按提示修正参数，或先对 `sessions` 逐一执行 `session_close`。 |
| `BOARD_FORBIDDEN` / `BOARD_VERSION_CONFLICT` / `BOARD_TOO_LARGE` | 看板写入超出自身权限范围、`expected_version` 冲突或内容超 16KiB | `{ owner, current_version?, bytes?, limit? }` —— 重新 `board_read` 获取最新看板内容，合并有效结论并精简后重写。 |

[228 more lines in file. Use offset=221 to continue.]
| `REVISION_CONFLICT` | `agent_update / station_update` 的 `expected_rev` 不匹配 | `{ current_revision }` —— 重新 `agent_get / station_get` 后基于最新 revision 更新。 |

---

## 5. Station 协作站、看板注入、成员侧工具与排队切换协议

### 5.1 平等会话与共享角色看板

1. **会话一律平等**：`session_start` 只负责新建。**同角色并行直接多开会话**（对已有未关闭会话的角色再次调用 `session_start` 新开，或调用 `session_duplicate` 从已有上下文分叉，结果带 `same_role_sessions`，均受每个 (Station, 角色) 未关闭会话数 ≤ `MAX_SESSIONS_PER_ROLE` 默认 5 约束）；要续用某个会话用 `session_send`。每个会话拥有独立生命周期（创建 → `running ⇄ idle` → `dormant` → `closed`，`failed` 可经 `session_send` 恢复），关闭或失败只影响它自己。**`agent_duplicate` 用于需要不同配置（不同模型/连接、不同系统说明、不同工具集）的角色变体**。
2. **同角色共用一块看板**：同一角色的全部会话共享同一块 `<your_board>`。当同角色存在其他未关闭会话时，服务端自动启用隐式版本校验，成员在改写看板前以最新看板内容为底合并结论。
3. **看板承载结论 vs `cue` 主动提醒**：写入看板（`board_write`）仅被动记录状态、结论与文件路径指针，不自动触发步骤；成员写完看板后如需同伴知晓，显式调用 `cue` 发送主动提醒（会唤醒空闲同伴查阅看板，见 `§5.3`）；而任务派发、阶段推进、回环与换会话均由主控结合看板信息裁决发起。

### 5.2 冷启动与修订描述送达（`station_context`）

守护进程为每个 Station 维护送达状态（`cold | delivered | revised`）：
- **冷启动送达（`reason: "cold_start"`）**：当 Station 处于未激活态且标记为 `cold` 时，主控对该 Station 的第一次成功调用自动附带完整 `station_context`，随后置为 `delivered`，激活期内后续调用不再重复附带。
- **修订送达（`reason: "revised"`）**：激活期内排队变更完成原子切换时，当次调用（或紧随其后的第一次归属调用）自动附带更新后的 `station_context(reason="revised")`。
- **复位**：当 Station 内所有激活成员均转为 `dormant / failed / closed` 退出激活期，或守护进程重启时，状态复位为 `cold`。

### 5.3 成员会话每轮 `system` 自动注入与成员侧专属工具（不暴露在主控侧 MCP 工具集中）

成员会话在每轮启动前（`before_agent_start`），由 `dist/stations/station-member.entry.js` 拉取 `member_context` 并消费当前收件箱中的待处理 `cue`，按以下固定结构追加到 `system` 末尾：

```xml
<station id="stn_..." name="dev-loop">
...生效的共享 Station 描述与 STATION.md 规则...
</station>
<station_member agent="coder" session="ses_...">
...角色身份、共享看板合并提示、三项不可变内置协作本能与 cue 使用说明...
</station_member>
<master_board>
...主控 master 看板当前全文...
</master_board>
<your_board>
...该角色看板当前全文...
</your_board>
<station_metadata station_revision="rev_0001" master_board_version="4" your_board_version="2" />
<cues>
from=reviewer session=ses_... at=2026-... board=reviewer version=3 message="Review notes updated"
</cues>
```

**`<station_member>` 固定段内置三项不可变协作本能**（守护进程按会话语言择一写死注入中/英文定稿文字，不含动态变量，不由 `STATION.md` 覆盖或删除，会话生命周期内字节恒定，`I6`）：
1. **开工即更看板**：每轮收到新任务或切入新目标时，在调用写/执行类工具或展开长链路操作前，第一步先调用 `board_write` 更新自身角色看板，写明正在推进的目标与做法并归档过期结论（确保 `JaXon's clerk` 生成活动图 `progressive` 主题时读到反映当前任务的新看板，并与 `write_without_board` 预警及 `approach_before_write` 指标闭环）。
2. **放开使用 `cue` 横向协同**：需要同事对齐设计、核对接口、审阅产出或协同排查时，先把实质内容写在自身角色看板上，再主动调用 `cue` 直接向同事发起平级请求（运行中的同事通过 `steer` 即时收到，空闲同事直接被唤醒），无需事事绕经 `master` 中转；收到的 `cue` 在自身看板给出回应前是一项待办，一个问题回应一次即可。
3. **职责范围内对 `master` 错误判断直接叫板**：以 `master` 的整体方向与人类用户在 `User mandates` 中的直接指定为准；但在自身专业职责范围内，若发现 `master` 的判断存在事实错误、契约冲突、违背硬边界或越界指定具体做法，有义务在自身角色看板显著位置直接指出并列明事实依据与正确方案，不得盲从执行错误判断。

**成员侧注册的 3 个专属工具**（仅在成员会话内部可见，位于 `§2` 主控侧 MCP 工具集之外）：

| 成员工具名 | 参数签名 | 核心语义与联动机制 |
|---|---|---|
| `board_read` | `owner?: string` | 省略 `owner` 时列出 Station 所有看板元数据及当前 `pending_cues`；传入同事角色名时读取该同事看板全文（`master` 看板与自身角色看板已在 `system` 中注入，直接阅读即可）。 |
| `board_write` | `*content: string`（≤16KiB）<br>`expected_version?: number` | 更新自身所属角色的看板（见 `I3`）。成员在开工首步、完成阶段性子步、遇到卡点或收尾交付时更新核心结论与文件引用。 |
| `cue` | `*to: string[]`（1–8 个目标角色名或成员 `session_id`）<br>`message?: string`（可选单行原因，≤100 Unicode 字符） | **同事间平级看板提醒**（见 `I3`、`I4`）：成员先将结论与指针写入自身看板，再发 `cue` 提醒相关同事查阅（`master` 读取所有看板，不属于 `cue` 目标）。<br>• **第一步：近期活跃候选集筛选（Recency Gate，`CUE_ACTIVE_RECENCY_MS = 1800000` / 30 分钟，支持 `JAXON_CUE_ACTIVE_RECENCY_MS` 覆盖）**：按角色名解析时，若无未关闭会话则记 `skipped: "no_session"`；若有未关闭会话，仅将当前处于忙碌/待处理（`starting / running / stopping / waiting_input` 或 `queued_turns > 0`），或处于 `idle / dormant / failed` 且 `load.idle_ms <= CUE_ACTIVE_RECENCY_MS` **且未被该角色下更晚活跃的新会话接替**的会话纳入近期活跃候选集。超期闲置或已被新会话接替的陈旧会话一律排除，绝不唤醒、不排队、不投递（若仅有陈旧会话，记 `skipped: "context_exhausted", detail: { stale_only: true, session_id, idle_ms }`）。<br>• **第二步：上下文冗余上界熔断（`context_exhausted`，`CUE_CONTEXT_EXHAUSTED_PCT = 90`）、不回退陈旧会话与自动冒泡 `master`**：当目标会话 `load.window_pct >= 90` 或已触发 `exhausted` 信号（`window_pct >= 95`、`compactions >= 1 && post_compaction_pct >= 80` 或 `recover_failures >= 2`）时判定为 `context_exhausted`。<br>  - **路由与不回退**：同一角色并行存在健康与耗尽会话时，跳过已耗尽会话、只投递健康会话；当近期活跃候选集全部耗尽（含同角色多会话均耗尽）、仅有陈旧会话、近期耗尽与陈旧并存，或按 `session_id` 指定的会话已达上界时，**严禁回退唤醒或切入更早残留的陈旧会话**，对耗尽与陈旧会话均不唤醒、不排队、不投递，记入 `skipped: "context_exhausted"`。跨目标部分成功、部分耗尽时，健康目标正常送达，耗尽目标照常冒泡（成功返回 `{ cue_ids, delivered_to, skipped, escalated_to_master }`）；全部目标均未送达时返回 `CUE_NOT_DELIVERED`（附 `cue_ids` 与 `escalated_to_master`）。<br>  - **持久化、去重与发件成员零后续动作**：对每个出现耗尽（含 `stale_only`）的发送目标，守护进程去重写入 **1 条** `{ kind: "cue_context_exhausted", cue_id, station_id, from, to, board, detail, exhausted_sessions }` 到 `state/stations/<id>/cues.jsonl` 并 `flush`（同一 `cue` 中同角色存在多个已耗尽会话时仍只写 1 条，全部耗尽会话细节收入 `exhausted_sessions`）；**发件成员不需要再做任何后续动作（不补写看板、不重试）**。<br>  - **高优唤醒与 `master` 五入口读即消费**：落盘同时发布同站高优 `checkpoint` 事件；`watch_station !== false` 的同站 `session_read` 在 `wait_until="checkpoint" / "change" / "turn_end"` 三种模式下均在 **`< 1 s`** 内以 `return_reason: "station_event"` 提前唤醒（等待前已有未读耗尽事件且 `wait_ms > 0` 时立即返回、`waited_ms: 0`）。事件通过 **`master` 五个读取入口**（`station_get`、`board_read`、`session_read`、`session_list`、`station_search`）顶层的 `station_events` 字段返回并立即消费：每站维护单一持久字节高水位 `state/stations/<id>/cue-master-offset`（`cues.jsonl` 保留历史不删除），首次任一 `master` 入口读取（无需等待、无需游标即可读到）即推进高水位，此后其余入口、旧游标（含带旧游标再次等待，会正常超时不再被旧 `cue` 唤醒）或守护进程重启后均不重报；未读事件在重启后首次 `master` 读取仍可消费一次；多入口并发读取合计仅消费一份；人类控制台查看历史不消费该水位；`station_search` 只消费命中站，无 `station` 过滤的全局 `session_list()` 消费所有存在未读事件的站。<br>• **空闲唤醒与运行中 `steer` 切入**：对通过筛选与熔断的近期活跃会话，`idle / dormant` 时立即唤醒开轮；普通 `running` 时在安全工具步边界以 `steer` 即时切入（旧轮记 `aborted / abort_reason: "steer"`，已输出历史与原有队列保留）；`starting / waiting_input` 或正在执行 `cue` 轮次时收入 `pending_cues` 待边界送达。<br>• **防循环跳数上限（`hop >= 5`）**：每次由 `cue` 触发的轮次递增跳数 `hop`；当 **`hop >= 5`**（`CUE_HOP_LIMIT = 5`）时拒绝继续自动触发（返回 `hop_limit`）。 |

### 5.4 激活期排队增减员（`station_pending`）与原子切换

在 Station 激活期间调用 `station_update` 修改成员名单或 `STATION.md` 时：
1. **排队提示**：若当场存在阻碍切换的会话，返回 `takes_effect: "queued"`，并在后续该 Station 的工具结果中持续附带 `station_pending: { current_revision, target_revision, join, leave, rules_changed, blocked_by }`（其中 `blocked_by` 列出 `reason: "busy_turn"` 的在途忙碌会话与 `reason: "must_close_to_leave"` 的待离职未关闭会话）。
2. **自动切换条件**：一旦满足 **① 该 Station 无在途忙碌轮次**（留任成员处于 `idle | dormant | failed` 可直接切换）且 **② `leave` 名单中的待离职成员会话均已 `session_close`**，守护进程立即原子切换生效快照并返回 `station_context(reason="revised")`。
3. **主控处置步骤**：看到 `station_pending` 后暂停派发新轮次 $\rightarrow$ 等待 `busy_turn` 会话收尾 $\rightarrow$ 对 `must_close_to_leave` 会话调用 `session_close` $\rightarrow$ 读取返回的 `station_context(reason="revised")` 后向新成员派单。

---

## 6. 主控放权准则与事件级检查点按阶段拉长等待策略 (`Waiting Policy`)

1. **目标级放权（Delegate Authority，见 `§10`）**：
   - 派单前在 `master` 看板写清任务目标、硬边界、定稿 `PLAN.md` 路径与验收标准；
   - `session_start` / `session_send` / `session_duplicate` 的 `prompt` 仅传递目标（期望达成的结果与原因），把人类用户亲口指定的字句/位置/命令放入 `user_mandates`，将看板或文件通过 `refs` 引用，可观察条件放入 `done_when`，带独立出处的尺寸放入 `limits.size`，将如何规划、如何写代码、如何审校或测试交给各专业角色自主决定。
2. **读状态与等待分离，并行优先（Snapshot vs Event-Driven Wait）**：
   - 发出 `session_start` 或 `session_send` 后，先启动其他可并行的独立子 Agent 或处理主控侧工作；
   - **`session_list` 是纯集体快照**：立即返回（`< 1 s`）全体会话状态与各会话监控区间活动摘要 `activity_summary`（不接受 `wait_ms / wait_any`）；
   - **等待归 `session_read`**：用 `session_read(session_id, after=cursor, wait_ms=...)`（默认 `wait_until="checkpoint"`、`watch_station=true`，单次上限 `MAX_WAIT_MS = 240000` ms / 240 秒，超限自动截断并返回 `effective_wait_ms: 240000, wait_clamped: true`）监督并等待目标会话。
3. **事件级检查点提前唤醒与按阶段拉长 `wait_ms`（Initial Probe + Progressive Lengthening）**：
   - **为什么放宽至 240 秒且安全**：在默认 `wait_until="checkpoint"` 下，中途纠偏安全由**事件级提前唤醒**保障——成员调用 `board_write` 更新看板（`board_update`）、发送 `cue`（`cue_sent`）、首次调用写/执行类工具（`phase_write`）、每完成 3 次工具调用（`step_budget`）、发生工具报错或未写看板先动手或重复打转（`drift_signal`）、收到人类或另一主控外部介入（`external_intervention`）、发生同站异动（`station_event`，含同站其他成员完轮/写看板/发 `cue` 以及未送达 `cue` 如 `no_session` 或持久化为 `station_events` 的 `cue_context_exhausted`；已消费的旧事件不再唤醒旧游标等待）或轮次结束（`turn_end`）时，均在 **`< 1 s`** 内立即打断等待提前返回。
   - **等待用法对照表**：

| 想做的事 | 做法 |
|---|---|
| 看全貌与区间互动摘要 | `session_list()`，立即得到全体快照与各会话的 `activity_summary`（含区间内 `cues.{sent, received}` 与外部 `user_segments` 100 码点截断预览） |
| 刚派单后的首探把控（Initial Probe） | `session_read(session_id, after=cursor, wait_ms=25000)`（**首探推荐 `20000–30000` ms**，默认 `wait_until="checkpoint"`）。成员开工首步调用 `board_write` 更新看板、或触发 `write_without_board` 偏航时均会立即提前唤醒主控 |
| 方向已确认或单步长生成/长命令/长思考期（Progressive Lengthening） | 一旦成员已更新看板且做法方向无误，或前一次等待以 `return_reason="timeout"` 返回且 `turn_progress` 显示仍在健康输出/思考/执行（`phase` 为 `responding / mutating / exploring`、流活跃度心跳 **`last_output_age_ms`** 随正文流 `text_delta` 或**思考流 `thinking_delta`** 正常推进），**按阶段果断拉长 `wait_ms`（`60000 -> 120000 -> 240000` ms）**，严禁固定以 20–30 秒短间隔机械重复轮询。拉长 `wait_ms` 期间，`wait_until="checkpoint"` 仍在写看板、发 `cue`、首次写文件、每 3 步工具、报错打转或同站异动时 `< 1 s` 即时唤醒 |
| 已核对方案无误、只需等本轮定稿 | `session_read(session_id, after=cursor, wait_ms=120000, wait_until="turn_end")`（可拉长至 `240000` ms）；遇 `drift_signal`（工具报错/重复打转）、外部介入或同站高优异动（`failed / waiting_input / no_session / context_exhausted / human`，均以 `return_reason="station_event"` 返回）仍会在 `< 1 s` 内立即提前唤醒 |

   - **游标连续**：每次续读传入上次返回的 `after=cursor`；若客户端侧等待超时，携带同一 `cursor` 重新调用即可。

---

## 7. 角色会话换用策略 (`session_switch`) 与「续用 / 分叉 / 新开 / 换源」权衡

### 7.1 属性定位与核心术语

每个成员预设可配置 `session_switch: "strictly_eager" | "eager" | "balanced" | "conservative"`（缺省为 `"balanced"`，随预设版本化保存在 `settings.json` 的 `jaxonSessionSwitch` 键中；参数契约见 `§2.3`），表示**该角色对上下文冗余度的容忍度**：容忍度越低，越早建议新开会话；容忍度越高，越倾向持续续用。它是**角色的属性**、作用于该角色的全部会话，可在 `agent_list`、`agent_get`、`station_get.agents` 与 `session_list` 条目的 `station.session_switch` 中直接读取。该属性是供主控裁决的建议元数据（`I5`），同会话经济（前缀稳定、缓存热、少重冻）与适时换会话（在历史变成负担时停止续用）同等重要。

**统一判定术语**：
- **任务**：主控派给成员的一个交付目标——同一目标的追问、补充、返工、评审意见修正属于**同一任务**；派出新的目标（不同交付物）即**新任务**。
- **场景/版本**：一个特性、一个版本、一轮验收所圈定的范围，下含多个任务（例如「实现 §16.14」「验收 0.3.0-rc1」）。换特性、换版本（出了新包或新提交需从头对照）、换验收对象，即换场景/版本。
- **混乱信号**（`balanced` 档的换会话判据，满足**任一**条即算混乱；上下文占比高但历史连贯、无以下信号不算混乱）：
  1. 历史中**同一对象的多个版本并存且已过期**（如同一文件、文档、包读取或测试了 ≥ 3 个不同版本），成员开始混淆版本；
  2. **已被推翻的结论或设计仍在上下文中**，成员引用旧结论、旧函数名或旧路径；
  3. 历史主体是**与当前任务无关的已完成场景**（大段探索、旧日志、旧测试输出），新任务需要反复「先读最新再对照」；
  4. 回答与最新版本不符，或同一错误被纠正后重复出现。
- **明确指定**（`conservative` 档的换会话判据）：主控或人类在 `master` 看板或派单中**写明要换会话**（如「下一阶段请用新会话」）；成员在自身看板写「建议换会话」仅作为给主控的提示，不构成明确指定。

### 7.2 四档语义判定表与共同规则 (`strictly_eager / eager / balanced / conservative`)

| 维度 | `strictly_eager`（`Strictly eager`） | `eager`（`Eager`） | `balanced`（`Balanced`，**默认**） | `conservative`（`Conservative`） |
|---|---|---|---|---|
| **一句话** | 一个任务一个会话 | 一个场景/版本一个会话 | 混乱了才考虑换 | 明确指定才换 |
| **续用 (`session_send`)** | 同一任务内（追问、补充、返工、评审意见修正） | 同一场景/版本内的多个任务与返工 | 无混乱信号时一律续用（含阶段切换） | 一律续用 |
| **换（常规情形）** | 新任务；任务交付后关闭 | 场景或版本切换；新版本出包后的复测、复审 | 出现任一混乱信号（1–4） | 仅在「明确指定」时 |
| **交付后处置** | 交付即关 | 场景内的交付继续使用；场景结束（该版本验收完成、特性发布）后关 | 交付本身不触发关闭 | 保持 |
| **缓存已过期** | 任务结束已关；未结束则续用 | 本身不触发换 | 本身不触发换；上下文较大（≥ 50%）时作为「先查混乱信号」的提醒 | 本身不触发换 |
| **控制台辅助提示水位** | 无占比提示（按任务边界裁决） | 上下文 ≥ 30% 提示 `Check whether the scenario/version has changed` | 上下文 ≥ 50% 提示 `Check for stale or mixed-version context` | 无占比提示 |
| **典型适用角色** | 评审（`reviewer`）、一次性调研、文档审校 | 测试（`tester`）、按版本验收、按特性迭代的编码 | 规划与设计（`planner`）、综合型、文档主笔 | 长周期实现、熟悉大代码库后收益递增的核心编码 |

**共同规则（覆盖上表常规情形）**：
1. **技术必要，所有档位（含 `conservative`）一律换**：会话 `failed` 且无法恢复或恢复代价高于新开；上下文已达窗口上限且压缩也无法继续工作。此时新开会话并按交接清单（当前目标、头条硬边界、定稿文档路径、未决问题、下一步首个动作）交接。
2. **质量信号，前三档一律换**：反复忘记约定、重复犯同一错误、被无关历史干扰。`conservative` 档在看板与 `session_list` 提示主控，仍由「明确指定」决定。
3. **重冻前夕**：`master` 看板头条硬边界刚变更、下一轮将触发整段历史重冻时，前三档若上下文很大倾向先换（新开只需写一份短前缀）；`conservative` 仍由「明确指定」决定。
4. **水位独立性**：百分比（30% / 50%）仅是提醒主控去核对的辅助提示水位，不是自动换会话的判定条件，且与上下文批量压缩阈值相互独立。
5. **主控裁决边界**：档位只移动常规情形的判据；成员侧看不到档位，仅在开工自查（上下文超半、缓存过期或只需结论）时在看板写「建议换会话」供主控参考。

### 7.3 「续用 / 分叉 / 新开 / 换源」四选一决策步骤与成本口诀

每次对已有成员会话再次派单前，主控按以下 **6 步决策流程**裁决：
1. **读档位**：从 `session_list`（`station.session_switch`）或 `station_get.agents` 读取该角色的 `session_switch`。
2. **查共同规则 1（技术必要）**：会话 `failed` 无法恢复或窗口已满压缩无效 $\rightarrow$ **换（关闭并新开）**，结束。
3. **按档位问一个核心问题**：
   - `strictly_eager`：这次派单是同一任务的追问/返工，还是新任务？新任务 $\rightarrow$ **换**（旧会话在交付时关闭）；
   - `eager`：还在同一场景/版本里吗？场景结束或版本已更新 $\rightarrow$ **换**；
   - `balanced`：对照混乱信号 1–4，**任一**成立 $\rightarrow$ **换**；都不成立 $\rightarrow$ **续**（哪怕上下文占比已不小）；
   - `conservative`：主控或人类是否在看板/派单里明确写了要换？没有 $\rightarrow$ **续**。
4. **查共同规则 2、3**：前三档若出现质量信号，或处于重冻前夕且上下文很大 $\rightarrow$ **换**；`conservative` 记入看板，由「明确指定」决定。
5. **执行新开交接**：决定换会话时，先确认交接清单（目标、硬边界、定稿路径、未决问题、首个动作）已落到看板与文件，再调用 `session_close` 关闭旧会话、`session_start` 新开会话（派单只写目标与看板引用）。
6. **区分「分叉（`session_duplicate`）」与「原地换源（`agent_update`）」**：
   - **续用（`session_send`）**：最省成本，直接命中热缓存延续原会话；
   - **分叉（`session_duplicate`）**：当需要**保留同一份上下文再走另一条路**（并行试探两种方案、同一上下文分头做两件事、从较早叶子 `at_leaf` 重来）且不打扰原会话时使用。**分叉带着与源会话同样大的历史，首轮要整段重发**，因此它只服务于「保留上下文分叉」，缩小上下文的路径仍是第 2–5 步的「关闭、新开、看板交接」；
   - **新开（`session_close` + `session_start`）**：最干净，彻底剥离过期历史噪音；
   - **原地换源（`agent_update(apply_to_sessions / source_revision)`）**：当需要切换模型或连接时，若历史很大且无需保留过程，新开会话更省；若需要保留当前上下文继续工作，用 `agent_update` 原地切换来源（切换不改 `system` 前缀字节，但该会话对新模型的提示缓存是冷的，切换后首轮按写入价重新缓存整段历史，度量记为 `source_switch`；已 `closed` 会话需换新模型续用上下文时，调用 `session_duplicate(preset_revision="latest")`）。

> **成本权衡口诀与调档准则**：
> - **成本估算**：$\text{续用成本} \approx \text{历史 Token} \times \text{缓存读价} \times \text{后续轮数}$；$\text{新开成本} \approx (\text{交接内容} + \text{重读文件 Token}) \times \text{缓存写价}$（常见提供方读写价比例约 $1 : 12.5$）。预计还要多轮且历史又大又杂就换；只剩一两轮且缓存正热就续。
> - **用数据调档（`agent_update(session_switch)`）**：某 `balanced` 角色常见版本混淆或重复犯错 $\rightarrow$ 调为 `eager` 或 `strictly_eager`；某 `strictly_eager` 角色每单都要重读大量相同文件、交接成本高于收益 $\rightarrow$ 调为 `eager`；某 `eager` 角色场景很长、换会话后质量下降 $\rightarrow$ 调为 `balanced`；某 `conservative` 角色长期出现质量信号 $\rightarrow$ 调低一档。

### 7.4 统一判定示例表 (`D1–D12`)

表中「续」＝继续调用 `session_send` 复用原会话；「换」＝调用 `session_close` 关闭旧会话并用 `session_start` 新开、通过看板交接：

| 编号 | 档位 (`session_switch`) | 情景 | 判定 | 理由 |
|---|---|---|---|---|
| **D1** | `strictly_eager` | 评审者刚交付了对 v1 实现的评审，主控追问「第 3 点的行号补一下」 | **续** | 同一任务的追问 |
| **D2** | `strictly_eager` | 同一评审者交付后，主控要它「评审修复后的 v2」 | **换** | 新任务（新的交付物），旧会话应已关闭 |
| **D3** | `strictly_eager` | 一次性调研已交付结论，主控要再调研另一个主题 | **换** | 新任务 |
| **D4** | `eager` | 测试者已测 0.3.0-rc1 的 SL1–SL5，主控派它继续测同一包的 SL6–SL9 | **续** | 同一场景/版本内的新任务 |
| **D5** | `eager` | rc2 出包后，主控要同一测试者复测 | **换** | 版本变了，旧版本数据只会混淆 |
| **D6** | `eager` | 编码者完成 §16.13 的实现并通过评审，主控派它实现 §21 P1 | **换** | 场景（特性）切换 |
| **D7** | `balanced` | 编码者在同一特性内连续修了三轮评审意见，历史连贯，上下文已到约 60%，没有混淆 | **续** | 无混乱信号；占比只是提醒去核对 |
| **D8** | `balanced` | 同一编码者先后做了三个特性，同一源文件在历史里读了 4 个版本，它引用了已删除的函数 | **换** | 混乱信号 1、2 |
| **D9** | `balanced` | 主控从「设计」阶段进入「实现」阶段，同一规划者要继续，历史里只有当前设计、没有过期版本 | **续** | 阶段切换本身不是混乱信号 |
| **D10** | `conservative` | 长周期实现者上下文约 85%，已压缩两次，仍能正确工作，master 看板没有写要换 | **续** | 未明确指定 |
| **D11** | `conservative` | master 看板写明「下一阶段请用新会话」 | **换** | 明确指定 |
| **D12** | `conservative` | 该会话 `failed`，恢复多次失败 | **换** | 共同规则 1（技术必要）；成员写「建议换会话」但无上述情形时则续 |

---

## 8. 构建产物分离、运行态更新提示边界与临时目录契约 (`src/ -> dist/`)

1. **源码与运行态隔离**：守护进程、薄中继与内置 Pi 扩展均从 `<ROOT>/dist/` 加载。修改 `src/` 或运行 `npm run typecheck`（`tsc --noEmit`）期间，`dist/` 指纹保持不变，运行中的守护进程与会话持续稳定工作。
2. **原子构建发布 (`npm run build` / `scripts/build.mjs`)**：在构建锁内将 `src/` 编译至 `.dist-staging/`，拷贝静态资源并生成含确定性哈希的 `BUILD_INFO.json`，最后通过 `rename` 原子替换 `dist/`。
3. **运行态分流（源码态彻底静默 vs 打包安装版仅向 `master` 提示更新）**：
   - **源码/开发运行态（`mode: "source"`）**：不启动 `UpdateService`、零网络检查，`service_status` 与所有 MCP 工具返回均不含 `runtime`、`update`、`outdated` 或 `update_notice`；发现 `dist/` 新构建后在静默窗口（无忙碌会话、无运行中登录流程、无在途操作）将 `idle` 会话优雅转为 `dormant` 并静默自重启（`reexecSelf`）切入新构建，不向 MCP 客户端或 Web 控制台发出任何更新或重载横幅（若接棒超时卡住则抛出 `HANDOFF_STUCK`，见 `§4`）。
   - **打包安装版（`mode: "npm"`，`RELEASE` 存在）**：`UpdateService` 在后台检查版本；仅当已发现或已暂存的目标版本严格高于当前版本（`semver(candidate) > semver(current)`）时，向主控侧 MCP 通路返回纯结构化 `update_notice: { current, latest, state, tier, blocked_reason }`（`service_status` 每次返回，其余主控侧 MCP 工具对同一连接同一 `latest` 仅首次成功调用附带一次；成员侧工具与 Web 控制台均不渲染任何更新横幅）。
4. **跨平台通用临时目录与同卷原子 `rename` 边界**：
   - **POSIX（Linux / macOS）通用临时目录固定为 `/tmp`**：候选包构建导出（`scripts/pack-candidate.mjs`）、隔离测试台架与一次性命令 scratch 目录统一在 `/tmp` 下创建（权限 `0700`；配合 `GIT_CEILING_DIRECTORIES=/tmp` 或显式 `--git-dir / --work-tree` 隔离 `/tmp` 上散落的 `.git`）。原生 Windows 解析至标准用户临时目录（`TEMP / TMP / os.tmpdir()`）。
   - **同卷原子 `rename` 事务文件留驻原位**：`DATA_ROOT` 内依赖 `fs.rename` 原子落盘的状态文件、看板修订与 `releases/.staging-*` 暂存目录保持在目标所在目录或同一 `DATA_ROOT` 卷内，不跨卷移入 `/tmp`。

---

## 9. 向外部读者取样（layman 协议）

真人读文档是扫读、卡住、走人。向 layman 取样时，要测的是**劝退点**，不是理解力。

1. **扫读，不通读**：每次只给一份被测物；让它每次只看约 30 行，每屏只给几秒，看不懂或没兴趣就跳到下一个标题，想离开就停。**不要**说"读完""逐段分析""回答下列问题"。
2. **只要三点**：在第几行离开；离开时以为这是什么；本来想做什么。
3. **一次一个干净会话**：一个被测物新开一个会话，取样后关闭；不要在同一会话里细读第二遍或测第二份东西；只可对同一个离开点追问一次。
4. **多视角并行、并列记录**：可同时开多个会话，各扮演一个读者（首次访问者；只想装上就跑的人；英文非母语读者），每个视角一行结论，不投票。
5. **结论是输入**：逐条核对原文，每条记"采纳 / 不采纳 / 待证"与理由；个别条目有错只否那一条，不要否定整份反馈。详细记录写文件，看板只留一行摘要。

**提问模板**（把 `<对象>` 换成文件路径、页面地址或错误信息，必要时把第一句换成视角）：
你是第一次见到这份东西的普通读者，想弄清它是什么、对我有什么用。请像真人一样扫读 <对象>：每次只看约 30 行，每屏只给几秒，看不懂或没兴趣就跳到下一个标题，不要通读，也不要分析。一旦想离开就停下，只答三点：①在第几行离开；②离开时你以为这是什么；③你本来想做什么。

---

## 10. 文档类任务中主控的职责

主控在文档类任务里是**需求方与裁决者**，不是作者。你写：**读者是谁、读完应当能做什么**（目标）、**到哪里读**（引用）、**怎样算成**（验收，例如"随机取三位读者扫读，没有人在前 30 行离开"，见第 9 节）。你不写：改哪一节、分几段、首句怎么写、写多长；这些由撰稿成员决定并写在它自己的看板上。

成稿后你**裁决**：对照验收逐条判断，退回时说明理由并指向看板或文件，不要替它改。需要读者视角时按第 9 节取样；需要数据出处的限制（例如协议规定 ≤ 4KB）写进 `limits`，并引用一个不是你自己写的出处。守护进程会拒收替下级决定方法的派单（`DISPATCH_PRESCRIPTIVE`）；遇到拒收，按它给出的形状改写，不要换措辞重试。

### 10.1 派单信封、人类指令显式豁免（`user_mandates`）与双层派单形式门

主控对 Station 成员的派单（`session_start`、`session_send` 含 `steer`、`session_duplicate` 的 `prompt`）由守护进程在 MCP 工具入口统一校验并按固定版式渲染（`session_send(promote_turn_id)` 提升已入队轮次不引入新文本，免重检）：

| 参数 / 成分 | 约束规则与门控范围 |
|---|---|
| `text` / `prompt`（**G 目标**） | `<= 500` 个 Unicode 码点；仅陈述期望达成的结果与原因，过 Tier 1（`S1–S4`）与 Tier 2（`JaXon's clerk` 跨语言 `CLERK_D1–CLERK_D4`） |
| `user_mandates?`（**M 人类指定**） | 可选字符串数组，`1–6` 项，单条非空且 `<= 240` 个码点，总长 `<= 800` 个码点。**仅用于原样转达人类用户亲口指定的具体做法、字句、位置或命令**：该字段自身**豁免 D1–D4 与 S3（代码块/引用块）**，但仍受 **S1（信封总长 `<= 2000`）** 与 **S2（严禁将其他成员看板或助手输出伪装成人类指令转抄，D5）** 约束，且绝不豁免主控在 `text` 或 `done_when` 中自行编造的做法。成员信封显式标明 `User mandates (explicitly specified by the human user):`；`user_mandates` 仅限 MCP tool calling 参数与成员派单信封，不在任何控制台界面或历史接口中显示、也不对用户暴露 |
| `refs?`（**R 引用**） | `<= 12` 项（`board: "<角色>[@版本]"`、`file: "<路径>"` 可附 `sha256`、`session: "<id>"` 可附 `leaf`、`url: "https://..."`）；守护进程校验目标存在（`S4`），只引用不粘贴 |
| `done_when?`（**A 验收**） | `<= 6` 条，每条 `<= 160` 个码点，描述结果成立时可观察的条件；与 `text` 同样过 Tier 1 与 Tier 2 检查 |
| `limits?`（**L 限制**） | `{ time_ms?, budget?, size?: { value, unit, source } }`；`size.source` 必须指向非主控独立出处（已跟踪的仓库文件或非 `master` 角色看板），缺失或指向 `master` 看板报 `size_source_not_independent`（`S4`） |

**双层派单形式门（Tier 1 结构快检 + Tier 2 `JaXon's clerk` 跨语言语义门控）**：
1. **第一层（Tier 1，0 ms 确定性结构与字节快检，无模型调用）**：
   - **`S1`（D6 长度与同轮未完成累计）**：单条 `text > 500`、`done_when` 单条 `> 160`（或 `> 6` 条）、`user_mandates` 超出 `1–6` 条 / 单条 `> 240` / 总长 `> 800`、整封信封 `> 2000` 码点，或同一目标会话在**当前未结束轮次（`starting / running / stopping / waiting_input` 及队列中未完成的 `queued` 轮次）10 分钟窗口**内累计 `text > 1500` 码点（**已 `completed` 的历史轮次已闭环，绝不跨轮计入或拼接到新轮次**）；
   - **`S2`（D5 大段原文转抄）**：`text`、`done_when` 或 `user_mandates` 与另一角色看板（24 小时内任一版本）或该角色最近 20 条助手输出存在 `>= 80` 个码点的连续重合片段；
   - **`S3`（D2 成稿块塞入）**：`text` 或 `done_when` 含围栏代码块（```` ``` ````）或连续 `>= 2` 行引用块（`>`）（`user_mandates` 豁免 `S3`）；
   - **`S4`（引用与限制出处）**：`refs` 目标不存在、`sha256` 不符，或 `limits.size.source` 非独立出处。
2. **第二层（Tier 2，`JaXon's clerk` 跨语言语义裁决，支持中、英、泰、日等任意语言）**：
   - 传入 `target_role.{agent, description}`、`active_turn_prior_texts`（仅限当前未完成轮次的前置派单文本，隔离已 `completed` 历史轮次）与 `dispatch.{text, done_when, user_mandates}`，专项拦截 `text` 与 `done_when` 中的 **`CLERK_D1`（子文件级内部编辑位置：具体行号、节号、函数/字段名）**、**`CLERK_D2`（指定具体成文字句、首尾句或精确标题文案）**、**`CLERK_D3`（指定分步执行顺序或段落/章节数量）** 与 **`CLERK_D4`（在 `limits.size` 之外私设字数/行数/句数/字节数限制）**；向审阅或外部读者取样角色交代已完成的过去时背景、点名目标文件或宏观主题、以及可观察验收条件均正常放行。
   - 内置 LRU 1024 指纹缓存（幂等重试 `0 ms`）、3000 ms 超时与 `task_id: "dispatch-gate"` 记账；当 `clerk` 未配置凭据或超时/不可用时，Tier 1 照常强制拦截，Tier 2 记 `clerk_degraded` 审计日志并在结果附 `advisory: { clerk_degraded: true, reason }` 优雅降级放行（`service_status.dispatch_gate_clerk = "degraded"`）。
3. **拒收后的三条纯聊天化解路径（无人工放行链接、无控制台人工放行控制带或例外 token）**：
   - **① 主控改写为纯目标（常规）**：依据 `DISPATCH_PRESCRIPTIVE` 返回的 `findings / allowed / fix` 删去具体做法，仅保留目标（`text`）、可观察验收条件（`done_when`）、引用（`refs`）与有独立出处的限制（`limits`）后重发；
   - **② 人类在聊天中向主控下达的具体要求写入 `user_mandates`**：若具体字句、位置或命令确系人类用户在与主控的聊天中亲口指定，主控将其原样放入 `user_mandates` 字段重发（豁免 D1–D4 与 S3，并仅在成员派单信封中标明，控制台界面不显示）；
   - **③ 人类在控制台聊天框直接与成员对话（`steer`）**：人类直接在控制台对话浮窗或会话详情页的聊天输入框向成员会话发送消息（`source: "human", delivery: "steer"`），不受派单形式门限制。

---

## 11. 实战配置与调用轨迹索引 (`examples/`)

- **客户端接入配置**：[`examples/mcp-clients/`](./examples/mcp-clients/)（`codex.toml`、`opencode.json`、`claude-code.json`）
- **Station 拓扑模板**：[`examples/stations/`](./examples/stations/)（`dev-loop`、`parallel-coders`、`research-writer`）
- **Agent 预设范本**：[`examples/agents/`](./examples/agents/)（`planner`、`coder`、`reviewer`、`tester`、本地免凭据 `local-qwen`、自定义网关 `custom-gateway`）
- **端到端调用轨迹**：
  - [`examples/workflows/01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)
  - [`examples/workflows/02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md)
