# `parallel-coders` 协作站示例：正交模块双路并行编码与汇合交叉评审

> 所属分类：[`examples/stations/`](../README.md) · 同目录文件：[`DESCRIPTION`](./DESCRIPTION) · [`STATION.md`](./STATION.md) · [`station.json`](./station.json)

---

## ① 任务需求决定团队拓扑：契约先行 + 双路正交并行 + 汇合把关

当一项研发需求可以被拆解为两个正交子模块（例如存储引擎模块 A 与传输协议模块 B、或两个独立的特性子包）时，单人串行编码会拖慢整体交付节奏；但如果直接让两名编码员毫无约束地同时修改同一个代码库，极易出现两类工程事故：
1. **文件踩踏与覆盖**：两人同时编辑同一个公共文件，后写入者覆盖先写入者的改动；
2. **跨模块接口失配**：两人各自假设了对方的导出函数名或参数结构，汇合时类型检查全线报错。

因此，`parallel-coders` 将团队结构设计为 **`master`（并行切分与汇合统筹）+ `planner`（接口契约冻结与正交分包）+ `coder`（模块 A 编码）+ `coder-alt`（模块 B 编码）+ `reviewer`（汇合交叉评审）**：先用 1 名规划员锁死共享契约与不相交的文件边界，再让 2 名编码员零冲突并行推进，最后由 1 名独立评审员在汇合点统一把关接口对接。

---

## ② JaXon 核心机制支撑双路并发与实时互醒

- **非阻塞并发派单 + 快照与检查点等待分离**：JaXon 的 `session_start` 与 `session_send` 均为非阻塞调用。主控发出 `coder`（模块 A）后无需等待，可立即发出 `coder-alt`（模块 B），随后通过 `session_list(station="parallel-coders")` 立即读取带 `activity_summary` 的全体成员状态快照，并对目标会话调用 `session_read(session_id, after=cursor, wait_ms=25000)`（默认 `wait_until="checkpoint"`、`watch_station=true`）首探、方向确认后按阶段拉长 `wait_ms`（`60000 → 120000 → 240000` ms），且同站另一路完轮或写看板发 `cue` 时 `< 1 s` 内以 `station_event` 提前唤醒主控。
- **跨成员看板互读与 `cue` 直连**：`coder` 与 `coder-alt` 开工首步先更新各自看板写明做法，收尾时记录已实现的导出符号、改动文件列表与 `tsc --noEmit` 结果，并通过 `cue` 直接提醒同事对齐；`reviewer` 在汇合阶段读取两块看板即可掌握双路实现全貌。
- **公共契约变更时的受控回环**：若任一路编码发现公共接口不足以支撑实现，按规则立即写看板停手；主控等另一路当前轮次自然收尾后，派 `planner` 统一修订公共类型并在 `master` 看板更新定稿，再通过 `session_send` 让两路原会话同步适配。

---

## ③ 角色身份与权限边界配置

| 角色名称 | 对应预设参考 | 工具权限配置 | 身份设计与边界理由 |
|---|---|---|---|
| **`planner`** | [`examples/agents/planner/`](../../agents/planner/) | 全读写 + `context7` MCP，`thinking: "high"` | 在 `PLAN.md` 中先行冻结跨模块共享的 TypeScript 类型与接口签名，并将任务拆分为**文件集合完全不相交**的模块 A 与模块 B。 |
| **`coder`** | [`examples/agents/coder/`](../../agents/coder/) | 全读写 + `bash` + `context7` MCP | 专职负责模块 A。严格限制在模块 A 的文件边界内实现代码，**严禁触碰模块 B 的文件或擅自修改 `PLAN.md` / 公共接口**。 |
| **`coder-alt`** | 绑定另一模型连接或不同配置的第二编码预设（可由 `coder` 经 `agent_duplicate` 派生；若仅需同配置并行也可直接对 `coder` 多开 `session_start`） | 全读写 + `bash` + `context7` MCP | 专职负责模块 B。与 `coder` 对称隔离，若发现公共接口签名需调整，必须在自己看板写明硬阻塞并停手交主控裁决。 |
| **`reviewer`** | [`examples/agents/reviewer/`](../../agents/reviewer/) | **纯只读**（`read, grep, find, ls`） | 待两路编码均完成后介入，结合 `PLAN.md` 与两块编码看板，重点核查**跨模块接口对接一致性**与边界条件，按问题归属精准标明退回哪一路。 |

---

## ④ 落地步骤与实战纪律

1. **正交边界必须精确到文件路径或目录**：`master` 在 `master` 看板定稿时，必须明确写出模块 A 与模块 B 各自允许修改的目录或文件集合（例如模块 A 仅限 `src/store/**`，模块 B 仅限 `src/transport/**`），绝不能只写含糊的功能描述。
2. **连派两路后再进入检查点等待**：主控在调用 `session_start(agent="coder")` 后先紧接着启动 `coder-alt`，待两路均已在后台并行运行后，再用 `session_list` 查看全体状态快照并对目标会话调用 `session_read(after=cursor, wait_ms)` 依次回收结果。
3. **共享类型先行落盘或使用独立 `git worktree`**：跨模块共享的 `types.ts` 应在并发编码前由 `planner` 先行固定；若两路编码在推进过程中都需要独立执行全量构建验证，主控可为两路会话分别指定不同的 `git worktree` 路径作为 `workspace`，待两路完成后再合并交 `reviewer` 汇合审查。
