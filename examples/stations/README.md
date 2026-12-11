# Station 协作站示例详解 (Stations)

在 **JaXon Agents** 中，一座**协作站（Station）**就是一个按任务组建的 AI 团队，由三部分组成：  
**单行简介 `DESCRIPTION` + 全体共享的协作规则 `STATION.md` + 成员名单 `station.json`**。

运行过程中，系统每轮都会把协作规则、`<master_board>` 主控看板和 `<your_board>` 成员看板自动注入上下文，并内置三项协作习惯：  
**① 开工先写自己的看板** · **② 先写看板再发 `cue` 提醒同事** · **③ 职责内发现主控判断有误时直接在看板指出**。

本目录提供 **3 个典型协作站模板**：

| 示例目录 | 适用场景 | 团队成员 | 核心协同特点 |
|---|---|---|---|
| [`dev-loop/`](./dev-loop/) | 含设计、实现、隔离测试与独立评审的研发任务 | `master` + `planner` · `coder` · `coder-alt` · `tester` · `reviewer` | **多向动态回环**：编码卡壳退回规划、测试/评审问题按归属退回编码或规划 |
| [`parallel-coders/`](./parallel-coders/) | 可拆分为互不干扰子模块的研发任务 | `master` + `planner` · `coder` · `coder-alt` · `reviewer` | **契约先行 + 双路并行 + 汇合把关**：先锁接口与文件边界，再双路并发 |
| [`research-writer/`](./research-writer/) | 需严格对齐源码事实的技术文档任务 | `master` + `planner` · `writer` · `reviewer` | **调研定基准 + 专职主笔 + 只读核对**：消除参数幻觉与脱敏遗漏 |

---

## 示例一：`dev-loop` —— 规划 ⇄ 编码 ⇄ 测试 ⇄ 交叉评审的有环研发站

> 配置文件：[`dev-loop/DESCRIPTION`](./dev-loop/DESCRIPTION) · [`dev-loop/STATION.md`](./dev-loop/STATION.md) · [`dev-loop/station.json`](./dev-loop/station.json) · [独立说明](./dev-loop/README.md)

### ① 为什么要这样分工
- **防编码中途改坏计划**：单会话既做计划又写代码，遇阻时容易悄悄降低标准。拆开后，`planner` 管方案，`coder` 对定稿方案严格只读。
- **编码与测试分离，防自测自锁**：`coder` 专注写生产代码并跑通类型检查，不同时编写验收测试；由 `tester` 对生产代码只读并在隔离环境执行实测验收。
- **防自己审自己的盲区**：写完代码的上下文已被实现细节占满。换用纯只读且不同模型家族的 `reviewer` 独立挑刺，才更容易抓出边界漏洞。

### ② JaXon 怎样支撑运转
- **按进展动态返工**：`coder` 发现接口缺口写看板停手退回 `planner`；`tester` 在隔离环境跑出失败按归属退回 `coder` 或 `planner`；`reviewer` 标出「实现问题」退回 `coder`、「方案问题」退回 `planner`，细枝末节由 `master` 直接拍板放行。
- **派单只给目标 + 人类指令直达**：主控只下达期望目标、必要可观察条件与引用。你在聊天里亲口指定的字句或命令会原样直达角色执行，也可在控制台聊天框直接 `steer` 引导。
- **跨轮复用热缓存**：返工时用 `session_send` 复用原有会话，保留代码记忆与提示缓存。同角色并行可直接多开 `session_start` 或分叉 `session_duplicate`。

### ③ 角色配置要点
- **`planner`**（`session_switch: "balanced"`）：高思考预算 + 文件读写 + `context7` 文档检索；回环时用 `board_read` 读取同事看板修订 `PLAN.md`。
- **`coder` / `coder-alt`**（`session_switch: "eager"`）：全读写 + `bash`（跑 `tsc --noEmit` 等轻量检查，不兼任验收测试），**对定稿 `PLAN.md` 严格只读**。
- **`tester`**（`session_switch: "eager"`）：**对生产代码与 `PLAN.md` 严格只读**，在指定隔离环境编写并运行功能/回归测试，将实测结果写回看板。
- **`reviewer`**（`session_switch: "strictly_eager"`）：**只保留 `["read", "grep", "find", "ls"]` 纯只读工具**，结合计划与 `coder` / `tester` 看板逐项给出「同意 / 不同意 + 文件:行号 + 方案/实现归类」。

### ④ 落地纪律
- `master` 在 `master` 看板锁定定稿 `PLAN.md` 路径；
- 同一问题**最多回环两轮**，仍未收敛即停手交人类拍板；
- 派单后主控先短等 20–30 秒首探，确认方向后逐步拉长单次等待（详细等待策略见 [`README.agent.md` `§6`](../../README.agent.md)）。

---

## 示例二：`parallel-coders` —— 正交模块双路并行编码与汇合评审

> 配置文件：[`parallel-coders/DESCRIPTION`](./parallel-coders/DESCRIPTION) · [`parallel-coders/STATION.md`](./parallel-coders/STATION.md) · [`parallel-coders/station.json`](./parallel-coders/station.json) · [独立说明](./parallel-coders/README.md)

### ① 为什么要这样分工
两个子模块如果让两名编码员无约束地同时改一个仓库，极易互相覆盖文件或写出不匹配的跨模块签名。采用 **「1 规划锁契约 + 2 编码正交并行 + 1 评审汇合把关」**，就能在开工前划清边界。

### ② JaXon 怎样支撑运转
- **并发连派 + 同站异动互醒**：`session_start` 与 `session_send` 立即返回，主控可连派 `coder` 和 `coder-alt` 同时干活。随后用 `session_list` 看全貌、`session_read` 等检查点，另一路一有关键进展主控就会被立即唤醒。
- **看板公布导出契约**：两路收尾时在各自看板写明导出符号与类型检查结果。若公共接口不足，写看板停手交 `planner` 统一修订后再同步适配。

### ③ 角色配置要点
- **`planner`**：在 `PLAN.md` 先行冻结跨模块公共类型，并将任务切分为**文件集合完全不相交**的模块 A 与模块 B。
- **`coder` 与 `coder-alt`**：严守各自文件边界；同配置并行可直接对 `coder` 多开 `session_start`，独立 `coder-alt` 便于绑定不同模型连接。
- **`reviewer`**：纯只读工具集，专门核对两路汇合后的跨模块接口对接一致性。

### ④ 落地纪律
- `master` 看板必须明确写出模块 A 与模块 B 各自允许修改的目录或文件清单；
- 公共类型文件应在并发编码前先行落盘固定；若两路都需独立执行全量构建，可为两路会话分别传入独立的 `git worktree` 作为工作区。

---

## 示例三：`research-writer` —— 调研定基准 → 技术主笔 → 只读事实审校

> 配置文件：[`research-writer/DESCRIPTION`](./research-writer/DESCRIPTION) · [`research-writer/STATION.md`](./research-writer/STATION.md) · [`research-writer/station.json`](./research-writer/station.json) · [独立说明](./research-writer/README.md)

### ① 为什么要这样分工
让同一个会话一边翻几十个源码文件、一边写长篇文档，极易出现参数幻觉、漏掉状态机分支或混入未脱敏的本机路径。拆分为 **`planner` 调研定基准 + `writer` 文档主笔 + `reviewer` 纯只读核对**，可读性与准确性才能兼顾。

### ② JaXon 怎样支撑运转
- **按专长混编模型**：`writer` 可选用结构表达与双语叙事强的模型，`planner` 与 `reviewer` 选用代码检索与契约比对强的模型。`writer` 属于按需创建的自定义角色，可直接用任意擅长写作的模型新建，不强求预先放在 `examples/agents/` 中。
- **看板交接 + `cue` 直连审校**：`writer` 完稿后在看板写明改动清单，直接发 `cue` 唤醒 `reviewer`。`reviewer` 对照目标项目源码与脱敏规则逐项核查后写回结论。

### ③ 角色配置要点
- **`planner`**：深入目标项目的源码（如接口、Schema 与状态机定义）梳理客观基准并写上看板，不改业务源码。
- **`writer`**：配备文件读写工具，无需 `bash`，只改文档与示例目录，严禁触碰业务源码。
- **`reviewer`**：纯只读工具集，只核查工具名、参数、相对链接与脱敏红线，按行号给出「同意 / 不同意」。

### ④ 落地纪律
- 在 `STATION.md` 写明 `writer` 的文件修改白名单（严禁修改业务源码）；
- 将本机个人路径、私有连接 ID 与密钥前缀设为零容忍项，审校扫描通过方可放行。

---

## 导入或创建 Station 的三种方式

Station 示例按需导入。请先确保成员名单引用的角色预设已创建（详见 [`examples/agents/`](../agents/)；`coder-alt` 可从 `coder` 克隆，`writer` 可用任意擅长写作的模型创建）。

### 方式一：问你的Agent应用或问 JaXon，用一句话自动装配（推荐）
直接对 **你的Agent应用（Master）** 说，或在 Web 控制台打开 **Ask JaXon** 输入：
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
