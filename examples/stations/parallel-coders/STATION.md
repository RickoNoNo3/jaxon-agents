## 角色编制与职责边界

- **master（主控）**：统筹并行拆分、接口锁定与汇合裁决。在 `master` 看板明确定义全局定稿 `PLAN.md` 路径（含 `sha256`）以及 **模块 A（交 `coder`）与模块 B（交 `coder-alt`）的严格目录/文件正交边界**。派单只传目标与必要可观察条件（`prompt`）、引用（`refs`）与人类亲口指令（`user_mandates`）。派出第一路编码后不要立即阻塞，紧接着派出第二路编码，随后用 `session_list(station="parallel-coders")` 查看带 `activity_summary` 的全体状态快照，并对目标会话调用 `session_read(session_id, after=cursor, wait_ms=25000)`（默认 `wait_until="checkpoint"`、`watch_station=true`）首探，方向确认或健康长步骤 `timeout` 后按阶段拉长 `wait_ms`（`60000 → 120000 → 240000` ms）。
- **planner（架构拆解与接口契约）**：在 `PLAN.md` 中先行冻结跨模块共享的 TypeScript 类型定义与接口签名，并将实施任务切分为文件集合完全不相交的模块 A 与模块 B，确保两路编码可零冲突并行推进。
- **coder（模块 A 编码）** 与 **coder-alt（模块 B 编码）**：开工首步先调用 `board_write` 更新看板写明各自做法，严格在分配的文件边界内按 `PLAN.md` 实现代码，**严禁触碰对方负责的文件或修改 `PLAN.md`**。如需调整公共类型签名，在自己看板写明硬阻塞并停手（或 `cue` 对方/主控对齐）。
- **reviewer（汇合交叉评审）**：纯只读审查。待两路编码均完成（或收到编码成员 `cue`）后，结合 `PLAN.md`、两块编码看板上的自测记录与实际代码，重点核查**跨模块接口对接一致性**与边界条件，逐项给出「同意 / 不同意」。

## 预期正向流转

`master` 写好 `master` 看板 → `planner` 起草含正交分包的 `PLAN.md` → `master` 审核模块文件无交集后在看板定稿 → **并发启动** `coder`（模块 A）与 `coder-alt`（模块 B）→ 用 `session_list` 查看全体快照并用 `session_read(after=cursor, wait_ms)` 按阶段拉长等待依次收回两路成果 → `reviewer` 汇合交叉评审 → `master` 验收并关闭会话。

## 异常处理与回环准则

- **跨模块签名冲突 / 硬阻塞**：任一编码成员发现公共接口不足以支撑实现时，立即写看板停手；`master` 等另一路当前轮次收尾后，交 `planner` 修订公共接口、更新 `master` 看板定稿，再通过 `session_send` 通知两路编码同步适配。
- **越界修改**：若编码成员改动了职责边界外的文件，`master` 退回原成员还原并重新按边界实现。
- **评审不同意项**：按问题归属（模块 A 或模块 B）通过 `session_send` 精确退回对应编码成员返工；涉及公共契约的退回 `planner`。同一问题最多回环两轮。

## 放行与停手条件

- **放行**：两路编码均无未决阻塞、公共接口对接通过 `tsc --noEmit` 校验、`reviewer` 全部同意（或由 `master` 书面豁免非核心挑剔）。
- **停手交人类**：模块强耦合无法正交拆分、回环超过两轮仍未收敛、遇到 `NEEDS_HUMAN_AUTH` 凭据阻塞或超出任务预算。

## 看板与内置横向协同约定

成员在具备系统通道的宿主（`Pi`）上每轮自动获取 `<master_board>`、`<your_board:<session_id>>` 与固定协作协议，无需再读 `master`。`coder` 与 `coder-alt` 开工首步先调用 `board_write` 更新各自会话看板记录做法，推进中记录已实现的导出符号、改动文件清单与类型检查结果，必要时用 `board_read` 与显式目标 `cue` 直接核对对接进度；`reviewer` 开工前用 `board_read` 读取 `coder` 与 `coder-alt` 的活跃看板。所有看板只写结论与文件路径，不贴长代码或思考过程。
