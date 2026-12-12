# JaXon Agents — Manual for Master Agents

> 🤖 **本文档是主控 Agent（Master Agent，即通过 MCP 接入的 Claude Code、Codex、OpenCode 等编码客户端）的技术与协议手册**；Station 成员子 Agent 与系统预设 `JaXon` 的契约作为参考章节一并保留。👤 **首次了解本项目的读者请先阅读主 README**：[**English (`README.md`)**](./README.md) · [**简体中文 (`README.zh.md`)**](./README.zh.md) · 📦 [**实战示例库 (`examples/`)**](./examples/)。
>
> **单一权威源索引**：本手册以固定获批产品与升级设计文档（`PLAN.md` 即归档定稿 `plan-archive/PLAN-v0.8.0-hotfix.2.md`，以及 `plan-archive/UPGRADE_0.8.0-hotfix.1_to_0.8.0-hotfix.2.md`）为唯一契约权威源（文中提及的仓库源码与产物路径仅作工程定位参考；若出现任何不一致，一律以固定 `PLAN.md` 与升级文档为准），遵循“同一事实只在一处权威声明、其余位置按章节引用”原则：
> - **全局安全与隔离不变量（`I1–I11`）**：见 `§1.4`
> - **主控侧 MCP 工具集（30 个）、`promise` 授权机制与控制台资源**：见 `§2`（冷启动 `init_jaxon` 流程见 `§2.2.1`）
> - **会话三态模型（`running / idle / closed`）、`aborts` 暂停门、连接目录（`Native/Harness` & `aliyunbailian`）、就绪状态机与来源切换**：见 `§3`
> - **结构化错误码与恢复动作**：见 `§4`
> - **Station 协作策略（`coordination` / 三种模式）、会话独立看板、5 块系统侧上下文与宿主边界、成员工具（4 个）与 `cue`**：见 `§5`
> - **主控放权、全量巡检守卫与事件级检查点等待策略（`wait_ms`、`before/limit` 分页）**：见 `§6`
> - **角色会话换用策略（`session_switch`）与 Continuity 建议（`on_replace` / `session_duplicate` / 换源）**：见 `§7`
> - **`src/ -> dist/` 构建、独立数据根、内容寻址归档（`.zst`）、Linux 边界与升级接棒**：见 `§8`
> - **向外部读者取样（`layman` 协议）**：见 `§9`
> - **文档类任务职责、派单形式门（`user_mandates` + `dispatch_boundary`）、提示粗审与屏蔽词（`blocked_terms`）**：见 `§10`
> - **实战配置与调用轨迹索引（`examples/`）**：见 `§11`

---

## 1. 进程拓扑、通信通道与身份边界

### 1.1 运行入口与进程职责（基于 `dist/`）

| 进程 / 入口 | 路径 / 命令 | 生命周期与核心职责 |
|---|---|---|
| **启动器 (Launcher)** | `dist/launcher.js`（npm 包 `bin.jaxon-agents`） | 仅依赖 Node 内置模块。`source` / `release` 上下文直接委派 `dist/index.js`；`installed` 上下文解析 `DATA_ROOT`、按 `runtime/current.json` 委派当前运行版（必要时持 `store` + `host` 锁自举入库），并附带 `JAXON_OFFER_PACKAGE` / `JAXON_OFFER_NODE`。 |
| **薄中继 (Relay) 与 CLI** | `node <ROOT>/dist/index.js`（无参走 stdio MCP 桥；带子命令走 CLI） | 随 MCP 客户端生灭。完成首行握手后在 `stdin/stdout` 与守护进程 IPC 端点间转发；若守护进程未运行，则以分离方式拉起守护进程并自动连接（`release` 上下文按 `current.json` 钉住的 Node 拉起 `<current>/dist/daemon/main.js`）。 |
| **常驻守护进程 (Daemon)** | `node <ROOT>/dist/daemon/main.js` | 同一 `DATA_ROOT` 唯一单例（持有 `host` 互斥锁）。承载 `OperationsCore`、`SessionSupervisor`、`AgentDirectoryStore`、`ConnectionManager`、`ReadinessService`、`StationStore`、`StationActivity`、`BoardStore`、`PromiseAuthority` 与本地 Web Console（回环监听，默认从 `http://127.0.0.1:7391` 起自动选取可用端口）。 |
| **人类 CLI 命令** | `jaxon-agents console [--json] [--open \| --no-open]`<br>`jaxon-agents status`<br>`jaxon-agents --version [--json]`<br>`jaxon-agents upgrade ...` | `console` 确保守护进程运行并打印 Web 控制台访问指引（默认不自动打开浏览器）；`status` 输出 `service_status` JSON；`--version` 打印版本与模式；`upgrade` 仅在打包安装（`npm`）模式可用（源码模式报 `SOURCE_MODE` 退出码 2）。 |
| **内置 Pi 扩展** | `dist/pi-host/mcp-bridge.entry.js`<br>`dist/stations/station-member.entry.js`<br>`dist/agents/jaxon-admin.entry.js` | `Pi` 会话启动时通过 `-e` 挂载：全员挂载 `mcp-bridge`；Station 成员会话挂载 `station-member`（注入成员协议与 4 个成员工具，见 `§5.3`）；`JaXon` 挂载 `jaxon-admin`。原生后端（`Claude Code`、`Antigravity`）不挂载成员工具扩展。 |

### 1.2 IPC 寻址、首行握手与 `JAXON_BACKEND`

- **数据根与 IPC 端点（仅支持 Linux）**：
  - `CODE_ROOT` 为执行文件向上查找到的首个含 `package.json` 的目录（`realpath`）。
  - 源码模式（`source`）下 `DATA_ROOT = CODE_ROOT`；独立用户实例下 `DATA_ROOT` 依次按 `$JAXON_HOME`、`$XDG_DATA_HOME/jaxon-agents`、`~/.local/share/jaxon-agents` 解析（`0700` 权限，不可位于源码树或 `node_modules` 内）。
  - Linux 下以 `sha256(DATA_ROOT)` 前 16 位派生实例锁与私有 IPC 端点（不再使用旧 `ROOT` 命名混淆跨实例隔离）。
- **首行握手 JSON**：
  1. **主控侧 MCP 连接**：`{"type":"mcp","fingerprint":"..."}`，后续字节流交由标准 MCP JSON-RPC（暴露 30 个对外 MCP 工具与 `jaxon://console` 资源，见 `§2`）。
  2. **JaXon 控制连接**：`{"type":"control","identity":"jaxon","fingerprint":"..."}`，供 `JaXon` 内部调用（免传明文 `promise_key`，由运行时按当次调用方权限与单目标作用域代持校验凭证）。
  3. **Station 成员控制连接**：`{"type":"control","identity":"member","session_id":"...","instance_id":"...","member_token":"..."}`，校验三元组通过后开放白名单操作：`board_read`、`board_write`、`cue`、`abort` 及内部上下文冻结。
- **`JAXON_BACKEND` Streamable HTTP**：未设置时严格沿用本地 socket 发现与自举；显式设置时仅接受带显式端口（`1..65535`）的 `host:port`、`http://host:port` 或 `https://host:port`（无 path/query/fragment/userinfo），固定连接 `/mcp`（支持 `application/json` 与 `text/event-stream`），禁止本地回退。非法格式于首次业务 RPC 报 `INVALID_BACKEND_ADDRESS`（`phase: "blocked", retryable: false, outcome: "not_executed"`）。

### 1.3 MCP stdio 前端连续性与幂等恢复

- **本地握手与离线发现（`<= 1000 ms`）**：前端桥在本地终结 `initialize / notifications/initialized`，利用静态发现快照或最后完整快照即时服务 `initialize / ping / tools/list / resources/list / resources/templates/list`；守护进程冷启动、断开或重启期间前端保持连接不断开（无 EOF）。
- **后台探测与两类断开错误**：
  - **未转发即失联**：首次探测及间隔 `1 / 5 / 10 / 30 / 60 s` 的五次额外探测（累计至少 106 s）仍失败后返回 `DAEMON_UNAVAILABLE`（`phase: "connecting" | "restarting", retryable: true, outcome: "not_executed"`）；阻断/维护硬停立即早返回 `retryable: false, outcome: "not_executed"`。可用原参及未失效的 `promise_key` 重试。
  - **已转发但断链结果未知**：返回 `DAEMON_RESTARTED`（`phase: "restarting", outcome: "unknown"`）。`retryable` 仅对不推进状态水位的纯读取及携带 `client_request_id` 的幂等写入为 `true`（可能推进 `cue-master-offset` 的五入口读取等未知结局为 `false`）；写操作重放须携带原 `client_request_id` 及当前有效的匹配作用域 `promise_key`（`station_duplicate` 须同时携带有效全局 `promise_key` 与源站 `source_promise_key`）。
- 从不可用恢复至新 `ready` 后端代时，向已初始化前端推送 `notifications/tools/list_changed`。

### 1.4 主体权限矩阵与全局不变量（`I1–I11`）

| 通道 / 主体 | 凭据与全局策略权限 | 可用工具集合 | Station 看板写入范围 |
|---|---|---|---|
| **主控 Agent (`front="master"`)** | 凭据与全局策略由人类在控制台或本机配置管理（`I1`、`I10`） | 30 个对外 MCP 工具（18 受管 + 12 豁免）+ `jaxon://console` 资源（`§2`） | 仅可写目标 Station 的 `master` 看板（对外 MCP `board_write` 不设 `owner` / `session_id` 参数） |
| **成员子 Agent (`front="member"`)** | — | 仅装配成员工具的 `Pi` 宿主可见 4 个内部成员工具：`board_read`、`board_write`、`cue`、`abort`（`§5.3`）；`Claude Code` 与 `Antigravity` 不装配 | 仅可写**当前调用会话自身**的独立会话看板（禁止写他人或 `"master"`） |
| **内置管家 `JaXon` (`front="jaxon"`)** | 无全局策略写入口；内部调用受「调用方权限 ∩ `JaXon` 权限」约束，严禁加入任何 Station | `agent_*`、`station_*`、`connection_list`（运行时按单目标作用域代持校验凭证；明文凭据绝不进入 `JaXon` 上下文） | 无 Station 看板读写与清空权限（无 `board_*` 工具入口；运行时代持凭据不增加看板或成员会话管理权限；仅可在允许范围内写 Station 配置与提示，写入 `STATION.md` / `local_prompts` 时仍经 `prompt_review`） |
| **轻量内务角色 `JaXon's clerk` (`clerk`)** | — | 零工具、无持久化会话（单次无会话、最低思考预算；60 s 固定预算） | 严格只读（`activity-topic`、`dispatch_check`、`prompt_review`；运行故障一律降级或仅附非阻断 `PROCESS_NOT_COMPLETED` 警告） |
| **人类 (`front="human"`，Web Console)** | 完整权限（管理连接与凭据、调整 `config.clerk` / `continuity` / `blocked_terms` / Station `coordination` 与 `prompt_review`） | 全部公共操作与控制台管理操作；聊天框提交统一作 `steer`，页面同源直编免于 `prompt_review` | 可读写、清空未关闭看板（仍过 `blocked_terms`、长度与版本冲突门） |

**全局产品不变量（`I1–I11`，与 `PLAN.md` §1.9 一致）**：

| 编号 | 不变量定义 |
|---|---|
| **`I1` 凭据保密** | 凭据与令牌仅存于受保护存储与连接配置中；对外接口、日志、成员上下文、看板、浮窗与报错只返回引用或脱敏信息；外部 MCP 调用的 `promise_key`（及 `source_promise_key`）仅在当次 `promise` 回执中展示一次，并仅通过匹配的受管调用专用入站参数传递，不落盘、不回显、不进日志或模型历史。 |
| **`I2` 控制台边界** | Web Console 只监听回环地址；静态资源同源加载；人类与主控入口职责分离，不直接暴露认证凭据。 |
| **`I3` 看板非触发性** | 写入自身看板只落盘并递增版本，看板正文不自动解析或驱动派单、权限变更或同事协调；守护进程按各宿主通道边界（`§5.2`）向具备系统通道的业务提交或模型请求补给系统侧上下文块。 |
| **`I4` 受控会话创建** | 会话创建、分叉与显式关闭主要由主控发起；成员 `cue` 仅在 Station `cue_permission === "wake_or_create"` 且显式传入 `[NEW:<角色>]<工作目录>`、目标角色无活跃会话时经全部门禁受控创建单个新会话并记审计；守护进程仅在空闲超时时停止宿主转为可唤醒 `closed`。 |
| **`I5` 元数据隔离** | 预设的 `session_switch`（`jaxonSessionSwitch`）只由 JaXon 读写，与宿主模型请求、就绪检测及成员系统前缀无关。 |
| **`I6` 前缀稳定** | 在具备可信系统上下文通道的宿主上，成员系统前缀在创建时绑定固定；五类动态块变更按宿主通道边界通过系统侧上下文供给，不改写运行中会话的固定前缀或既有磁盘历史，日常重供不递增 `context_generation`。 |
| **`I7` 源对象守恒** | 只读视图（列表、读取、活动图）与复制操作不修改源对象字节。 |
| **`I8` 会话平等与看板独立** | 同角色所有会话地位平等，各自持有独立生命周期与独立会话看板（`closed` 自动隐藏）；不存在主次席位、接任或自动提升。 |
| **`I9` 来源守恒** | 切换模型或连接（`§3.4`）保留全部历史（只追加）与排队轮次顺序内容；每轮运行在有效连接上。 |
| **`I10` 门禁与策略分权** | 参数约束、Promise 凭证、全局/Station 屏蔽词、派单形式门、提示粗审、附件授权、容量与来源能力各自独立裁决；人类专属策略仅由人类经控制台或本机配置修改，主控、`JaXon` 与成员均无全局策略写入口或绕过参数。 |
| **`I11` 界面约定** | 控制台与 CLI 固化界面文案使用英文固定文本，无多语言切换；主题与降级文本按系统区域设置自动检测语言，看板正文保留原始 Markdown；所有列表分页。 |

---

## 2. MCP 工具完整契约（30 个对外工具）、`promise` 授权与控制台资源

> **工具总数唯一权威声明**：对外 MCP 工具集（`tools/list`，契约以定稿 `PLAN.md` 第 4.1 节为准；仓库对应定义位于 `src/ops/catalog.ts` 的 `operationDefs` 与 `src/api/mcp-discovery.ts` 的 `promise`）共 **30 个工具**，其中 **18 个受管变更工具**（`promise_requirement: "required"`，schema 必填 `promise_key`，`station_duplicate` 另必填 `source_promise_key`）与 **12 个豁免工具**（`promise_requirement: "exempt"`，禁止传 `promise_key`）。成员侧 4 个内部工具（`board_read / board_write / cue / abort`）仅向 `Pi` 成员会话内部注册，不计入这 30 个对外工具（`§5.3`）。
> - `SERVER_INSTRUCTIONS` 总长严格 `<= 4096` UTF-8 字节；客户端通过 `tools/list` 的 `promise_requirement` 识别工具分类。
> - **三个 `*_duplicate` 的共同规则**：仅在主控侧 MCP 与控制台提供（`agent_duplicate`、`station_duplicate` 亦对 `JaXon` 开放）；以 `*source` 指定源，结果记录 `duplicated_from`，副本与源独立演进；复制的是配置或已定稿历史上下文（`station_duplicate` 仅当 `include_boards` 为 `"master"` 或 `"all"` 时复制 `master` 看板，**绝不虚构或复制成员会话看板**），源对象字节与运行态不变（`I7`）。
> - 所有 `write: true` 工具支持可选幂等键 `client_request_id?: string`（`promise_key` 与 `source_promise_key` 不计入幂等载荷指纹）；参数带 `*` 表示必填。

### 2.0 `promise` 授权工具契约（1 个豁免工具）

| 工具名 | `promise_requirement` | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `promise` | `exempt` | `station?: string`（可选 Station ID 或名称；省略签发全局 Promise；传入空串或不存在报 `INVALID_ARGUMENT` / `STATION_NOT_FOUND`） | `{ scope: "global" \| string, prompt: string, promise_block: string, issued_at: string, expires_at: string, prompt_revision: string \| Record<string, string> }` |

- **返回内容与读取要求**：
  - `scope === "global"`：`prompt` 为全局主控提示；
  - `scope === "<station_id>"`：`prompt` 依次包含全局主控提示、Station 产品提示、该站 `STATION.md` 快照及该站当前成员适用 `local_prompts` 全文与修订号。
  - `promise_block` 仅在当次 `promise` 回执中展示一次 `promise_key`；调用方必须先阅读并遵循 `prompt`，仅在匹配的受管工具调用的 `promise_key`（以及 `station_duplicate` 的 `source_promise_key`）参数中传入该 key，**严禁复制到消息、看板、文件、日志、示例或其他会话；上下文发生压缩后立即丢弃旧 key 并重新调用 `promise`**。
- **作用域划分与多站拆分**：
  - **全局 Promise（省略 `station`）**：适用于 `agent_create`（**禁止指定任何 Station 字段**）、`agent_duplicate`、`agent_delete`、`agent_test`、`station_create`、`station_duplicate` 新建站目标（仍须另传源站 `source_promise_key`）、站外独立会话操作（`session_*`），以及 `agent_update` 的预设修订发布与站外会话推送（`apply_to_sessions: "all"` 仅作用于站外会话）。
  - **Station Promise（传入 `station`）**：适用于单一 Station 的 `station_update`、`station_delete`、`board_write`、`board_clear`、该站内会话操作（`session_*`）、`station_duplicate` 的源站读取凭证（`source_promise_key`），以及 `agent_update` 仅向该站内显式指定 `session_id[]`（或 `"none"` / `[]`）推送已有修订来源（禁止传预设修改字段、`apply_to_sessions: "all"` 或省略 `apply_to_sessions`）。
  - **严格单站边界**：一把 key 严禁跨多个 Station 或混合站内与站外目标（违者原子返回 `PROMISE_SCOPE_MISMATCH`）。跨站调用（如多站 `session_abort_resolve`）必须按所属 Station 拆分为逐站调用并分别传入对应 Station 的 `promise_key`。
- **生命周期与双重核验**：
  - `expires_at = issued_at + 30 分钟`（`PROMISE_EXPIRED`）；在 30 分钟有效期内（`now < expires_at`）且未失效前，同一有效 `promise_key`（及 `source_promise_key`）可在绑定主体与匹配作用域内用于多次独立受管调用及幂等重放，使用不消耗也不续期。
  - 一旦目标站规（`STATION.md`）或 `local_prompts` 提交、相关全局/Station 提示或成员名单变更、调用主体权限变化或守护进程重启，既有 key 立即失效（`PROMISE_STALE`）。
  - 初检（读取/幂等查重前）与不可撤回持久提交点前均重验全部条件；失败零副作用且不消耗幂等或配额；**放行提交之后不因后续过期或改规倒追撤销**。幂等重放仍须携带当前有效的匹配作用域 key（`station_duplicate` 须同时有效）。
  - `ask_jaxon` 免传 `promise_key`，其内部受管工具调用由 `JaXon` 运行时在内存按当次调用方权限与单目标作用域代持校验凭证（不进入 `JaXon` 上下文或历史）。

### 2.1 会话生命周期工具（9 个：7 受管 + 2 豁免）

| 工具名 | 读写 / Promise | 参数签名 | 返回结构 (`structuredContent`) 与核心语义 |
|---|---|---|---|
| `session_start` | 写 / `required` | `*agent: string`（已就绪预设，非 `"JaXon"`）<br>`*workspace: string`（绝对路径）<br>`*prompt: string`（或别名 `text`，Goal 目标文本；Station 内受 `§10` 派单形式门与屏蔽词约束，站外仅受屏蔽词与独立硬门约束）<br>`user_mandates?: UserMandateItem[]`（1–6 项联合体，无字数上限，见 `§10.1`）<br>`refs?: DispatchRef[]`（`<= 12` 项）<br>`limits?: { time_ms?, budget?, size?: { value, unit, source?: DispatchRef } }`（`size` 在 Station 内须配独立 `source`：目标 Git 仓库已追踪非数据区 `{ file }` 或非 `master` 活跃成员 `{ board }`）<br>`attachments?: AttachmentInput[]`（`<= 16` 项，见下文格式）<br>`task_id?: string`<br>`station?: string`（省略则创建站外独立会话）<br>`client_request_id?: string`<br>`*promise_key: string` | `{ session_id, turn_id, task_id, workspace, preset_revision, status: "running" \| "idle" \| "closed", waiting_input?, leaf_id, station?, same_role_sessions?, reuse_candidates?, station_hint?, station_events?, station_context?, station_pending? }`<br>• 只负责新建平等独立会话（可多开并行，受 `MAX_SESSIONS_PER_ROLE` 默认 5 约束，仅统计 `running / idle` 会话；超限报 `STATION_SESSION_LIMIT`）。工作集有交集时附最多 3 项 `reuse_candidates`。<br>• 严禁为 `"JaXon"` 传 `station`（报 `INVALID_ARGUMENT / jaxon_station_membership_forbidden`）；严禁传未定义字段。 |
| `session_duplicate` | 写 / `required` | `*source: string`（源 `session_id`，`running / idle / closed` 只要历史完整可读均可）<br>`at_leaf?: string`（缺省取源最近已定稿叶子）<br>`prompt?: string`（或 `text`；省略则保持 `idle` 零轮次零费用，即使带附件也不起轮）<br>`user_mandates?: UserMandateItem[]`<br>`refs?: DispatchRef[]`<br>`limits?: DispatchLimits`<br>`attachments?: AttachmentInput[]`<br>`workspace?: string`<br>`task_id?: string`<br>`preset_revision?: "same" \| "latest"`（默认 `"same"`）<br>`client_request_id?: string`<br>`*promise_key: string` | `{ session_id, duplicated_from: { session_id, leaf }, state, preset_revision, task_id, workspace, station?, history: { entries, tokens_est? }, turn_id?, advice?, station_events?, station_context?, station_pending? }`<br>• 逐字节复制截至 `at_leaf` 的 `session.jsonl`（含思考与签名），提交副本首个 `context_baseline_reset` 世代边界与独立会话看板（不继承源队列、账本、等待交互或源区块确认）；分叉点已触发 `exhausted` 则拒叉。 |
| `session_read` | 读 / `exempt` | `*session_id: string`<br>`after?: string`（增量基线游标；与 `before` 互斥）<br>`before?: string`（向前翻页游标，绑定 `(session_id, at_leaf)`；传入时立即返回严格早于该游标的一页历史且不等待）<br>`limit?: number`（正整数；传 `before` 且省略 `limit` 默认 `30`，上限 `200` 超限截断）<br>`wait_ms?: number`（`>= 0`，上限 `240000` ms，超限截断并返回 `effective_wait_ms: 240000, wait_clamped: true`）<br>`wait_until?: "checkpoint" \| "change" \| "turn_end"`（默认 `"checkpoint"`）<br>`watch_station?: boolean`（Station 会话默认 `true`，站外恒 `false`）<br>`at_leaf?: string`<br>`include_inline_images?: boolean`（默认 `false`）<br>`include_thinking?: boolean`（默认 `false`） | `{ status: "running" \| "idle" \| "closed", waiting_input?, closed_at?, turn_id, turn_delivery, source?, last_turn_outcome, abort_reason, aborts, last_error, error_code, turn_failure?, stop_reason?, turn_events, queue, queued_turns, turn_outcomes, unknown_turn, leaf_id, view_leaf_id, pending_request, duplicated_from?, preset_revision, history, history_reset, has_more_earlier, earliest_cursor?, return_reason, waited_ms, effective_wait_ms, wait_clamped, wake_detail?, station_digest?, activity_summary, load?, advice?, signals?, turn_progress, last_activity_at, usage, screen?, cursor, blocked_term_warnings?, station_events?, station_context?, station_pending? }`<br>• `aborts` 恒显式输出（无项为 `[]`）。<br>• `has_more_earlier` 与 `earliest_cursor` 支持按 `(session_id, at_leaf)` 无跳条、无重叠向前翻读完整历史（含归档会话）。<br>• `return_reason`: `"idle" \| "failed" \| "closed" \| "not_busy" \| "waiting_input" \| "turn_end" \| "checkpoint" \| "drift_signal" \| "external_intervention" \| "station_event" \| "change" \| "timeout"`。<br>• `include_thinking` 默认 `false`（计数于 `thinking_omitted`）；`station_events` 在主控五入口读即消费。 |
| `session_send` | 写 / `required` | `*session_id: string`（非 `JaXon` 会话）<br>`prompt?: string`（或 `text`；除传入 `promote_turn_id / promote` 外必填）<br>`user_mandates?: UserMandateItem[]`<br>`refs?: DispatchRef[]`<br>`limits?: DispatchLimits`<br>`attachments?: AttachmentInput[]`<br>`delivery?: "queued" \| "steer"`（普通发送默认 `"queued"`；传 `promote_turn_id` 时默认 `"steer"`）<br>`promote_turn_id?: string`（或 `promote`；禁止与正文/`refs`/`limits`/`user_mandates`/`delivery: "queued"` 并用）<br>`follows?: string` / `proceed?: string[]` / `context_confirmed?: boolean` / `on_replace?: "start_new" \| "start_new_keep_old"`（`on_replace` 与前三者互斥，见 `§7`）<br>`retry?: { turn_id: string, mode: "retry_original" \| "send_new" }`（终局显式重投，见 `§3.1`）<br>`resolve_unknown_turn?: { turn_id: string, action: "retry" \| "abandon" }`<br>`client_request_id?: string`<br>`*promise_key: string` | • `idle` 或正常 `closed` 立即拉起开轮（`delivery: "started"`）；故障 `closed` 先恢复再开轮（`recovered: true`）。<br>• 忙碌时 `"queued"` 入 `inbox/` 队列（容量上限 `MAX_QUEUED_TURNS = 8`，超限报 `SESSION_BUSY`），返回 `{ delivery: "queued", queued: true, queue_position, queue_notice, ... }`。<br>• `"steer"` 或 `promote_turn_id` 触发**全队列引导合并**，落盘即清空既定队列并返回 `{ delivery: "steered", active_turn_id, steer_event_id, absorbed_turn_ids, promoted?, steer_forced?, ... }`（绝不返回 `steered_turn_outcome`）。若目标 `turn_id` 已成当前轮，幂等返回 `delivery: "started", promoted: false`。<br>• 不可再投递的 `closed` 错误场景返回 `delivery: "not_delivered", recovered: false, error_code`。 |
| `session_reply` | 写 / `required` | `*session_id: string`, `*request_id: string`, `*answer: { confirm?: boolean, select_index?: number, text?: string }`, `client_request_id?: string`, `*promise_key: string` | `{ accepted: boolean, status, waiting_input? }`（`answer.text` 受屏蔽词检查，不受派单形式门约束）。 |
| `session_interrupt` | 写 / `required` | `*session_id: string`, `turn_ids?: string[]`（1–8 项排队 `turn_id`；空数组报 `INVALID_ARGUMENT`；无单数 `turn_id`）, `client_request_id?: string`, `*promise_key: string` | 缺省 `turn_ids` 结束当前现场轮并取消全部排队项（`idle / closed` 返回 `{ interrupted: false, status }`）；传入 `turn_ids` 仅定向撤销指定排队项，不影响当前运行轮与其余队列顺序，逐项返回 `cancelled \| running \| finished \| not_found`。 |
| `session_close` | 写 / `required` | `*session_id: string`, `client_request_id?: string`, `*promise_key: string` | `{ closed?: true, status: "closed", leaf_id, total_usage, handoff?, station_events?, station_context?, station_pending? }`（对已 `closed` 会话幂等返回并取消未开始队列；未写自身看板且 `dispatches >= 1` 时 `handoff.warning = "no_board_write_by_session"`）。 |
| `session_list` | 读 / `exempt` | `agent?: string`, `status?: "running" \| "idle" \| "closed" \| "waiting_input" \| "failed"`, `task_id?: string`, `station?: string` | `{ sessions: [...], snapshot_at, blocked_term_warnings?, station_events?, station_context?, station_pending? }`（`aborts` 恒显式返回，无项为 `[]`；不接受 `wait_ms` 等任何等待参数，传入即报 `INVALID_ARGUMENT`；无参调用刷新 `§6` 全量巡检守卫）。 |
| `session_abort_resolve` | 写 / `required` | `*abort_ids: string[]`（非空数组，自动去重）, `*promise_key: string` | `{ results: [{ abort_id, status: "resolved" \| "already_resolved" \| "not_found" }] }`（跨站须按 Station 拆分逐站传入对应 Station `promise_key`；无权或不存在均返 `not_found`；最后一项解除且满足续跑条件时按原 FIFO 与原 `turn_id` 续跑原队列）。 |

**多模态附件（`AttachmentInput`）格式**（用于 `session_start`、`session_send`、`session_duplicate`，最多 `16` 项，单媒体 `<= 20 MiB`、单消息总媒体 `<= 64 MiB`）：
- `{"type": "text_file", "path": "./rel/or/abs.txt"}`（相对 `workspace` 解析，不得逃逸工作区）
- `{"type": "media_file", "media_type": "image/png" | "audio/...", "path": "./rel/or/abs.png", "display_name"?: "..."}`（`media_type` 须匹配 `^(image|audio)/[a-z0-9][a-z0-9.+-]*$`）
- `{"type": "media", "media_type": "image/png" | "audio/...", "data_base64": "<base64>", "display_name"?: "..."}`
- `{"type": "attachment_ref", "attachment_id": "att_..."}`（受 `(调用主体, 目标会话, 目标工作区)` 授权账本约束；跨主体或跨工作区报 `ATTACHMENT_NOT_AVAILABLE`）
- （`ask_jaxon` 使用传统附件格式：`image_file` / `image_base64` / `text_file`，绝对路径。）

### 2.2 内置预设管家工具（2 个，均为 `exempt`）

| 工具名 | 读写 / Promise | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `init_jaxon` | 写 / `exempt` | `connection?: string`（或 `connection_id`；不可与 `base_url` 并用）<br>`*model: string`（或 `model_id`；必填非空，优先级最高）<br>`thinking?: "off" \| "minimal" \| "low" \| "medium" \| "high" \| "xhigh"`<br>`base_url?: string`（仅限回环 `127.0.0.1 / localhost / ::1 / [::1]` 的 `http:`/`https:` URL）<br>`protocol?: "openai-completions" \| "openai-responses" \| "anthropic-messages"`（仅配 `base_url` 时有效，默认 `"openai-completions"`）<br>`provider?: string`（仅配 `base_url` 时有效，默认 `"local"`）<br>`client_request_id?: string` | `{ initialized: true, agent: "JaXon", revision, connection, provider, model, thinking, readiness: { state: "ready", tested_at }, clerk: { same_as_jaxon, connection, model } }`<br>• 单次冷启动初始化，严禁传任何凭据字段（`api_key / token / secret / password / auth / credentials` 报 `INVALID_ARGUMENT`）；同步探测通过后原子提交 `CURRENT`，此后永久关闭（再调报 `JAXON_ALREADY_INITIALIZED`；同 `client_request_id` 同参优先幂等重放）。 |
| `ask_jaxon` | 写 / `exempt` | `*text: string`<br>`attachments?: LegacyAttachment[]`（绝对路径）<br>`session_id?: string`<br>`delivery?: "queued" \| "steer"`<br>`resolve_unknown_turn?: { turn_id: string, action: "retry" \| "abandon" }`<br>`client_request_id?: string` | `{ session_id, turn_id, status, leaf_id, ... }`<br>• 免 `promise_key`、免派单形式门与屏蔽词；内部受管工具调用由运行时在当次调用方权限与 `JaXon` 权限交集内按单目标作用域代持凭证；`JaXon` 未初始化时固定返回 `AGENT_NOT_READY (hint: "init_jaxon")`。 |

#### 2.2.1 冷启动单次初始化 `JaXon` 流程（`init_jaxon` → `ask_jaxon`）

1. **检查连接（`connection_list`）**：
   - **通路 A（已注册连接）**：`total === 0` 报 `CONNECTION_NOT_FOUND`、`usable === 0` 报 `NEEDS_HUMAN_AUTH`，均引导人类至 `jaxon://console` 的 `/connections` 完成认证；`usable === 1` 可省略 `connection` 自动选中；`usable >= 2` 须显式传入 `connection_id` 或唯一 `label`。
   - **通路 B（本机回环免凭据直连）**：直接传 `base_url`（`127.0.0.1 / localhost / ::1 / [::1]`，及可选 `protocol`、`provider`）与 `model`。
2. **调用 `init_jaxon`**：传入必填 `model`（不含凭据字段）。探测失败不写正式修订也不消耗单次额度，修正后可重试；成功后 `JaXon` 置为 `ready`（`config.clerk.same_as_jaxon === true` 时同步继承给 `JaXon's clerk`）。
3. **永久封门并转入 `ask_jaxon`**：此后预设与 Station 的管理统一走 `ask_jaxon`（或受管 MCP 工具 + `promise`）。

### 2.3 Agent 预设与就绪检测工具（7 个：5 受管 + 2 豁免）

| 工具名 | 读写 / Promise | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `agent_list` | 读 / `exempt` | `{}` | `{ agents: [{ name, description, revision, connection, readiness, session_switch?, duplicated_from? }] }` |
| `agent_get` | 读 / `exempt` | `*name: string` | `{ name, description, preset_id, revision, connection, session_switch?, duplicated_from?, files, mcp_credentials_configured, revisions, readiness, sessions: { total, by_source_revision, source_differs, switch_pending } }`（`files` 中敏感字段脱敏为 `"***"`） |
| `agent_create` | 写 / `required` | `*name: string`（`^[A-Za-z0-9_-]+$`，非 `JaXon` / `master`）、`*description: string`（单行非空）、`provider?`、`model?`、`connection?: string \| null`、`thinking?`（默认 `"medium"`）、`tools?`、`instructions?`（写入全局 `APPEND_SYSTEM.md`）、`files?`、`session_switch?`（默认 `"balanced"`）、`client_request_id?: string`、`*promise_key: string`（全局） | `{ name, preset_id, revision: "rev_0001", readiness, session_switch }`（严格拒绝任何 Station 相关字段） |
| `agent_duplicate` | 写 / `required` | `*source: string`、`*name: string`、`description?`、`from_revision?`、`instructions?`（源为 `JaXon` 时必填）、`tools?`、`thinking?`、`model?`、`connection?`、`patch?`、`session_switch?`、`client_request_id?: string`、`*promise_key: string`（全局） | `{ name, preset_id, revision: "rev_0001", readiness, session_switch?, duplicated_from: { name, revision }, not_copied: { mcp_auth } }`（共享连接不复制 MCP 凭据，不在任何 Station 名单内） |
| `agent_update` | 写 / `required` | `*name: string`、`patch?`、`description?`、`connection?`、`session_switch?`、`from_revision?`、`expected_rev?`（始终比对当前 `CURRENT`）、`apply_to_sessions?: "all" \| "none" \| string[]`、`source_revision?: string`、`client_request_id?: string`、`*promise_key: string` | `{ name, preset_id, revision, description, connection?, readiness, session_switch?, switch? }`（`global` vs `Station` 作用域与默认解析见 `§3.4`） |
| `agent_delete` | 写 / `required` | `*name: string`（非 `"JaXon"`）、`expected_rev?`、`client_request_id?: string`、`*promise_key: string`（全局） | `{ deleted: string, preset_id }`（既有会话快照继续工作） |
| `agent_test` | 读 / `required` | `*name: string`、`wait_ms?: number`（`>= 0`）、`*promise_key: string`（全局） | `{ readiness, last_test?, retry? }`（触发或等待真实一次性 `Pi` 就绪探针） |

### 2.4 连接、服务状态工具（2 个，均为 `exempt`）与控制台 MCP 资源

| 工具 / 资源 | 类型 / Promise | 参数 / URI | 返回结构与核心语义 |
|---|---|---|---|
| `connection_list` | 读 / `exempt` | `{}` | 返回两类脱敏条目：① API / OAuth / Custom 连接（含 `connection_id, label, provider, method, protocol?, base_url?, model_id?, model_candidates?, status, generation, last_check?, used_by`）；② 原生连接（`kind: "claude_code" \| "antigravity", enabled, harness, model_id, executable_path, terms_revision, terms_confirmed, used_by, native_cli`）。内置消费方显示固定标签 **`[SYS]JaXon`** 与 **`[SYS]Clerk`**。 |
| `service_status` | 读 / `exempt` | `{}` | • **源码态（`mode: "source"`）**：返回 `{ mode: "source", version, fingerprint, port, bind, daemon_instance, console_url, sessions, dispatch_gate_clerk: "ready" \| "degraded", continuity_gate: "on" \| "off", blocked_terms, native_model_catalog }`，**不含 `runtime / update / outdated / update_notice` 等打包版字段**。<br>• **打包安装版（`mode: "npm"`）**：额外含 `outdated`、`runtime`（含 `data_root / release / version / node / runtime / previous / update`）、`update?`；仅当存在严格高于当前版本的候选时返回纯结构化 `update_notice: { current, latest, state, tier, blocked_reason }`（无自然语言 `message`；其余主控 MCP 工具按 `(caller_id, latest)` 每个连接首次成功附带一次）。 |
| `jaxon://console` | MCP Resource | `jaxon://console`<br>`jaxon://console/stations/{station}` | 返回 JSON（含 `console_url` 与 `station_url`），支持 `resources/subscribe` 订阅端口更新；人类亦可执行 `jaxon-agents console`。 |

### 2.5 Station 协作站与看板工具（9 个：6 受管 + 3 豁免）

| 工具名 | 读写 / Promise | 参数签名 | 返回结构与核心语义 |
|---|---|---|---|
| `station_search` | 读 / `exempt` | `query?: string`（受全局 `blocked_terms` 检查；省略列全部） | `{ stations: [{ station_id, name, description, agents, blocked_terms, revision, duplicated_from?, active, active_revision?, state, delivery_state, active_members, has_pending }], station_events? }`（仅消费本次命中站的 `station_events`） |
| `station_get` | 读 / `exempt` | `*station: string`、`revision?: string` | `{ station_id, name, description, creation_mode, coordination, coordination_version, coordination_source, prompt_review, blocked_terms, duplicated_from?, active, active_revision?, revisions, agents: [{ name, readiness, session_switch }], members: [{ session_id, agent, status, in_roster }], station_md, local_prompts, station_events?, station_context, station_pending?, lint }` |
| `station_create` | 写 / `required` | `*name: string`、`*description: string`、`*station_md: string`（`<= 16 KiB`）、`*agents: string[]`（非空唯一，严禁 `JaXon` / `master`）、`local_prompts?: Record<string, string>`、`blocked_terms?: string[]`（`<= 200` 条）、`mode?: "command" \| "supervision" \| "advice"`（默认 `"supervision"`）、`coordination?: Partial<Coordination>`、`client_request_id?: string`、`*promise_key: string`（全局） | `{ station_id, name, revision: "rev_0001", creation_mode, coordination, coordination_version, coordination_source, prompt_review, blocked_terms, lint, warning?, warnings?, station_events?, station_context?, station_pending? }`（`mode: "command"` 创建锁定 `cue_permission = "active_only"`，同次传 `wake_existing / wake_or_create` 原子报 `INVALID_ARGUMENT / command_create_cue_permission_locked`） |
| `station_duplicate` | 写 / `required` | `*source: string`、`*name: string`、`description?`、`from_revision?`、`station_md?`、`agent_map?: Record<string, string>`、`include_boards?: "none" \| "master" \| "all"`（默认 `"none"`）、`blocked_terms?: string[]`、`mode?`、`coordination?`、`client_request_id?: string`、`*promise_key: string`（全局）、`*source_promise_key: string`（源 Station） | `{ station_id, name, revision: "rev_0001", creation_mode, coordination, coordination_version, coordination_source, prompt_review, blocked_terms, lint, agents, copied_boards, left_in_source: ["sessions", "session_boards", "cues", "activity", "topics", "active_state", "revision_history"], duplicated_from, ... }`（`"master"` 或 `"all"` 时在新站均**仅复制 `master` 看板当前文本** `copied_boards: ["master"]`，不复制或虚构成员会话看板） |
| `station_update` | 写 / `required` | `*station: string`、`description?`、`station_md?`、`agents?`、`local_prompts?: Record<string, string \| null>`、`blocked_terms?: string[]`（即时生效不排队）、`coordination?: Partial<Coordination>`（不接受 `mode`；即时生效不排队）、`from_revision?`、`expected_rev?`、`client_request_id?: string`、`*promise_key: string`（该 Station） | `{ station_id, revision, creation_mode, coordination, coordination_version, coordination_source, prompt_review, blocked_terms, takes_effect: "now" \| "switched" \| "queued" \| "no_change", lint, warning?, warnings?, station_events?, station_context?, station_pending? }`（`local_prompts` 或 `station_md` 提交后使该站 Promise 立即失效） |
| `station_delete` | 写 / `required` | `*station: string`、`expected_rev?`、`client_request_id?: string`、`*promise_key: string`（该 Station） | `{ deleted: true, station_id }`（存在未关闭会话报 `STATION_IN_USE`） |
| `board_read` | 读 / `exempt` | `*station: string`、`owner?: string`、`session_id?: string` | • 省略 `owner` 与 `session_id`：`{ boards: [{ owner, version, updated_at, updated_by, bytes, owner_active, owner_session_id?, active_sessions, in_roster }], blocked_term_warnings?, ... }`；<br>• `owner="master"`：返回 `master` 看板；<br>• 仅 `owner=<角色>`：返回该角色全部 `running / idle` 会话按时间拼接的只读聚合看板（无活跃会话时 `sessions: []`, `content: ""`, `is_empty: true`）；<br>• 传 `session_id`：返回指定活跃会话看板（`closed` 或不存在报 `BOARD_NOT_FOUND`）。 |
| `board_write` | 写 / `required` | `*station: string`、`*content: string`（`<= 16 KiB`，软上限 `4 KiB`）、`expected_version?: number`、`client_request_id?: string`、`*promise_key: string`（该 Station） | `{ owner: "master", version, warning?, warnings?, station_events?, station_context?, station_pending? }`（仅写目标 Station 的 `master` 看板，无 `owner` / `session_id` 入参；提交前经 `blocked_terms` 与 `prompt_review` 检查） |
| `board_clear` | 写 / `required` | `*station: string`、`owners?: string[]`、`client_request_id?: string`、`*promise_key: string`（该 Station） | `{ cleared: string[], skipped: [{ owner, reason: "owner_active" }], ... }`（角色有任何 `running / idle` 会话则列入 `skipped`；仅剩 `closed` 会话时清零残余已关闭看板并同步处理归档） |

---

## 3. 核心状态机、连接目录、执行预算与来源切换

### 3.1 会话三态生命周期、`aborts` 暂停门与固定执行预算

- **严格三态枚举**：`session.status` 严格只取 `"running" | "idle" | "closed"` 三态，无第四态枚举。交互等待与未恢复失败由正交字段 `waiting_input`、`last_turn_outcome`（`completed | stopped | failed | not_delivered | cancelled`）、`error_code`、`last_error` 与 `turn_failure` 表达（`session_list` 查询过滤别名 `"waiting_input"` / `"failed"` 分别折算为对应三态与正交字段）。
- **空闲自动关闭（`IDLE_TO_CLOSED_MS = 600000` ms / 10 分钟）**：`status === "idle"`、`queued_turns === 0`、`waiting_input === false` 且无阻塞前台租约达阈值后优雅停宿主转为 `closed`（异步压缩归档为 `<session_id>.zst`，释放 `MAX_SESSIONS_PER_ROLE` 名额）。
- **`closed` 唤醒**：正常 `closed` 可由 `session_send` 或许可的 `cue` 按原 `session_id` 恢复（不设近期活跃窗限制）；带未恢复失败结局（`last_turn_outcome: "failed" | "not_delivered"`）的 `closed` 仅可由主控 `session_send`（或 `session_abort_resolve` 自动续跑）原 ID 恢复（成员 `cue` 一律判 `not_runnable`）。
- **报错中止项（`aborts`）与暂停门**：
  - 成员 `abort(reason)` 为正常停等（`stopped / member_abort`），**不创建 `abort_id`**、不阻塞既有队列。
  - 仅真实且不可自动恢复的失败创建持久中止项 `{ abort_id, session_id, turn_id?, reason, source: "failure", created_at }`。未解除 `aborts` 是最高优先暂停门：新 `queued` 派单仍可入队但不得开轮，`steer / promote / cue` 不得绕过（`cue` 记 `blocked`），`session_interrupt` 与 `session_close` 照常可用。主控按 Station 拆分调用 `session_abort_resolve(abort_ids)` 解除全部中止项后，满足条件的原队列按原 FIFO 与原 `turn_id` 自动续跑。
- **固定执行预算与合并批次重入**：
  - 普通 Agent 与 `JaXon` 每轮固定 `86400000 ms`（24 h）；`clerk` 每次辅助调用固定 `60000 ms`（60 s），截止即止；轮次一旦定稿或会话已关闭，迟到超时不得写入。
  - 传输瞬态重试由经隔离两阶段核实的承载宿主自身处理（未核实态 `pending_human` 拒绝未建轮业务请求为 `BACKEND_UNAVAILABLE (harness_retry_capability)`）。仅对 `6.4` 已持久提交的合并批次（自然轮末与运行中 `steer / cue / promote`）保留一次原子重入权（`eligible -> running/not_sent -> sent_or_unknown -> consumed`）。
  - **终局显式重投（`session_send.retry`）**：仅对普通对话已定稿的 `network`、可确认上游请求超时或 `deadline_exceeded` 开放（`retry: { turn_id, mode: "retry_original" | "send_new" }`，须同载荷与新 `client_request_id`，不可与 `steer / promote / on_replace` 合用；其他情况报 `TURN_RESUBMIT_UNAVAILABLE`）。

### 3.2 连接目录（`Native/Harness`、`aliyunbailian`、OAuth 独占）与就绪状态机

- **`Native` / `Harness` 原生入口**：Connections 页提供顶级 `Native` 类型，下设 `Harness` 下拉选择受支持原生宿主（`claude_code`、`antigravity` 等）。随包携带 `bundled_models`，官方远端目录位于 `/.well-known/jaxon/native-models-v1.json`，经本地适配器能力复验后区分 `executable` 与 `catalog_only`（未通过复验的降为 `catalog_only`，不可手填绕过；无 `executable` 项时可留空由宿主默认）。
- **`aliyunbailian` Provider**：支持 `api_key`、可选 `base_url`（默认 `https://dashscope.aliyuncs.com/compatible-mode/v1` OpenAI-compatible）与可选默认聊天模型；readiness 使用 `max_tokens = 1` 最小无流式请求验证。
- **OpenAI 浏览器 OAuth 回调端口独占**：闲置不监听；多实例并发登录时由实际端口绑定裁决唯一监听者，冲突立即报错不影响实例整体可用性；登录结束后释放端口。
- **用途标签**：`/connections` 中 `JaXon` 与 `Clerk` 固定显示 **`[SYS]JaXon`** 与 **`[SYS]Clerk`**。
- **预设就绪状态机（`Agent Readiness`）**：实时推导 `draft | degraded | testing | ready | test_failed`。网络失败在 60 秒窗口内 `<= 10` 次按指数退避（`min(60000, 1000 * 2^(n-1))` ms），超过 `10` 次转小时级（`+ 3600000` ms）独立持续重试；非网络故障定稿 `test_failed`。

### 3.3 来源能力准入（`harness_retry_capability`）

按 `harness × provider × transport × 配置指纹` 粒度经隔离两阶段核实（连接建立阶段瞬态失败恢复 + 收到实际模型流数据事件后的短暂传输中断恢复）才标为 `verified`；缺测、失败或配置变化回到 `pending_human`（`BLOCKED_HARNESS_RETRY_CAPABILITY`）。人类可在控制台对同路径同指纹做显式风险授权（带 `network_recovery_unverified: true` 运行），或保留阻塞直至复验通过。

### 3.4 会话的模型与连接来源切换（`agent_update`）

1. **快照分层**：**来源层**（`provider / model / thinking / connection / models.json / auth.json` 等，元数据 `source` 为唯一权威，可在轮次边界切换）vs **指令层**（系统提示、工具、扩展，创建时快照，换新版需新开或 `session_duplicate(preset_revision="latest")`）。每轮前及重启后 `source` 与 `ctx.model` 对账（`source_reconciled`）。
2. **Promise 作用域分工与参数默认值**：
   - **全局 Promise（可发布新修订 & 推站外会话）**：传入预设修改字段（`patch / description / connection / session_switch / from_revision`，不可与 `source_revision` 并用）即发布新 `CURRENT`——来源字段改变时 `apply_to_sessions` 缺省 `"all"`，未变时缺省 `"none"`；不传修改字段而传 `source_revision` 时 `apply_to_sessions` 缺省 `"all"`；仅传有效 `apply_to_sessions`（非仅 `name`/`expected_rev`）按当前 `CURRENT` 推送。全局下 `"all"` 仅作用于该预设**站外独立会话**，传 `session_id[]` 若含站内会话原子报 `PROMISE_SCOPE_MISMATCH`。`expected_rev` 始终比对当前 `CURRENT`。
   - **Station Promise（禁止修改预设，仅推送已有修订到本站会话）**：禁止传预设修改字段（否则报 `PROMISE_SCOPE_MISMATCH`）；`source_revision` 缺省取 `CURRENT`；`apply_to_sessions` **必须显式传入仅属该预设与该单一 Station 的 `session_id[]`**（或 `"none"` / `[]` 空操作），省略、传 `"all"` 或混入站外/他站 ID 一律原子报 `PROMISE_SCOPE_MISMATCH`。
3. **按状态执行**：
   - `idle`（同 `provider` 与 `connection`）→ `state: "switched", path: "in_place"`（就地 `setModel / setThinkingLevel`）；
   - `idle`（`connection` 或 `provider` 变化）→ `state: "switched", path: "relaunch"`（优雅停宿主 → 原子替换来源层 → 同 `session.jsonl` 重起并首轮前对账）；
   - `running`（含 `waiting_input`）→ `state: "pending", reason: "busy"`，轮次定稿后、取队首前切换；
   - `closed` → `state: "recorded", path: "recorded"`（`confirmed: false`；归档态通过私有暂存修改后原子重新封存），下次唤醒首轮投递前对账确认。

---

## 4. 结构化错误码与确定性恢复动作

| 错误码 (`error.code`) | 触发条件与含义 | 主控恢复动作 |
|---|---|---|
| `PROMISE_REQUIRED` / `PROMISE_INVALID` / `PROMISE_EXPIRED` / `PROMISE_STALE` / `PROMISE_SCOPE_MISMATCH` | 受管调用缺 key、格式/签名无效、满 30 分钟过期、规则/提示/名单/权限/代次变更失效、或跨站/越权作用域不匹配（`station_duplicate` 亦检查 `source_promise_key`） | 重新调用对应作用域的 `promise(station?)` 获取最新快照与 key（系统绝不回显 key）；跨站操作按 Station 拆分；上下文压缩后丢弃旧 key 重取。 |
| `DISPATCH_PRESCRIPTIVE` | Station 内派单命中形式门 `S1–S4` 或 `D1–D4`（`findings / allowed / fix`） | 仅在目标说明期望结果与理由，将人类用户亲口指令原样放入 `user_mandates`，文件/看板放 `refs`，独立出处篇幅放 `limits.size`；或由人类在控制台直接 `steer`。 |
| `BLOCKED_TERM_REJECTED` | 主控自然语言输入（`user_mandates` 之外）命中全局或该 Station 的 `blocked_terms` | 去除或改写命中词后重试（或请人类在控制台 `/settings` 或 `/stations/:station` 调整屏蔽词表）。 |
| `PROCESS_NOT_COMPLETED` | `dispatch_check` 或 `prompt_review` 中 `clerk` 发生运行故障 | 非阻断警告码（附 `warning: Process not completed.`），其余独立硬门通过时操作照常继续；必要时请人类检查 `Clerk` 模型连接。 |
| `BACKEND_UNAVAILABLE` / `BLOCKED_HARNESS_RETRY_CAPABILITY` / `BLOCKED_CLI_CAPABILITY` | 来源网络恢复能力未核实（`pending_human`）或原生 CLI 媒体能力阻塞 | 将 `console_url` 转告人类核实或显式风险授权，或切换已核实的连接/宿主。 |
| `MANDATE_MEDIA_NOT_DELIVERED` / `ATTACHMENT_NOT_AVAILABLE` / `ATTACHMENT_UNSUPPORTED` | 人类媒体或附件不可用、越权/跨工作区或宿主不支持 | 核对文件位于目标工作区内且调用方有权访问；分叉至新工作区须同主体重新提交目标工作区内 `media_file`。 |
| `NEEDS_HUMAN_AUTH` | 缺少有效凭据或连接已 `expired`（含 `init_jaxon` `usable === 0` 或切源凭据失效） | 将 `console_url`（`/connections`）与 `user_action` 转告人类；人类配好后以 `resume` 原参（及有效 `promise_key`）重试，切勿向人类索要密钥。 |
| `JAXON_ALREADY_INITIALIZED` / `AGENT_NOT_READY` / `CONNECTION_NOT_FOUND` | `JaXon` 重复初始化、预设未 `ready`（含冷启动缺初始化）或连接不存在 | 未初始化调一次 `init_jaxon`；已就绪改用 `ask_jaxon`；普通预设调 `agent_test` 或 `agent_update`。 |
| `SESSION_FULL_LIST_REQUIRED` | 存在近期 `session_read`（`t - R < 10` 分钟）且距基线 `L ?? S` 已满 `30` 分钟未执行无参 `session_list()` | 立即调用无参 `session_list()` 刷新全貌（或等待距最近成功 `session_read` `R` 满 10 分钟退出近期读取窗口）即可解除拦截。 |
| `SESSION_BUSY` / `STATION_SESSION_LIMIT` | 排队队列满 8 条、`on_replace` 遇忙碌会话（`replace_busy`），或同角色 `running + idle` 会话达 `MAX_SESSIONS_PER_ROLE`（默认 5） | 等待推进、`steer` / `session_interrupt`，或先 `session_close` 闲置会话后再新建/分叉。 |
| `TURN_RESUBMIT_UNAVAILABLE` | `session_send.retry` 不满足可重投条件、载荷不匹配（`payload_mismatch`）或已重投/有队列 | 核对 `turn_outcomes` 与历史后决定是否按新目标普通 `session_send`。 |
| `DAEMON_UNAVAILABLE` / `DAEMON_RESTARTED` / `INVALID_BACKEND_ADDRESS` | MCP 桥探测失败（`not_executed`）、转发后断连结果未知（`unknown`）或 `JAXON_BACKEND` 非法 | `not_executed` 可用原参及有效 key 重试；`unknown` 仅对 `retryable: true` 且带原 `client_request_id` 幂等调用重试，否则先通过读取核对状态。 |
| `CUE_INVALID_TARGET` / `CUE_SELF` / `CUE_MESSAGE_INVALID` / `CUE_NOT_DELIVERED` | 传入裸角色名或 `master`、全自投、消息超长/多行、或全部目标未送达 | 显式传入同站 `ses_...` 或 `[NEW:<角色>]<工作目录>`；若因 `context_exhausted` 冒泡（见 `station_events`），由主控新开干净会话并收尾旧会话。 |
| `BOARD_FORBIDDEN` / `BOARD_VERSION_CONFLICT` / `BOARD_TOO_LARGE` / `BOARD_NOT_FOUND` | 成员越权写非自身看板（如传他人 `session_id` / `owner` / `"master"`）、乐观锁版本冲突、超 `16 KiB` 或目标会话已 `closed`/不存在 | 重读最新 `board_read` 后精简重写；`closed` 会话历史请改用 `session_read`。 |
| `INVALID_ARGUMENT` / `REQUEST_ID_CONFLICT` / `REVISION_CONFLICT` / `AGENT_NOT_IN_STATION` / `STATION_IN_USE` / `DATA_ROOT_INVALID` | 参数不合 schema（含未定义字段、对 `session_list` 传 `wait_ms`、`JaXon` 入站）、幂等异参冲突、修订乐观锁冲突、删站有未关会话、或数据根权限/位置不安全 | 按字段说明修正参数，或先 `session_close` 后再删站/完成 `station_pending` 切换。 |

---

## 5. Station 协作策略、会话看板、上下文供给与 `cue`

### 5.1 Station 协作配置（`coordination`）与三种建立模式

每个 Station 持久化五项正交配置 `coordination`：
- `cue_hop_limit`（`0..32` 整数，默认 `5`；`0` 禁止 `cue`；未消费 `cue` 的轮次发根 `cue` 取 `hop = 0`，已消费 `cue` 的轮次再发取 `max(consumed_hop) + 1`，达上限拒收 `hop_limit`）；
- `cue_permission`：`"active_only"`（仅 `ses_...` 投 `running / idle`）、`"wake_existing"`（另允许 `ses_...` 唤醒正常 `closed`）、`"wake_or_create"`（另允许 `[NEW:<角色>]<工作目录>`）；
- `coordination_priority`：`"master_first"`（主控优先，且对存在已提交主控队列的空闲会话拒收并发 `cue` 为 `skipped.reason = "priority"`）| `"equal"`（同级权衡，空闲有排队时与队首 `flush` 先到者优先）；
- `dispatch_boundary`：`"enforce" | "warn" | "off"`（仅作用于本站主控派单形式检查）；
- `agent_activity`：`"proactive" | "responsive" | "reserved"`。

三种建立模式（`station_create` / `station_duplicate` 可传 `mode?` 与 `coordination?`，`command` 模式创建锁定 `cue_permission = "active_only"`；`station_update` 仅接受 `coordination?` 不接受 `mode`）：

| `mode` | `cue_hop_limit` | `cue_permission` | `coordination_priority` | `dispatch_boundary` | `agent_activity` |
|---|---:|---|---|---|---|
| `command` | 2 | `active_only` | `master_first` | `off` | `responsive` |
| `supervision`（默认） | 5 | `wake_or_create` | `master_first` | `enforce` | `proactive` |
| `advice` | 8 | `wake_or_create` | `equal` | `warn` | `proactive` |

### 5.2 平等会话、独立会话看板与 5 块系统侧上下文边界

1. **会话一律平等**：`session_start` 只新建平等会话，同角色可多开或 `session_duplicate` 分叉，受 `MAX_SESSIONS_PER_ROLE`（默认 `5`，仅计 `running / idle`）约束。
2. **一会话一看板（`closed` 自动隐藏）**：每个 `running / idle` 成员会话拥有按 `session_id` 隔离的独立可写看板（成员软上限 `2 KiB`，`master` 软上限 `4 KiB`，硬上限 `16 KiB`）。成员只能写自己的会话看板；`board_read(owner=<角色>)` 返回该角色全部 `running / idle` 会话的只读聚合看板；会话一旦 `closed`，其独立看板自动从所有活跃看板视图隐藏（`board_read(session_id)` 返回 `BOARD_NOT_FOUND`）。
3. **五类系统侧上下文块与宿主边界**：
   - 守护进程不设同步专用模型轮。在具备可信系统上下文通道的宿主上，按固定顺序供给 5 个 `<jaxon_block id="..." op="upsert|delete" version="...">` 块：**`station_metadata`**、**`station_desc`**、**`master_board`**、**`your_board:<session_id>`**、**`station_coordination`**（外加触发轮一次性块 **`cues:<turn_id>`**）。
   - 本版本中所有宿主均不确认模型保留上下文（`prompt_versions` 保持 `{}`），因此具备系统通道的宿主每次受支持请求前按当前状态重新供给有效块（删除/清空发 `delete` 墓碑），**且日常重供不递增 `context_generation`**（仅在真正发生上下文压缩提交 `context_baseline_reset` 记入 `history_baseline_events`、`history reset`、重启恢复空/异上下文或宿主切换时才递增）。
   - **三类宿主边界**：
     - **`Pi` 宿主**：全请求可信系统通道 + 固定 `<station_member>` 协议 + 装配全部 4 个成员工具；
     - **`Claude Code` 原生后端**：每次 JaXon 发起业务提交（开轮或 `steer`）时通过系统通道送达全局预设提示、Station 局部提示与 5 类系统侧上下文（不注入成员固定协议，不装配成员工具）；长任务中途修改站规或看板最长可能延迟到下一次 JaXon 提交时送入；
     - **`Antigravity` 原生后端**：无系统通道、不装配成员工具，按原有纯文本派单与续接路径工作（守护进程侧照常执行全部硬门）；
     - 原生后端（`Claude Code` / `Antigravity`）均**可作为合法 `cue` 接收目标**（收到允许的 `cue` 时以普通业务输入文本呈现，不带 `<jaxon_block>` 控制权威或不可用工具要求），但自身不能主动发 `cue` 或读写看板。

### 5.3 成员侧 4 个专属工具与 `cue` 协议（仅 `Pi` 宿主）

| 成员工具名 | 参数签名 | 核心语义 |
|---|---|---|
| `board_read` | `owner?: string`, `session_id?: string` | 省略参数列出各角色活跃会话看板索引；传 `owner="master"` 读主控看板；传 `owner=<角色>` 读该角色活跃聚合看板；传 `session_id` 读指定活跃会话看板（`closed` 报 `BOARD_NOT_FOUND`）。 |
| `board_write` | `*content: string`（`<= 16 KiB`，软上限 `2 KiB`）, `expected_version?: number` | 仅可替换当前调用会话自己的看板（合法入参仅含 `content` 与可选 `expected_version`；若额外传入指定其他 `session_id`、其他角色 `owner` 或 `"master"` 等越权字段，一律拒绝并返回 `BOARD_FORBIDDEN`）；提交前过 Station `prompt_review`（`flagged` 阻断，Clerk 故障仅附警告正常落盘）；不阻断或触发任何会话。 |
| `cue` | `*to: string[]`（1–8 项，去重）, `message?: string`（可选单行 `<= 100` Unicode 码点） | 仅允许显式 **`ses_...`** 或 **`[NEW:<角色>]<工作目录>`**（禁止裸角色名 `explicit_session_required` 与 `master / JaXon` `master_not_cue_target`；首次 `cue` 不设强制查板规则）。 |
| `abort` | `*reason: string`（非空，标准如 `"主动停等"`） | 绑定当前 `turn_id` 于安全边界定稿为 `stopped / member_abort`；**不创建 `abort_id`**、不设暂停门、不阻碍普通队列。 |

- **`cue` 两步裁决与防风暴边界**：
  - **第一步（形态门与解析去重）**：显式 `ses_...` 不存在报 `not_found`、自身报 `self`，无近期时间窗限制，带未恢复失败结局的 `closed` 固定优先判 `not_runnable`，正常 `closed` 遇 `active_only` 判 `blocked`；`[NEW:<角色>]<工作目录>` 在 `active_only / wake_existing` 下按输入形态直接短路 `blocked`，仅 `wake_or_create` 下校验角色存在性（不在名单判 `not_found`）并归一化路径后优先复用同工作区已提交活跃会话（或同目录在途新建占位），若该角色已有活跃会话但全在异目录或存在异目录在途新建占位，第一步仅作标记（`new_blocked_active_sessions` / `new_blocked_pending_other_workspace`），留待第二步按优先序裁决（不在第一步直接判 `blocked`）；去重保留先出现者，全部解析为发送者自身报 `CUE_SELF`。
  - **第二步（固定优先序，与 `to` 顺序无关）**：`1. hop_limit`（根发取 `hop = 0`；已消费触发 `cue` 轮取本轮最大已消费 `hop + 1`）→ `2. context_exhausted`（`window_pct >= 90` 或已触发 `exhausted`，绝不回退旧会话，去重写入 `cues.jsonl` `cue_context_exhausted` 并 `< 1 s` 高优唤醒 `master` 等待，由主控五入口读即消费）→ `3. blocked`（含 `waiting_input`、凭据/就绪/准入/`station_pending`/满额/暂停门、第一步标记的异目录活跃或占位阻塞、目录无效，或未冻结预留窗已满 `MAX_STAGED_CUES_PER_TURN = 20` 名独立发送者的第 21 名）→ `4. reentrant` → `5. priority`（`master_first` 空轮遇主控排队）→ `6. 获准预留/提交`（以 `session.jsonl` `origin: "cue"` 条目 `flush` 为唯一送达与建会判据，唤醒为 `woken`（新建带 `new_session: true`），运行中合并队列为 `steered`；去重后全部未送达返回 `CUE_NOT_DELIVERED`）。

### 5.4 激活期排队增减员（`station_pending`）

当 Station 激活期间调用 `station_update` 修改 `agents` 或 `STATION.md` 而存在阻挡会话时（`blocked_terms` 与 `coordination` 更新即时生效，不进 `station_pending`），返回 `takes_effect: "queued"` 并附带 `station_pending: { current_revision, target_revision, join, leave, rules_changed, blocked_by }`（列出 `busy_turn` 与 `must_close_to_leave`）。主控应停派新轮次、待在途轮收尾并对离职会话调用 `session_close`，满足条件后当场原子切换并返回 `station_context(reason="revised")`。

---

## 6. 主控放权准则、全量巡检守卫与等待策略

1. **目标级放权**：派单前更新 `master` 看板；`session_start / session_send / session_duplicate` 的 `prompt` 只写目标与必要可观察结果及简短原因（不可传未定义字段）；人类用户亲口指令原样放 `user_mandates`；文件/看板放 `refs`；有独立出处（目标 Git 仓库已追踪非数据区 `{ file }` 或非 `master` 活跃成员 `{ board }`）的篇幅放 `limits.size`。
2. **快照与等待分离**：`session_list()` 恒立即返回（`< 1 s`，不可传 `wait_ms`）；等待用 `session_read(session_id, after=cursor, wait_ms=...)`（默认 `wait_until="checkpoint"`、`watch_station=true`，上限 `MAX_WAIT_MS = 240000` ms）。
3. **事件级检查点与按阶段拉长 `wait_ms`**：首探建议 `20000–30000` ms；方向确认或健康长步骤 `timeout`（`turn_progress.last_output_age_ms` 随流式文本、`thinking_delta` 或工具事件推进）后按阶段拉长 `60000 -> 120000 -> 240000` ms。`board_update`、`cue_sent`、`phase_write`、`step_budget`（每 3 步）、`drift_signal`、`external_intervention`、`station_event` 与 `turn_end` 均在 `< 1 s` 内提前唤醒。
4. **向前回溯读取完整历史（`before / limit`）**：不传 `before / limit` 保持默认返回并附 `has_more_earlier` 与 `earliest_cursor`；传入 `before=earliest_cursor`（可固定 `at_leaf`）按从旧到新顺序翻读更早历史页（默认 `30` 条、上限 `200` 条）且立即返回不等待。
5. **主控全量巡检守卫**：设 `R` 为最近成功 `session_read` 提交时刻、`L` 为最近成功无参 `session_list()` 提交时刻、`S` 为首次 MCP 调用时刻。仅当存在近期读取（`R` 存在且 `t - R < 10` 分钟）时激活守卫：若自基线 `L ?? S` 起已满 `30` 分钟（`t - (L ?? S) >= 30` 分钟），非全量调用将被硬拦截返回 `SESSION_FULL_LIST_REQUIRED / outcome: "not_executed"`；否则若 `L` 尚不存在或 `t - L >= 10` 分钟，正常放行并在响应附带 `session_list_notice` 提醒。**守卫解除条件为以下任一满足**：① 成功提交一次严格无参 `session_list()`（推进 `L`），**或 ② 距最近成功 `session_read` 已满 `10` 分钟（`R` 满 `10` 分钟退出近期读取窗口，自动解除）**。

---

## 7. 角色会话换用策略 (`session_switch`) 与 Continuity 建议

### 7.1 四档语义与共同规则

每个普通预设可设 `session_switch: "strictly_eager" | "eager" | "balanced" | "conservative"`（默认 `"balanced"`，存于 `settings.json.jaxonSessionSwitch`，不适用于 `JaXon`）：
- **`strictly_eager`**：一任务一会话（同一任务追问/返工续用，新任务换，交付后关闭）；
- **`eager`**：一场景/版本一会话（同一版本/特性内续用，切特性或出新包换；控制台 `>= 30%` 提示检查场景/版本）；
- **`balanced`**（默认）：出现混乱信号（同对象读/测 `>= 3` 版本并混淆、引用已推翻旧结论、大量无关已完成历史干扰、反复重复同错）才换（控制台 `>= 50%` 提示检查混淆信号）；
- **`conservative`**：仅在技术必要（失败不可恢复或窗口耗尽）或主控/人类明确指定时换。

### 7.2 Continuity 建议（非阻塞）与「续用 / 分叉 / 新开 / 换源」

- **Continuity 永不拒收派单**（`config.continuity.gate = "on" | "off"`，默认 `"on"`）：仅在 `session_list` / `session_read` / `session_send` 中返回 `advice: "continue" | "check" | "replace"` 与 `signals`（关键保护阈值：`EXHAUSTED_WINDOW_PCT = 95`、`EXHAUSTED_POST_COMPACTION_PCT = 80`、`EXHAUSTED_RECOVER_FAILURES = 2`、`WINDOW_HIGH_EAGER_PCT = 30`、`WINDOW_HIGH_BALANCED_PCT = 50`、`MANY_VERSIONS_COUNT = 3`、`FOLLOW_CHAIN_STRICT = 4`、`FOLLOW_CHAIN_DEFAULT = 8`、`PROCEED_QUOTA_PER_SIGNAL = 2`、`CUE_CONTEXT_EXHAUSTED_PCT = 90`、`LINGER_MS = 3600000`）。
- **回应参数（`session_send`）**：`follows?: string`（同任务追问的 `turn_id`）、`proceed?: string[]`（接受 `unrelated_goal / many_versions`，每信号前 2 次配额）、`context_confirmed?: boolean`（仅接受 `true`）、`on_replace?: "start_new" | "start_new_keep_old"`（与前三者互斥；仅当 Continuity On、`advice = "replace"` 且目标不忙碌（非 `running / waiting_input / queued > 0`，否则原子报 `SESSION_BUSY / replace_busy`）时触发替换并新建同角色会话投递首轮——其中 `start_new` 在新会话投递后关闭旧会话（`old_closed: true`），`start_new_keep_old` 保留旧会话不关闭（`old_closed: false`，仍占 `MAX_SESSIONS_PER_ROLE` 名额）；当 Continuity Off 或 `advice !== "replace"` 时不触发替换，忽略替换意图并按原目标会话正常送达）。
- **决策对比**：续用（`session_send`）保留热缓存成本最低；分叉（`session_duplicate`）带完整历史重发，适合并行试探或从旧 `at_leaf` 重来；新开（`session_close` + `session_start`）最省后续缓存；原地换源（`agent_update`）保留历史但新模型冷缓存首轮按写价重缓存。

---

## 8. 构建隔离、内容寻址归档、Linux 边界与升级接棒

1. **源码与运行态隔离**：`npm run typecheck` 不改 `dist/`；`npm run build` 原子构建至 `dist/`（源码态运行中守护进程在静默窗口自重启生效，彻底静默无更新横幅）。打包安装态（`npm`）使用 `<DATA_ROOT>/runtime/` 私有版本库，仅主控侧在存在严格更高版本时接收结构化 `update_notice`。
2. **内容寻址分享与 `closed` 归档（`objects/` + `.zst`）**：
   - 共享只读不可变对象（重复预设快照、内嵌固定前缀、不可变附件媒体等）按 SHA-256 存至 `DATA_ROOT/objects/sha256/<前2位>/<digest>/payload`；
   - `running / idle` 会话目录为 `<session_id>/`，转为 `closed` 后异步压为同父目录 `<session_id>.zst` 确定性归档（凭据/对象软链转为结构化引用，绝不把明文凭据打入归档；只读读取与分叉流式或同卷临时解包读取，绝不唤醒会话；唤醒时原子解压校验至开轮提交点）。
3. **支持平台与临时目录边界**：**仅支持 Linux**（`os: ["linux"]`）。通用临时目录与隔离测试目录统一在 `/tmp` 下 `0700` 私有目录（配合 `GIT_CEILING_DIRECTORIES=/tmp`）；所有依赖 `fs.rename` 的持久化与归档恢复暂存必须留在目标父目录或同一 `DATA_ROOT` 卷内，严禁跨卷。
4. **`0.8.0-hotfix.1 → 0.8.0-hotfix.2` 升级要点**：同 schema T1 静默接棒；新守护进程在**开放 MCP/控制台业务服务前**执行一次性幂等 Station `coordination` 归一化（缺失字段按 `supervision` 初值落盘为 `explicit`，正常运行路径零兼容分支）。

---

## 9. 向外部读者取样（`layman` 协议）

真人读文档是扫读、卡住、走人。向 `layman` 取样时，测的是**劝退点**，不是理解力：
1. **扫读，不通读**：每次只给一份被测物，每次看约 30 行、每屏几秒，看不懂或没兴趣就跳或停；不要要求“读完”“逐段分析”。
2. **只要三点**：① 在第几行离开；② 离开时以为这是什么；③ 本来想做什么。
3. **一次一个干净会话**：一个被测物新开一个会话，取样后关闭；只可对同一离开点追问一次。
4. **多视角并行、并列记录**：可开不同读者视角，每个视角一行结论，不投票。
5. **结论是输入**：逐条核对原文决定采纳与否并写明理由；详细记录写文件，看板只留一行摘要。

---

## 10. 文档类任务职责、派单形式门、提示粗审与屏蔽词

主控在文档类任务中是**需求方与裁决者**，只下达受众、目标、引用与可观察条件（放入 `prompt` 与 `refs`），不代成员决定内部结构或字句；成稿后按门禁送审与裁决。

### 10.1 派单信封、`user_mandates` 与 Station 派单形式门

- **Station 内外边界**：全局 `config.dispatch` 不存在；**站外独立会话跳过 `S1–S4` 与 `D1–D4`**，仅过独立硬门（schema、未知字段、身份、权限、`blocked_terms`、附件、`refs` 有效性）。Station 内按 `coordination.dispatch_boundary`（`"enforce" | "warn" | "off"`）执行；`ask_jaxon`、`init_jaxon`、`session_reply`、`cue`、`session_interrupt/close`、`promote_turn_id` 与控制台人类消息均不走派单形式门。
- **`user_mandates` 联合形状（1–6 项，无字符上限，不计入 `S1` 2000 码点信封总长）**：
  1. 纯字符串：`"verbatim human instruction"`（获得 mandate 豁免）；
  2. Q/A 对象：`{ question, answer, source_ref: { type: "message" | "system_event", id } | { type: "caller_asserted" }, human_media? }`（**仅 `answer` 获得 mandate 豁免**，`question` 按 `Question context:\n<question>` 参与 `S1/S3/S4` 与 `Tier 2` `D1–D4` 及屏蔽词检查；`source_ref` 缺失或无效报 `INVALID_ARGUMENT / mandate_question_source_invalid`）；
  3. 文本加人类媒体：`{ text, human_media: [{ human_message_id, attachment_id, sha256, media_type, ordinal }] }`（仅受信人类入口可登记 `human_media`）。
- **两层检查与 Clerk 故障非阻断规则**：
  - **Tier 1（0 ms 快检）**：`S1`（Goal `text > 500`、非 mandate 信封 `> 2000`、当前未完成轮 10 min 窗累计 `text > 1500`）、`S2`（与他会话最近 24h 看板或他角色最近 20 条输出存在 `>= 80` 字符连续重合，**在 Station 内三档均硬拒绝，且同样检查 `user_mandates`**）、`S3`（围栏代码块或连续 `>= 2` 行引用块）、`S4`（`limits.size` 缺失独立出处 `source` 或 `source` 非目标 Git 仓库已追踪非数据区 `{ file }` / 非 `master` 活跃成员 `{ board }`）。另 `refs` 有效性在站外与站内三档一律硬拒绝。
  - **Tier 2（`JaXon's clerk`，60 s 固定预算）**：仅输入 `{ target_role: { agent, description }, dispatch_text }`，跨语言判定 `CLERK_D1`（内部编辑位置）、`CLERK_D2`（指定成文措辞）、`CLERK_D3`（指定方法或结构）、`CLERK_D4`（正文指定无独立出处篇幅）。
  - **Clerk 故障一律只附警告**：Clerk 任一运行故障（`auth_required / not_ready / harness_retry_capability / timeout / invalid_output / error`）**绝不使工具调用失败**，在通过独立硬门后正常投递并附 `{ code: "PROCESS_NOT_COMPLETED", source: "dispatch_check", message: "Process not completed." }` 与 `warning: "Process not completed."`。
  - **`enforce` 拒收不设人工放行通道**：返回 `DISPATCH_PRESCRIPTIVE`（`findings / allowed / fix`），不设控制台人工放行链接或例外通道；经改写为目标、人类指令移入 `user_mandates` 或人类控制台直接 `steer` 化解。

### 10.2 Station 提示粗审（`prompt_review`）与两级屏蔽词（`blocked_terms`）

- **`prompt_review`**：按 Station 配置 `{ enabled, source: "mode_default" | "explicit" }`（`command / supervision` 默认开启，`advice` 默认关闭），仅在提交 `STATION.md`、`master` 看板、Station 局部提示与成员会话看板前由 `clerk` 检查 5 类实质缺陷（内部矛盾、不可及指代、实质歧义、过度压缩丢失事实、生造缩词）。`flagged` 阻断提交并给出最小定位与补正标准；Clerk 故障时同样**不失败**，硬门通过后提交并附 `PROCESS_NOT_COMPLETED (source: "prompt_review")` 警告。控制台页面同源直编免粗审。
- **`blocked_terms`**：全局 `config.blocked_terms` 与每站 `station.blocked_terms`（各上限 200 条、单条 1–120 码点，即时生效；`ask_jaxon` / `JaXon` 完全豁免）。前置命中主控输入（排除 `user_mandates`）立即原子拒收 `BLOCKED_TERM_REJECTED`；后置命中非 `JaXon` 成员输出不阻断，在 `tool_result` 及 `session_read / session_list / board_read` 返回非阻断 `blocked_term_warnings`。

---

## 11. 实战配置与调用轨迹索引 (`examples/`)

- **客户端接入配置**：[`examples/mcp-clients/`](./examples/mcp-clients/)（`codex.toml`、`opencode.json`、`claude-code.json`）
- **Station 拓扑模板**：[`examples/stations/`](./examples/stations/)（`dev-loop`、`parallel-coders`、`research-writer`）
- **Agent 预设范本**：[`examples/agents/`](./examples/agents/)（`planner`、`coder`、`reviewer`、`tester`、本地免凭据 `local-qwen`、自定义网关 `custom-gateway`）
- **端到端调用轨迹**：
  - [`examples/workflows/01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)
  - [`examples/workflows/02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md)
