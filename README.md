# JaXon Agents

> **基于 Pi 与 Interactive-CLI 的常驻多 Agent 协同底座 & Station 动态有环看板系统**
>
> 🤖 **AI 智能体 / 主控 Agent 必读**：如果你是正在调用本服务的 AI 模型或需要查阅完整工具契约，请直接跳转阅读 **[`README.agent.md`（智能体高密度操作手册）](./README.agent.md)**。

---

## 为什么需要 JaXon Agents？

在复杂工程项目中，单靠一个编码 Agent 蛮干，往往会迅速撞上四堵墙：

1. **上下文迅速膨胀腐烂**：同一个 Agent 既做全局调研、又写架构方案、又改几十个源码文件、还要自我代码审查。几十轮工具调用下来，上下文塞满废案与推理噪音，注意力急剧退化。
2. **昂贵 API 浪费在机械环节**：全程使用顶尖按量计费模型成本高昂；而订阅制模型（如 ChatGPT Codex OAuth）、按量顶尖模型（Claude Opus / Gemini）、企业内部网关与本地开源模型之间，缺乏一套能把它们按**职责与计费分层混编**的统一运行时。
3. **死板的 DAG 工作流装不下真实研发回环**：真实研发必然有环——编码撞上计划漏洞要退回架构师修订；评审抓出实现 Bug 要退回编码，抓出方案硬伤要退回规划。预先写死的有向无环图（DAG）要么漏掉回环，要么沦为脆弱不堪的状态机泥潭。
4. **主控 Agent 沦为“人肉上下文搬运工”**：在普通星型调用下，主控不得不在规划、编码、评审会话之间来回复制粘贴上万字的计划全文、报错栈和评审意见，子 Agent 还没干完活，主控自己的上下文先爆了。

**JaXon Agents 给出了降维解法**：用**全机唯一常驻守护进程**托管完全隔离的 `Pi` 子 Agent 会话，并在会话底座之上构建 **Station（协作站）**——以**共享自然语言规则（`STATION.md`）+ 按 Agent 分块的实时看板（Boards）**取代死板 DAG，让主控只做动态裁决、只传看板指针，把多模型团队协作变成确定性的工程流水线。

---

## 六大核心架构亮点

### 1. 常驻守护进程 + 两扇同源前门
- **MCP 前门（给主控 Agent）**：客户端（Codex / OpenCode / Claude Code）按标准 `stdio` 启动 `node <repo>/dist/index.js`。它只是一个轻量级**薄中继（Relay）**，按需拉起并连入后台常驻守护进程。客户端退出或重启，后台子 Agent 会话、OAuth 刷新与看板现场**丝毫无损**。
- **Web 控制台前门（给人类）**：守护进程在 `127.0.0.1:7391` 提供零前端构建链的实时控制台（SSE 驱动）。人类可随时旁观每个子 Agent 的实时终端画面、对话树、Token 三层账本，并接管任何会话或看板。
- **一个操作核心（OperationsCore）**：25 个 MCP 工具与控制台页面共用同一套底层实现与权限门禁，能力永不漂移。

### 2. Station 协作站：自然语言有环协同 + 零搬运看板
- **拒绝 DAG，裁决权归主控**：`station.json` 严格只存成员名单 `{"agents": [...]}`，一切协作职责、正向流转、异常回环与放行条件均以自然语言写在全体共享的 `STATION.md` 中。看板绝不自动触发任何后台调度，每一步走哪条分支全由主控模型阅读看板后动态拍板。
- **每轮 `system` 自动注入，告别复制粘贴**：每个成员会话在每轮开始前，自动在 `system` 末尾按缓存友好顺序注入四块内容：`<station>`（生效规则快照）→ `<station_member>`（身份）→ `<master_board>`（主控公共任务说明与定稿全文）→ `<your_board>`（自己的看板全文）。成员开工前无需再调工具读 `master` 看板；主控派单只需一句**“按 master 看板中的定稿实现模块 X”**。
- **激活期动态增减员与自动“一波切入”**：任务中途调用 `station_update` 增减成员或修改规则时，不会打断正在运行的轮次，而是自动派生 `station_pending` 排队区并点名 `blocked_by` 卡点；一旦在途轮次收尾且待离职会话关闭，守护进程当场原子切换快照并向主控送达 `station_context(reason="revised")`。

### 3. Pi 唯一运行时 + 全谱系模型与本地免凭据接入
- 所有子 Agent 统一运行在独立 `interactive-cli-mcp` + 独立 PTY + 独立 `Pi` 进程中，预设目录（`agents/<name>/`）原生支持 `settings.json`、`models.json`、`mcp.json`、`APPEND_SYSTEM.md`、`skills/`、`prompts/` 与扩展。
- 支持 **API Key**（如 OpenRouter）、**OAuth**（如 `openai-codex` 订阅）、**Custom 自定义协议网关**（OpenAI / Anthropic / Google 三种协议，绑定时自动生成 `models.json`），以及指向 `127.0.0.1` / `localhost` 的**本地免凭据推理端点**（如 Ollama / vLLM，无需绑定任何连接，通过真实就绪检测即可上岗）。

### 4. 凭据与上下文物理隔离 + `NEEDS_HUMAN_AUTH` 显式阻塞
- **Agent 永不碰密钥**：API Key 与 OAuth 令牌集中存储在 `state/connections/<id>/auth.json`（`0600`），通过 `proper-lockfile` 真实路径锁跨会话安全共享刷新；任何 MCP 工具响应或日志均不暴露密钥。
- **显式阻塞，原参续做**：当预设缺少连接或连接过期时，`session_start` / `session_send` / `ask_jaxon` 立即返回结构化错误 `NEEDS_HUMAN_AUTH`（附带 `console_url`、人工操作指南 `user_action` 以及原封不动的 `resume.operation` 与 `resume.arguments`）。人类在浏览器完成登录或绑定后，主控无需改造任务，直接按 `resume` 原参数重试即可无缝继续。

### 5. 剥离 Thinking 噪音 + 不设上限的自适应长轮询
- **动作与结果纯净视图**：`session_read.history` 自动剔除体积庞大的 `thinking` 块与加密签名（仅以 `thinking_omitted` 计数），防止子 Agent 的内部思考撑爆主控上下文；而磁盘 `session.jsonl` 与 Token 费用账本仍完整保留原生推理数据。
- **轮次结束毫秒级提前返回**：`session_read` 与 `session_list` 的 `wait_ms` **不设上限**。子 Agent 一旦完成轮次、弹出阻塞输入框或报错，长轮询立即提前返回；携带 `progressToken` 时每 15 秒推送 `notifications/progress`，彻底消灭空耗上下文的密集轮询。

### 6. `src/ -> dist/` 原子构建与零中断静默热升级
- **运行的永远是 `dist/`**：日常编辑 `src/`（包括让编码子 Agent 开发 `jaxon-agents` 自身）绝不触发守护进程重启，半成品代码或语法错误零风险。
- **原子替换 + 静默 `exec`**：执行 `npm run build` 时，先在 `.dist-staging/` 完成编译与资源拷贝、生成 `BUILD_INFO.json` 内容哈希，再通过两次原子 `rename` 替换 `dist/`。守护进程感知指纹变化后标记 `outdated: true`，一旦处于静默窗口（无忙碌轮次、无进行中登录与操作），立即原地 `exec` 新代码；已连接的 MCP 客户端由薄中继自动重放握手并刷新工具列表，全程零中断。

---

## 系统架构全景

```mermaid
flowchart TB
    subgraph Users["使用者"]
        Caller["主控 Agent (MCP Client)\nCodex / OpenCode / Claude Code"]
        Human["人类开发者 (浏览器)"]
    end

    subgraph Relay["jaxon-agents (stdio 薄中继，随客户端启停)"]
        R["stdin/stdout <-> Unix 套接字\n自动拉起守护进程 · 透明重连 · 重放握手"]
    end

    subgraph Daemon["jaxon-agents daemon (全机唯一常驻 · 静默原地热升级)"]
        MCP["MCP 前门 (25 个工具)"]
        Web["Web 控制台前门 (127.0.0.1:7391)"]
        Ops["操作核心 OperationsCore\n统一实现 + 权限校验 (agent | human) + 幂等去重"]
        Sup["会话总管 SessionSupervisor\n长轮询通知 · 剔除 thinking · 休眠唤醒"]
        Store["预设版本库 AgentDirectoryStore"]
        Conn["连接池 ConnectionManager\nAPI / OAuth / Custom"]
        Ready["真实就绪检测 ReadinessService"]
        subgraph StationLayer["Station 协作站层"]
            SStore["Station 版本库 StationStore\n(STATION.md + station.json 名单)"]
            Act["激活跟踪 StationActivity\n(生效快照 + 排队切换 station_pending)"]
            Boards[("看板存储 BoardStore\n(master + 各成员专属看板)")]
        end
    end

    subgraph Runtime["独立 PTY + 独立 Pi 进程 (会话启动冻结快照)"]
        J["🛠️ JaXon (内置自然语言预设管家)"]
        S["🧩 Station 成员会话\n(每轮 system 自动注入：规则快照 + master 看板 + 自己看板)"]
    end

    Caller -->|stdio| R -->|Unix Socket| MCP
    Human -->|http://127.0.0.1:7391| Web
    MCP & Web --> Ops
    Ops --> Sup & Store & Conn & Ready & SStore & Act & Boards
    Sup -->|单向状态上报| Act
    Sup -->|驱动 PTY| J & S
    J -.->|"控制套接字 (identity=jaxon)"| Ops
    S -.->|"控制套接字 (identity=member，仅看板读写)"| Ops
```

---

## 30 秒极速上手

> **环境要求**：Linux（或 Windows WSL2），Node.js `>= 22.19.0`。

### Step 1：克隆仓库并一键初始化

```bash
git clone https://github.com/RickoNoNo3/jaxon-agents.git
cd jaxon-agents
./init.sh
```

`./init.sh` 会自动完成四件事：
1. 校验 Node.js 版本（`>= 22.19.0`）；
2. 执行 `npm ci --include=dev` 安装依赖；
3. 执行 `npm run build` 原子编译生成 `dist/`（含 `dist/BUILD_INFO.json`）；
4. 执行 `node dist/index.js console` 自动在后台拉起常驻守护进程，首次启动从构建产物生成未绑定模型的内置管家 `JaXon`，并在终端打印控制台地址：
   ```text
   http://127.0.0.1:7391
   ```

### Step 2：将 `jaxon-agents` 接入你的主控客户端

把以下配置粘贴到你的 MCP 客户端配置中（完整配置与超时说明见 [`examples/mcp-clients/`](./examples/mcp-clients/)）：

- **Codex (`~/.codex/config.toml`)**：
  ```toml
  [mcp_servers.jaxon-agents]
  command = "node"
  args = ["/path/to/jaxon-agents/dist/index.js"]
  tool_timeout_sec = 1800
  ```

- **OpenCode (`~/.config/opencode/opencode.json`)**：
  ```json
  {
    "$schema": "https://opencode.ai/config.json",
    "mcp": {
      "jaxon-agents": {
        "type": "local",
        "command": ["node", "/path/to/jaxon-agents/dist/index.js"],
        "enabled": true,
        "timeout": 1800000
      }
    }
  }
  ```

- **Claude Code (`~/.claude.json` 或 `.mcp.json`)**：
  ```json
  {
    "mcpServers": {
      "jaxon-agents": {
        "type": "stdio",
        "command": "node",
        "args": ["/path/to/jaxon-agents/dist/index.js"]
      }
    }
  }
  ```

### Step 3：在浏览器控制台配置连接与预设

打开 `http://127.0.0.1:7391`（远程服务器可通过 `ssh -L 7391:127.0.0.1:7391 user@example-host` 转发）：
1. 进入 **Connections（连接）** 页，按需创建连接（支持 **OAuth** 浏览器授权、**API Key** 录入或 **Custom** 自定义网关），一次登录可供多个预设共享。
2. 进入 **Agents（预设）** 页，为 `JaXon` 选择模型并绑定连接，或按 [`examples/agents/`](./examples/agents/) 创建自己的预设。绑定后系统会自动运行真实的一次性 `Pi` 就绪检测，通过后状态变为 `ready`。
   > 💡 也可以配置好 `JaXon` 后，用 `ask_jaxon` 按示例创建角色和 Station。

### Step 4：发起你的第一次 Station 协同派单！

先按 [`dev-loop` 示例](./examples/stations/dev-loop/) 创建成员和 Station，再在主控客户端（如 Codex）中下达任务：

> **“在 `dev-loop` Station 中，为 `/path/to/app` 设计并实现滑动窗口限流器：先写好 `master` 看板，派 `planner` 起草 `PLAN.md`，定稿后派 `coder` 实现生产代码，最后交 `reviewer` 独立交叉评审。”**

---

## Station 有环协同是如何运转的？

以示例 `dev-loop`（规划 → 编码 → 交叉评审）为例，主控与成员之间通过**看板指针**而非全文复制实现紧凑闭环：

```mermaid
sequenceDiagram
    autonumber
    participant M as 主控 Agent (master)
    participant D as 守护进程 (Station & 看板)
    participant P as planner (规划)
    participant C as coder (编码)
    participant R as reviewer (只读评审)

    M->>D: board_write(station="dev-loop", content="目标 / 约束 / 验收条件")
    D-->>M: 返回 version:1 + station_context(reason="cold_start", 完整规则)
    M->>D: session_start(agent="planner", station="dev-loop", prompt="按 master 看板编写 PLAN.md")
    Note over D,P: P 每轮 system 自动注入：Station 规则 + master 看板 + 自己的看板
    P->>D: 编写 PLAN.md 并调用 board_write("已完成 PLAN.md，模块边界与风险…")
    M->>D: session_read(P, wait_ms=120000) -> 轮次结束立即提前返回
    M->>D: board_read(owner="planner") -> 审阅后在 master 看板锁定 PLAN.md 路径与 sha256
    M->>D: session_start(agent="coder", station="dev-loop", prompt="按 master 看板定稿实现代码")
    C->>D: 发现计划缺接口定义 -> board_write("硬阻塞：2.2 节缺接口…") 并主动停手
    M->>D: board_read(owner="coder") -> 裁决退回规划修订（回环一）
    M->>D: session_send(P, "处理 coder 看板上的阻塞并修订 PLAN.md")
    P->>D: 修订 PLAN.md 并更新看板 -> M 更新 master 看板定稿 sha256
    M->>D: session_send(C, "定稿已更新，继续完成实现")
    C->>D: 完成代码与 tsc --noEmit -> board_write("已交付，改动文件与检查结果…")
    M->>D: session_start(agent="reviewer", station="dev-loop", prompt="结合定稿与 coder 看板交叉评审")
    R->>D: board_read(owner="coder") -> 审查代码 -> board_write("全部同意")
    M->>D: session_close(P, C, R) -> 激活期结束
```

---

## 25 个 MCP 工具速查表

所有写操作均支持可选幂等键 `client_request_id`（守护进程热重启收到 `DAEMON_RESTARTED` 时可原键安全重试）。完整参数 Schema 与错误码契约请查阅 **[`README.agent.md`](./README.agent.md)**。

| 分组 | 工具名 | 核心用途 |
|---|---|---|
| **会话控制 (7)** | `session_start` | 在指定工作区启动就绪预设（推荐传入 `station` 作为成员会话运行） |
| | `session_read` | 增量读取动作历史（不含 thinking）、状态、弹窗与用量；支持不设上限的 `wait_ms` 长轮询 |
| | `session_send` | 向 `idle` / `dormant`（自动唤醒）/ `failed` 会话发送后续指令（回环复用原会话） |
| | `session_reply` | 答复子 Agent 弹出的阻塞式 TUI 交互控件（`confirm` / `select_index` / `text`） |
| | `session_interrupt` | 校验 `turn_id` 并发送 `Escape` 中断正在运行的轮次 |
| | `session_close` | 关闭会话并释放进程；历史记录与 Token 账本永久保留可读 |
| | `session_list` | 按预设、状态、`task_id` 或 `station` 筛选会话；传入 `wait_ms` 可等待任一忙碌会话率先完成 |
| **自然语言管家 (1)** | `ask_jaxon` | 用自然语言委托内置系统预设 `JaXon` 增删改查 Agent 预设与 Station 预设 |
| **预设管理 (7)** | `agent_list` | 列出全部预设及其描述、绑定连接、当前版本与实时推导的就绪状态（`readiness`） |
| | `agent_get` | 读取预设当前版本的全部配置与文件（凭据字段自动脱敏）及最近检测结果 |
| | `agent_create` | 创建新预设（允许先无连接创建，自动触发或等待就绪检测） |
| | `agent_duplicate` | 从现有预设版本克隆变体并覆盖指令/工具/模型；模型未变时直接继承 `ready` 状态 |
| | `agent_update` | 发布新不可变修订版本（修改文件补丁、切换连接或通过 `from_revision` 回滚） |
| | `agent_delete` | 删除预设（不影响已启动会话的冻结快照与历史账单） |
| | `agent_test` | 对预设冻结快照运行真实的一次性 `Pi` 就绪检测（支持 `wait_ms` 等待） |
| **Station 协作站 (5)** | `station_search` | 按名称、Station 号、简介或 `STATION.md` 正文关键词检索协作站 |
| | `station_get` | 读取 Station 规则全文、成员就绪状态、生效快照版本、`lint` 提示与 `station_pending` |
| | `station_create` | 创建新 Station（自然语言 `STATION.md` + 严格只含 `agents` 数组的成员名单） |
| | `station_update` | 发布 Station 新版本或回滚；激活期自动派生排队区并在安全窗口原子“一波切入” |
| | `station_delete` | 删除无未关闭成员会话的 Station 及其看板 |
| **看板操作 (3)** | `board_read` | 查看 Station 全部看板索引，或读取指定成员 / `master` 看板的 Markdown 全文 |
| | `board_write` | 整块替换看板内容（≤16KB，支持 `expected_version` 乐观锁；MCP 主控仅写 `master`） |
| | `board_clear` | 清空 `master` 及当前无激活会话的成员看板，为新任务清理现场 |
| **连接与服务 (2)** | `connection_list` | 列出已配置的连接元数据与状态（`active` / `expired`），永不返回任何密钥 |
| | `service_status` | 查看守护进程版本、代码指纹、`outdated` 热升级状态、`console_url` 与会话统计 |

---

## 实战示例库 (`examples/`)

我们在 [`examples/`](./examples/) 目录下准备了可直接复制或导入的实战资产：

- **[`examples/mcp-clients/`](./examples/mcp-clients/)**：`Codex` (`codex.toml`)、`OpenCode` (`opencode.json`)、`Claude Code` (`claude-code.json`) 接入配置与长轮询超时调优指南。
- **[`examples/stations/`](./examples/stations/)**：
  - [`dev-loop`](./examples/stations/dev-loop/)：规划 → 编码 → 独立交叉评审的标准有环研发闭环；
  - [`parallel-coders`](./examples/stations/parallel-coders/)：正交模块双编码并行 + 汇合交叉评审拓扑；
  - [`research-writer`](./examples/stations/research-writer/)：深度调研 → 技术主笔 → 事实与契约审校拓扑。
- **[`examples/agents/`](./examples/agents/)**：
  - [`planner`](./examples/agents/planner/) / [`coder`](./examples/agents/coder/) / [`reviewer`](./examples/agents/reviewer/)：经典三层角色预设（含下游 `context7` MCP 挂载）；
  - [`local-qwen`](./examples/agents/local-qwen/)：**本地免凭据推理端点**（`http://127.0.0.1:11434/v1` Ollama / vLLM），无需绑定任何 Connection 即可直接通过检测运行；
  - [`custom-gateway`](./examples/agents/custom-gateway/)：**企业级 Custom 协议网关** `models.json` 范本。
- **[`examples/workflows/`](./examples/workflows/)**：
  - [`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)：完整展示冷启动、非阻塞派单、深水区自适应拉长 `wait_ms`、编码阻塞回环与评审返工的 JSON-RPC 轨迹；
  - [`02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md)：完整展示 `NEEDS_HUMAN_AUTH` 显式阻塞原参续做，以及激活期 `station_update` 排队增减员与原子一波切入。

---

## 命令行与日常维护

```bash
# 查看或拉起后台守护进程，并输出 Web 控制台 URL
node dist/index.js console

# 查看守护进程状态、代码指纹、outdated 标记与活跃会话统计 (JSON)
node dist/index.js status

# 仅运行 TypeScript 类型检查（不生成构建产物，不触发守护进程重启）
npm run typecheck

# 原子编译 src/ -> dist/ 并写入 dist/BUILD_INFO.json（成功后守护进程将在静默时自动原地热升级）
npm run build
```

## 仓库目录结构

```text
<repo>/
  ├── README.md                  # 人类版架构导览与极速上手（本文档）
  ├── README.agent.md            # 智能体版高密度操作规范与完整接口契约
  ├── init.sh                    # 一键初始化脚本（校验 Node -> npm ci -> build -> console）
  ├── scripts/build.mjs          # 原子构建发布脚本（.dist-staging -> BUILD_INFO.json -> dist）
  ├── .github/workflows/build.yml # GitHub Actions 持续构建
  ├── templates/                 # 构建时复制到 dist/ 的 JaXon 默认模板
  ├── examples/                  # 客户端配置、Station 拓扑、Agent 预设与端到端轨迹示例
  ├── src/                       # TypeScript 源代码（日常编辑绝不直接触发运行态重启）
  ├── dist/                      # [不入库] 唯一运行态构建产物 + BUILD_INFO.json
  ├── agents/                    # [不入库] 本机 Agent 预设不可变版本库
  ├── stations/                  # [不入库] 本机 Station 协作站不可变版本库
  └── state/                     # [不入库] 守护进程状态、连接凭据(0600)、会话历史与看板数据
```
