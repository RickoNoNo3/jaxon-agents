# Station 协作站示例详解 (Stations)

在 **JaXon Agents** 中，一座协作站（Station）由三部分组成：**单行简介（`DESCRIPTION`）+ 主控与全体成员共享的自然语言协作规则（`STATION.md`）+ 角色名单（`station.json`）**，辅以运行时每轮自动注入 `system` 的 **共享看板（Boards）** 与守护进程内置的**三项成员协作本能**（开工首步写看板、主动发 `cue` 横向协同、职责范围内对 `master` 错误判断直接叫板）。

本目录提供 3 个典型协作站模板。每个模板均按**「① 任务需求决定团队拓扑 → ② JaXon 核心机制支撑动态运转 → ③ 角色身份与权限边界配置 → ④ 落地步骤与实战纪律」**展开：

| 示例目录 | 适用任务形态 | 团队角色 (`station.json` + `master`) | 核心协同特征 |
|---|---|---|---|
| [`dev-loop/`](./dev-loop/) | 涉及架构设计、代码实现与高正确性校验的研发任务（主 README 正文典型示例） | `master` + `planner` · `coder` · `coder-alt` · `reviewer` | **多向动态回环**：编码遇接口阻塞退回规划、评审抓出实现问题退回编码、抓出设计缺陷退回规划 |
| [`parallel-coders/`](./parallel-coders/) | 可拆分为多个正交子模块的中大型研发任务 | `master` + `planner` · `coder` · `coder-alt` · `reviewer` | **契约先行 + 双路并发 + 汇合把关**：先行冻结公共类型与正交文件集合，两路编码并发推进，汇合后统一审校接口对接 |
| [`research-writer/`](./research-writer/) | 需要与真实源码契约严丝合缝的技术文档、主控手册与示例编写 | `master` + `planner` · `writer` · `reviewer` | **事实基准提炼 + 专职主笔 + 只读事实审校**：消除长文编写中的参数幻觉、源码滞后与敏感路径泄露 |

---

## 示例一：`dev-loop` —— 规划 ⇄ 编码 ⇄ 交叉评审的有环研发工作站

> 配置文件：[`dev-loop/DESCRIPTION`](./dev-loop/DESCRIPTION) · [`dev-loop/STATION.md`](./dev-loop/STATION.md) · [`dev-loop/station.json`](./dev-loop/station.json) · [独立说明 (`dev-loop/README.md`)](./dev-loop/README.md)

### ① 任务需求决定团队拓扑：规划、实现与审查职责分离
在真实软件工程中，稍微复杂的功能迭代都面临两个客观规律：
- **计划在接触代码后会暴露新问题**：编码写到一半，往往会发现既有接口签名不够用或存在隐藏边界条件。如果规划与编码混在同一个单智能体会话里，模型很容易为了省事边写代码边悄悄降低设计标准。
- **写代码的人很难审出自己的思维盲区**：刚写完几百行代码的上下文已被实现细节占满，自我审查往往流于表面。

因此，`dev-loop` 将团队拆解为四个正交角色：**`master`（主控统筹与拍板）**、**`planner`（专职架构调研与维护 `PLAN.md`）**、**`coder` / `coder-alt`（按定稿专注实现生产代码，含异构并行/替补角色）** 与 **`reviewer`（纯只读独立挑刺）**。方案设计、代码落地与质量把关职责分明，任何一环发现新情况都能通过看板与同级 `cue` 或主控裁决精准路由。

### ② JaXon 核心机制支撑动态回环与零上下文搬运
- **无预画 DAG，天然承载多向回环**：当 `coder` 发现 `PLAN.md` 接口缺失时写看板停手退回 `planner`；当 `reviewer` 发现边界 Bug 时发 `cue` 或由主控退回 `coder`，发现方案硬伤时退回 `planner`；若只是细枝末节，`master` 可直接在看板拍板放行。
- **看板自动注入 + 成员内置三项协作本能**：每轮运行前，系统自动将 Station 规则、`<master_board>`、`<your_board>` 及三项不可变协作本能注入成员 `system`。成员开工首步先调用 `board_write` 写明目标与做法，需要同伴对齐时先写看板再主动发 `cue`（运行中即时 `steer` 切入、空闲时直接唤醒）；主控派单只需传目标（`prompt`）、引用（`refs`）、验收条件（`done_when`）及人类亲口要求（`user_mandates`）。
- **无席位平等会话与跨轮热缓存复用**：打回修订时，主控通过 `session_send` 直接复用原有的 `planner` 或 `coder` 会话，保留代码树记忆与提示缓存；需要同角色并行时直接多开 `session_start` 或用 `session_duplicate` 分叉上下文。

### ③ 角色身份与权限边界配置
- **`planner`（规划与定稿，`session_switch: "balanced"`）**：配置高推理等级（`thinking: "high"`）、文件读写工具与外部文档检索服务（`context7`）。其系统提示要求聚焦模块边界、接口契约与可验证验收条件，并在回环时通过 `board_read` 读取阻塞方看板来修订 `PLAN.md`。
- **`coder` / `coder-alt`（编码实现，`session_switch: "eager"`）**：开放全套读写与 `bash` 工具（用于执行 `tsc --noEmit` 等轻量类型检查），建议绑定代码实现与数理分析能力强的模型。其身份准则有一条核心硬约束：**对定稿 `PLAN.md` 保持严格只读**——一旦发现计划与真实代码冲突，严禁自作主张改计划或硬凑代码，必须写清看板停手。若同配置编码需要临时并行，可直接用 `session_start(agent="coder")` 多开平等会话；`coder-alt` 独立预设则用于绑定不同模型连接或不同配置（可通过 `agent_duplicate` 派生）。
- **`reviewer`（独立交叉评审，`session_switch: "strictly_eager"`）**：**在 `settings.json` 中仅保留 `["read", "grep", "find", "ls"]` 只读工具**，从权限底层杜绝评审员顺手改代码。其系统提示要求「抓大放小」，逐项给出「同意 / 不同意」，且对不同意项必须指明**文件路径 + 行号**以及**属于方案问题还是实现问题**，建议绑定与 `coder` 不同模型家族的强推理模型以形成交叉视角。

### ④ 落地步骤与实战纪律
- **在 `master` 看板锁定定稿路径**：`planner` 完成起草后，`master` 应在 `master` 看板明确写下定稿 `PLAN.md` 的路径（可附 `sha256`），作为后续 `coder` 实现与 `reviewer` 审校的共同基准。
- **设置回环熔断上限**：在 `STATION.md` 的「异常处理与回环准则」中明确规定**同一问题回环两轮仍未收敛即停手交人类拍板**，防止编码与评审在边缘问题上无限拉锯。
- **事件级检查点等待与按阶段拉长（首探 `20–30s` 如 `25s` → `60s → 120s → 240s`）**：主控调用 `session_read(session_id, after=cursor, wait_ms=25000)`（默认 `wait_until="checkpoint"`，单次上限 `240000` ms）首探；确认成员已更新看板且方向无误，或长步骤 `timeout` 返回且 `turn_progress.last_output_age_ms`（含 `thinking` 流式心跳）正常推进时，按阶段果断拉长 `wait_ms`（`60000 → 120000 → 240000` ms），依靠 `checkpoint` 事件在 `< 1 s` 内即时提前唤醒。

---

## 示例二：`parallel-coders` —— 正交模块双路并行编码与汇合评审工作站

> 配置文件：[`parallel-coders/DESCRIPTION`](./parallel-coders/DESCRIPTION) · [`parallel-coders/STATION.md`](./parallel-coders/STATION.md) · [`parallel-coders/station.json`](./parallel-coders/station.json) · [独立说明 (`parallel-coders/README.md`)](./parallel-coders/README.md)

### ① 任务需求决定团队拓扑：契约先行 + 双路正交并行 + 汇合把关
当一项研发任务包含两个可以同时推进的子模块（例如后端存储引擎与前端/CLI 调用层、或两个独立的业务子包）时，单人串行实现会让工期翻倍；但如果直接让两个编码会话无约束地同时改同一个仓库，立刻会引发两大问题：**双方同时修改同一个文件导致互相覆盖**，或者**各自假设了不同的跨模块函数签名导致汇合时编译报错**。

因此，`parallel-coders` 采用 **「1 规划锁契约 + 2 编码正交并行 + 1 评审汇合把关」** 的结构：
- 先由 **`planner`** 在 `PLAN.md` 中先行冻结跨模块共享的 TypeScript 类型定义与接口签名，并将任务切分为**文件集合完全不相交**的模块 A 与模块 B；
- 再由 **`coder`**（负责模块 A）与 **`coder-alt`**（负责模块 B）在各自划定的文件边界内同时开工；
- 最后由 **`reviewer`** 在两路均收尾后做汇合交叉评审，专门核验跨模块接口对接与边界条件。

### ② JaXon 核心机制支撑双路并发与实时互醒
- **非阻塞连派 + 快照与检查点等待分离**：在 JaXon 中，`session_start` 与 `session_send` 均为非阻塞立即返回。主控可在同一轮内连续派出 `coder` 和 `coder-alt`，随后通过 `session_list(station="parallel-coders")` 立即获取带 `activity_summary` 的全体快照，并对目标会话调用 `session_read(session_id, after=cursor, wait_ms=25000)`（默认 `wait_until="checkpoint"`、`watch_station=true`）监控——同站另一路成员写看板、发 `cue` 或完轮时均会触发 `station_event` 在 `< 1 s` 内提前唤醒主控。
- **同伴看板互读与 `cue` 直连**：`coder` 与 `coder-alt` 在各自看板上实时公布已实现的导出符号与类型检查状态，并通过 `cue` 直接提醒对方或唤醒 `reviewer` 对齐接口。
- **跨模块签名冲突的受控回环**：若其中一路在编码中途发现公共接口缺少必要字段，在自己看板写明阻塞并停手；主控等另一路当前轮次收尾后，派 `planner` 统一修订公共契约，再通过 `session_send` 通知两路会话同步适配。

### ③ 角色身份与权限边界配置
- **`planner`**：除常规架构规划外，身份指令强化了**「接口契约先行冻结」**与**「文件集合零交集拆分」**两项职责，确保产出可直接用于并行派单的分包方案。
- **`coder` 与 `coder-alt`**：若两路并行使用相同配置与连接，可直接对单个 `coder` 再次调用 `session_start` 多开平等会话并行；本示例显式设置 `coder` 与 `coder-alt` 两个独立角色，展示为两路模块绑定不同模型连接或各自独立看板的做法（`coder-alt` 可由 `agent_duplicate` 快速派生）。两者的核心纪律是**严守各自的文件边界，严禁越界修改对方负责的文件或擅自改动公共接口定义**。
- **`reviewer`**：纯只读工具集（`read, grep, find, ls`），身份指令聚焦于两路代码汇合后的**跨模块接口对接一致性、导出符号匹配度与整体 `tsc --noEmit` 闭合情况**；发现问题时明确标出归属模块 A、模块 B 还是公共契约。

### ④ 落地步骤与实战纪律
- **`master` 看板必须写清文件级边界**：主控定稿时，在 `master` 看板明确列出模块 A（交 `coder`）与模块 B（交 `coder-alt`）各自允许创建和修改的具体目录或文件清单。
- **公共类型文件先行落盘**：跨模块共用的 `types.ts` 或接口定义文件，应由 `planner` 在并发编码开始前先行落盘固定，避免两路同时写入同一文件。若两路都需要独立跑完整构建测试，可结合 `git worktree` 为两路会话分配各自独立的 `workspace` 目录。

---

## 示例三：`research-writer` —— 源码调研 → 技术主笔 → 事实与契约独立审校工作站

> 配置文件：[`research-writer/DESCRIPTION`](./research-writer/DESCRIPTION) · [`research-writer/STATION.md`](./research-writer/STATION.md) · [`research-writer/station.json`](./research-writer/station.json) · [独立说明 (`research-writer/README.md`)](./research-writer/README.md)

### ① 任务需求决定团队拓扑：调研定基准、主笔抓表达、审校卡事实
编写工程级技术文档（人类版 `README.md`、主控手册 `README.agent.md` 以及 `examples/` 实战配置）面临双重挑战：
- **表达张力与技术精度需同步保障**：面向人类的文档需要结构利落、快速呈现价值与上手路径，面向主控的技术手册需要高密度、零歧义；如果让同一个会话既翻几十个源码文件又写几千字长文，极易在改稿时记混工具参数、遗漏状态机分支。
- **脱敏红线零容错**：文档与示例中一旦残留开发者的本机绝对路径、私有连接 ID 或密钥前缀，直接发布就会造成信息泄露。

因此，`research-writer` 将团队设计为 **`master`（定受众与脱敏红线）+ `planner`（源码调研与契约提炼）+ `writer`（技术文档与示例主笔）+ `reviewer`（只读事实与脱敏审校）** 的三段式有环结构。

### ② JaXon 核心机制支撑异构协作与看板审校
- **按角色匹配契合的异构模型**：为 `writer` 绑定擅长结构化叙事与中英双语表达的模型（如 Gemini 或 Claude），同时为 `planner` 与 `reviewer` 绑定擅长代码检索与协议比对的模型。
- **看板交接与 `cue` 直连让审校有据可查**：`writer` 在收尾时将本轮新增/修订的文件清单与 SHA-256 写上 `<your_board>`，并直接调用 `cue(to=["reviewer"])` 唤醒审校；`reviewer` 读取 `writer` 看板后逐一比对 `src/ops/catalog.ts` 等真实源码与 JSON Schema，把核对结论（精确到文件与行号）写回评审看板。

### ③ 角色身份与权限边界配置
- **`planner`（源码调研与契约提炼）**：配备代码检索与读写工具，深入 `src/` 梳理工具签名、错误码、状态机流转与目录契约，在大纲或看板中固定客观事实基准，不改业务源码。
- **`writer`（技术文档与示例主笔）**：配备文件读写工具（`read, write, edit, grep, find, ls`），无需 `bash` 执行权限。人类文档结构利落，主控手册高密度、零歧义，所有配置严格遵守脱敏规范，**绝不修改 `src/` 业务代码**。
- **`reviewer`（事实与契约审校）**：纯只读工具集（`read, grep, find, ls`）。只抓文档与真实源码不一致的工具名/参数、违反 Schema 的示例、断裂的相对链接以及任何未脱敏的本机路径，逐项给出「同意 / 不同意」与行号。

### ④ 落地步骤与实战纪律
- **写清主笔的文件修改红线**：在 `STATION.md` 中明确规定 `writer` 只能修改文档与 `examples/` 目录，严禁触碰 `src/` 生产代码。
- **将脱敏检索定为硬性放行条件**：在 `STATION.md` 中明确要求对本机个人绝对路径、私有 `conn_` ID、真实密钥前缀等做扫描，一旦命中零容忍退回 `writer` 清理。

---

## 导入或创建上述 Station 的三种方式

Station 示例按需导入。请先确保名单引用的角色预设已创建（详见 [`examples/agents/`](../agents/)；其中 `coder-alt` 可通过 `agent_duplicate` 从 `coder` 复制生成，`writer` 可使用任意擅长写作的模型创建）。

### 方式一：问 Master 或问 JaXon，用一句自然语言自动装配（推荐）
在编码 CLI 中对 **Master** 说，或在 Web 控制台右下角点击 **Ask JaXon** 输入：
```text
请读取 /path/to/jaxon-agents/examples/stations/parallel-coders 下的 DESCRIPTION、STATION.md 和 station.json，帮我补齐所需角色预设并创建名为 parallel-coders 的 Station。
```

### 方式二：由主控 Agent 直接调用 `station_create`（或 `station_duplicate`）
```json
{
  "name": "parallel-coders",
  "description": "正交模块双路并行编码与汇合交叉评审工作站",
  "agents": ["planner", "coder", "coder-alt", "reviewer"],
  "station_md": "...(读取 examples/stations/parallel-coders/STATION.md 内容)..."
}
```

### 方式三：在 Web 控制台可视化创建
运行 `node dist/index.js console` 打开控制台，进入 **Stations（协作站）** 页面，点击新建并填入 `DESCRIPTION`、勾选成员名单、粘贴 `STATION.md` 保存即可。
