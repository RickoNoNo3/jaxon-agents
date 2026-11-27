# Station 协作站拓扑示例 (Stations)

在 **JaXon Agents** 中，Station 不是死板的 DAG 状态机或硬编码工作流引擎，而是 **“主控与全体成员共享的自然语言协作规则 (`STATION.md`) + 极简成员名单 (`station.json`) + 按 Agent 分块的实时看板 (Boards)”**。

- **为什么拒绝 DAG？** 真实研发流程必然有环（编码遇阻塞退回规划、评审抓出实现 Bug 退回编码、抓出设计硬伤退回规划），且下一步走哪条分支取决于模型当轮产出的具体内容。所有状态转移只由主控 Agent 结合看板结论动态裁决。
- **严格 Schema 约束**：`station.json` 只允许 `{ "agents": ["..."] }`，包含任何未知字段（如 `edges`、`transitions`、`when`、`steps`）都会被 `STATION_INVALID` 拒绝。
- **推荐五节结构**：`STATION.md` 建议包含「角色编制与职责边界」「预期正向流转」「异常处理与回环准则」「放行与停手条件」「看板约定」五节（缺失时返回 `lint.missing_sections` 提示）。

---

## 拓扑示例一览

| 目录 | 名称 | 角色编制 | 核心场景 |
|---|---|---|---|
| [`dev-loop/`](./dev-loop/) | `dev-loop` | `planner` · `coder` · `coder-alt` · `reviewer` | **标准有环研发闭环**：规划定稿 → 生产编码 → 只读独立交叉评审 |
| [`parallel-coders/`](./parallel-coders/) | `parallel-coders` | `planner` · `coder` · `coder-alt` · `reviewer` | **双编码模块并行 + 汇合评审**：架构师切分正交模块边界，两路编码同时推进，评审统一把关接口契约 |
| [`research-writer/`](./research-writer/) | `research-writer` | `planner` · `writer` · `reviewer` | **调研 → 主笔 → 事实审校闭环**：大纲规划、高密度技术文档/示例主笔与源码事实零偏差校验 |

---

## 如何导入或创建 Station

Station 示例按需导入。先创建名单引用的角色；第二位编码者可复制编码预设，文档主笔可用自选模型创建。

### 方式一：由主控 Agent 直接调用 `station_create`
```json
{
  "name": "parallel-coders",
  "description": "正交模块双路并行编码与汇合交叉评审工作站",
  "agents": ["planner", "coder", "coder-alt", "reviewer"],
  "station_md": "...(读取 examples/stations/parallel-coders/STATION.md 内容)..."
}
```

### 方式二：通过自然语言委托 `ask_jaxon`
```json
{
  "text": "请读取 /path/to/jaxon-agents/examples/stations/parallel-coders 下的 DESCRIPTION、STATION.md 和 station.json，帮我创建名为 parallel-coders 的 Station。"
}
```

### 方式三：在 Web 控制台创建
运行 `node dist/index.js console` 打开控制台，进入 **Stations（协作站）** 页面，点击新建并粘贴 `DESCRIPTION`、成员名单与 `STATION.md` 即可。
