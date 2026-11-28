# Station 协作站示例详解 (Stations)

在 **JaXon Agents** 中，一座协作站（Station）由三部分组成：**一句单行简介（`DESCRIPTION`）+ 主控与全体成员共享的自然语言协作规则（`STATION.md`）+ 极简成员名单（`station.json`）**，辅以运行时每轮自动注入 `system` 的 **Markdown 看板（Boards）**。

本目录提供 3 个最具代表性的协作站模板。每个模板均按**「① 为什么任务需求对应这样的团队结构 → ② 为什么用 JaXon 能良好实现 → ③ 为什么每个成员是这样设计的身份与配置 → ④ 具体怎么设计、有什么值得注意」**展开：

| 示例目录 | 适用任务形态 | 团队编制 (`station.json` + `master`) | 核心协同特征 |
|---|---|---|---|
| [`dev-loop/`](./dev-loop/) | 涉及架构设计、代码实现与高正确性校验的研发任务 | `master` + `planner` · `coder` · `coder-alt` · `reviewer` | **多向动态回环**：编码遇接口阻塞退回规划、评审抓出实现问题退回编码、抓出设计缺陷退回规划 |
| [`parallel-coders/`](./parallel-coders/) | 可拆分为多个正交子模块的中大型研发任务 | `master` + `planner` · `coder` · `coder-alt` · `reviewer` | **契约先行 + 双路并发 + 汇合把关**：先行冻结公共类型与正交文件集合，两路编码并发推进，汇合后统一审校接口对接 |
| [`research-writer/`](./research-writer/) | 需要与真实源码契约严丝合缝的技术文档、Manual for Master Agents 与示例编写 | `master` + `planner` · `writer` · `reviewer` | **事实基准提炼 + 专职主笔 + 只读事实审校**：消除长文编写中的参数幻觉、源码滞后与敏感路径泄露 |

---

## 示例一：`dev-loop` —— 规划 ⇄ 编码 ⇄ 交叉评审的有环研发工作站

> 配置文件：[`dev-loop/DESCRIPTION`](./dev-loop/DESCRIPTION) · [`dev-loop/STATION.md`](./dev-loop/STATION.md) · [`dev-loop/station.json`](./dev-loop/station.json) · [独立说明 (`dev-loop/README.md`)](./dev-loop/README.md)

### ① 为什么这个任务需求对应的团队结构是这样？
在真实软件工程中，稍微复杂的功能迭代都面临两个客观规律：
- **计划在接触代码后会暴露新问题**：编码写到一半，往往会发现既有接口签名不够用或存在隐藏边界条件。如果规划与编码混在同一个单智能体会话里，模型很容易为了省事边写代码边悄悄妥协设计标准。
- **写代码的人很难审出自己的思维盲区**：刚写完几百行代码的上下文已被实现细节占满，自我审查往往流于表面。

因此，`dev-loop` 将团队拆解为四个正交席位：**`master`（主控统筹与拍板）**、**`planner`（专职架构调研与维护 `PLAN.md`）**、**`coder` / `coder-alt`（按定稿专注实现生产代码，含并行/替补席位）** 与 **`reviewer`（纯只读独立挑刺）**。方案设计、代码落地与质量把关职责分明，任何一环发现新情况都能由主控精准路由到对应角色处理。

### ② 为什么用 JaXon 能良好实现？
- **不设静态 DAG，天然承载多向回环**：当 `coder` 发现 `PLAN.md` 接口缺失时需退回 `planner`；当 `reviewer` 发现边界 Bug 时需退回 `coder`，发现方案硬伤时则需退回 `planner`；若只是无伤大雅的风格分歧，`master` 可直接在看板拍板放行。JaXon 不要求预先画死条件分支，而是由 `master` 根据看板上的新认识实时裁决下一跳。
- **看板自动注入，彻底省去上下文搬运**：每轮运行前，系统自动将 Station 规则、`<master_board>` 和成员自己的 `<your_board>` 注入 `system`。主控派单时只需传一句目标与看板引用，无需把几百行计划或评审意见复制粘贴进提示词。
- **持久会话跨轮复用，保留完整现场与缓存**：打回修订时，主控通过 `session_send` 直接唤醒原有的 `planner` 或 `coder` 会话。成员此前读过的代码树和上下文记忆依然在场，既避免重复扫盘，又最大化命中提示缓存（Prompt Cache）。

### ③ 为什么每个成员是这样设计的身份与配置？
- **`planner`（规划与定稿）**：配置高推理等级（`thinking: "high"`）、文件读写工具与外部文档检索服务（`context7`）。其系统提示要求聚焦模块边界、接口契约与可验证验收条件，并在回环时通过 `board_read` 读取阻塞方看板来修订 `PLAN.md`。
- **`coder` / `coder-alt`（编码实现）**：开放全套读写与 `bash` 工具（用于执行 `tsc --noEmit` 等轻量类型检查），建议绑定代码实现与数理分析能力强的模型。其身份准则有一条核心硬约束：**对定稿 `PLAN.md` 保持严格只读**——一旦发现计划与真实代码冲突，严禁自作主张改计划或硬凑代码，必须写清看板停手交回主控。若同配置编码需要临时并行，可直接用 `session_start(agent="coder", seat="none")` 开独立会话；`coder-alt` 独立预设则用于需要绑定不同模型连接或不同配置的场景（可通过 `agent_duplicate` 派生）。
- **`reviewer`（独立交叉评审）**：**在 `settings.json` 中仅保留 `["read", "grep", "find", "ls"]` 只读工具**，从权限底层杜绝评审员顺手改代码。其系统提示要求「抓大放小」，逐项给出「同意 / 不同意」，且对不同意项必须指明**文件路径 + 行号**以及**属于方案问题还是实现问题**，建议绑定与 `coder` 不同模型家族的强推理模型以形成真正的交叉视角。

### ④ 具体怎么设计、有什么值得注意？
- **在 `master` 看板锁定定稿路径**：`planner` 完成起草后，`master` 应在 `master` 看板明确写下定稿 `PLAN.md` 的路径（可附 `sha256`），作为后续 `coder` 实现与 `reviewer` 审校的唯一共同基准。
- **设置回环熔断上限**：在 `STATION.md` 的「异常处理与回环准则」中明确规定**同一问题回环两轮仍未收敛即停手交人类拍板**，防止编码与评审在边缘问题上无限拉锯。
- **遵循自然等待直觉**：主控调用 `session_read(wait_ms)` 等待时，只要看到 `turn_progress` 显示成员仍在密集调用 `read / edit / bash`，下一次等待应果断拉长（如 `60s → 120s → 240s`），不要因轮询过短而空耗回合；且记住成员中途调用 `board_write` 记录阶段进展不等于轮次收尾。

---

## 示例二：`parallel-coders` —— 正交模块双路并行编码与汇合评审工作站

> 配置文件：[`parallel-coders/DESCRIPTION`](./parallel-coders/DESCRIPTION) · [`parallel-coders/STATION.md`](./parallel-coders/STATION.md) · [`parallel-coders/station.json`](./parallel-coders/station.json) · [独立说明 (`parallel-coders/README.md`)](./parallel-coders/README.md)

### ① 为什么这个任务需求对应的团队结构是这样？
当一项研发任务包含两个可以同时推进的子模块（例如后端存储引擎与前端/CLI 调用层、或两个独立的业务子包）时，单人串行实现会让工期翻倍；但如果直接让两个编码 Agent 无约束地同时改同一个仓库，立刻会引发两大灾难：**双方同时修改同一个文件导致互相覆盖**，或者**各自脑补了不同的跨模块函数签名导致汇合时编译报错**。

因此，`parallel-coders` 采用 **「1 规划锁契约 + 2 编码正交并行 + 1 评审汇合把关」** 的团队结构：
- 先由 **`planner`** 在 `PLAN.md` 中先行冻结跨模块共享的 TypeScript 类型定义与接口签名，并将任务切分为**文件集合完全不相交**的模块 A 与模块 B；
- 再由 **`coder`**（负责模块 A）与 **`coder-alt`**（负责模块 B）在各自划定的文件边界内同时开工；
- 最后由 **`reviewer`** 在两路均收尾后做汇合交叉评审，专门核验跨模块接口对接与边界条件。

### ② 为什么用 JaXon 能良好实现？
- **非阻塞连派 + 站级等待（`session_list(station, wait_ms)`）**：在 JaXon 中，`session_start` 与 `session_send` 都是非阻塞立即返回的。主控可以在同一轮内连续派出 `coder` 和 `coder-alt`，随后调用一次 `session_list(station="parallel-coders", wait_ms=120000)` 阻塞等待最先完成的一方返回，实现真正的双路并发调度。
- **同伴看板互读与契约对齐**：`coder` 与 `coder-alt` 在各自看板上实时公布已实现的导出符号与类型检查状态，双方可随时通过 `board_read` 查看对方看板；`reviewer` 开工前读取两块编码看板即可精准定位两侧改动范围。
- **跨模块签名冲突的受控回环**：若其中一路在编码中途发现公共接口缺少必要字段，只需在自己看板写明阻塞并停手；主控等另一路当前轮次自然收尾后，派 `planner` 统一修订公共契约，再通过 `session_send` 通知两路会话同步适配，全程秩序井然。

### ③ 为什么每个成员是这样设计的身份与配置？
- **`planner`**：除常规架构规划外，身份指令特别强化了**「接口契约先行冻结」**与**「文件集合零交集拆分」**两项职责，确保产出可直接用于并行派单的分包方案。
- **`coder` 与 `coder-alt`**：若两路并行使用完全相同的配置与连接，实际上可直接对单个 `coder` 调用 `session_start(seat="none")` 开独立会话并行；本示例显式设置 `coder` 与 `coder-alt` 两个独立席位，展示了为两路模块绑定不同模型连接、不同配置或各自独立看板的做法（`coder-alt` 可由 `agent_duplicate` 快速派生并覆盖配置）。两者的核心纪律是**严守各自的文件边界，严禁越界修改对方负责的文件或擅自改动公共接口定义**。
- **`reviewer`**：只读工具集（`read, grep, find, ls`），身份指令聚焦于两路代码汇合后的**跨模块接口对接一致性、导出符号匹配度与整体 `tsc --noEmit` 闭合情况**；发现问题时明确标出归属模块 A、模块 B 还是公共契约，便于主控精准派回对应成员。

### ④ 具体怎么设计、有什么值得注意？
- **`master` 看板必须写清文件级边界**：主控定稿时，必须在 `master` 看板明确列出模块 A（交 `coder`）与模块 B（交 `coder-alt`）各自允许创建和修改的具体目录或文件清单，杜绝模糊地带。
- **公共类型文件先行落盘**：跨模块共用的 `types.ts` 或接口定义文件，应由 `planner`（或主控指定的唯一一方）在并发编码开始前先行落盘固定，避免两路同时写入同一文件。若两路都需要独立跑完整构建测试，可结合 `git worktree` 为两路会话分配各自独立的 `workspace` 目录。
- **严禁派出第一路后立刻单会话阻塞等待**：主控切忌在 `session_start(agent="coder")` 后立刻调 `session_read(session_id=coder)` 死等——那会把并行退化成串行；务必先连派两路，再用 `session_list(station="parallel-coders", wait_ms=...)` 统一回收。

---

## 示例三：`research-writer` —— 源码调研 → 技术主笔 → 事实与契约独立审校工作站

> 配置文件：[`research-writer/DESCRIPTION`](./research-writer/DESCRIPTION) · [`research-writer/STATION.md`](./research-writer/STATION.md) · [`research-writer/station.json`](./research-writer/station.json) · [独立说明 (`research-writer/README.md`)](./research-writer/README.md)

### ① 为什么这个任务需求对应的团队结构是这样？
编写工程级技术文档（人类版 `README.md`、Manual for Master Agents（`README.agent.md`）以及 `examples/` 实战配置）面临双重挑战：
- **表达张力与技术精度难以兼顾**：面向人类的文档需要结构利落、一针见血，面向主控的 Manual for Master Agents 需要高密度、零歧义；但如果让同一个会话既翻几十个源码文件又写几千字长文，模型极易在后期改稿时记混工具参数、遗漏状态机分支，甚至脑补源码里不存在的配置项。
- **脱敏红线容不得半点疏忽**：文档与示例中一旦残留开发者的本机绝对路径、私有连接 ID 或密钥前缀，直接发布就会造成信息泄露。

因此，`research-writer` 将团队设计为 **`master`（定受众与脱敏红线）+ `planner`（源码调研与契约提炼）+ `writer`（技术文档与示例主笔）+ `reviewer`（只读事实与脱敏审校）** 的三段式有环结构：调研定基准、主笔抓表达、审校卡事实。

### ② 为什么用 JaXon 能良好实现？
- **按角色匹配最契合的异构模型**：在 JaXon 中，你可以为 `writer` 绑定擅长结构化叙事与中英双语表达的模型（如 Gemini 或 Claude），同时为 `planner` 与 `reviewer` 绑定擅长代码检索与协议比对的模型，各司其职。
- **看板交接让审校有据可查**：`writer` 在收尾时将本轮新增/修订的文件清单与核心改动写上 `<your_board>`；`reviewer` 开工前只需调一次 `board_read(owner="writer")`，就能拿着清单逐一比对 `src/ops/catalog.ts` 等真实源码与 JSON Schema，把发现的偏差（精确到文件与行号）写回评审看板。

### ③ 为什么每个成员是这样设计的身份与配置？
- **`planner`（源码调研与契约提炼）**：配备代码检索与读写工具，负责深入 `src/` 梳理工具签名、错误码、状态机流转与目录契约，在大纲或看板中固定客观事实基准，不改业务源码。
- **`writer`（技术文档与示例主笔）**：配备文件读写工具（`read, write, edit, grep, find, ls`），不需要 `bash` 执行权限。系统提示明确要求：人类文档结构利落、30 秒看懂核心价值与上手路径；Manual for Master Agents 高密度、契约与边界完整；所有配置严格遵守脱敏规范，且**绝对不修改 `src/` 业务代码**。
- **`reviewer`（事实与契约审校）**：纯只读工具集（`read, grep, find, ls`）。系统提示要求其扮演冷酷的“事实核查员”——只抓文档与真实源码不一致的工具名/参数、违反 `station.json` / `models.json` Schema 的示例、断裂的相对链接以及任何未脱敏的本机路径，逐项给出「同意 / 不同意」与行号。

### ④ 具体怎么设计、有什么值得注意？
- **写清主笔的文件修改红线**：在 `STATION.md` 中明确规定 `writer` 只能修改文档与 `examples/` 目录，严禁触碰 `src/` 生产代码，实现文档迭代与代码生产的物理隔离。
- **将脱敏检索定为硬性放行条件**：在 `STATION.md` 的「异常处理与回环准则」和「放行与停手条件」中，明确要求对本机个人绝对路径、私有 `conn_` ID、真实密钥前缀等做扫描，一旦命中零容忍退回 `writer` 清理。

---

## 如何导入或创建上述 Station

Station 示例按需导入。请先确保名单引用的角色预设已创建（详见 [`examples/agents/`](../agents/)；其中 `coder-alt` 可通过 `agent_duplicate` 从 `coder` 复制生成，`writer` 可使用任意擅长写作的模型创建）。

### 方式一：通过自然语言委托内置管家 `ask_jaxon`（推荐）
```json
{
  "text": "请读取 /path/to/jaxon-agents/examples/stations/parallel-coders 下的 DESCRIPTION、STATION.md 和 station.json，帮我补齐所需角色预设并创建名为 parallel-coders 的 Station。"
}
```

### 方式二：由主控 Agent 直接调用 `station_create`
```json
{
  "name": "parallel-coders",
  "description": "正交模块双路并行编码与汇合交叉评审工作站",
  "agents": ["planner", "coder", "coder-alt", "reviewer"],
  "station_md": "...(读取 examples/stations/parallel-coders/STATION.md 内容)..."
}
```

### 方式三：在 Web 控制台创建
运行 `node dist/index.js console` 打开控制台，进入 **Stations（协作站）** 页面，点击新建并填入 `DESCRIPTION`、勾选成员名单、粘贴 `STATION.md` 保存即可。
