# `reviewer` 角色预设示例：只读独立交叉评审

> 所属分类：[`examples/agents/`](../README.md) · 同目录文件：[`DESCRIPTION`](./DESCRIPTION) · [`APPEND_SYSTEM.md`](./APPEND_SYSTEM.md) · [`settings.json`](./settings.json) · [`mcp.json`](./mcp.json)

---

## ① 为什么团队结构中需要独立的只读 `reviewer` 席位？

在工程协作中，如果让写代码的 `coder` 自己审查自己的产出，或者让拥有写权限的成员顺手“边审边改”，往往会导致两个严重问题：
1. **同源思维盲区**：刚写完代码的会话容易顺着原有的错误假设自圆其说，漏掉并发竞态、异常分支或未对齐的接口契约；
2. **职责越界引发现场混乱**：没有物理只读限制的“评审员”一旦自己动手改代码，既绕过了 `coder` 的类型自检闭环，又容易与正在进行的编码工作产生冲突。

因此，团队需要一个**视角独立、权限纯只读、输出结构化**的专职 `reviewer` 席位，专门对定稿计划与实际代码进行交叉把关。

---

## ② 为什么用 JaXon 能良好实现这一角色？

- **工具层物理级只读隔离**：JaXon 支持在预设的 `settings.json` 中按角色精确裁剪 `defaultTools`。为 `reviewer` 仅保留 `["read", "grep", "find", "ls"]` 后，该角色在运行时根本不存在 `write`、`edit` 或 `bash` 工具，从底层机制上保证审查过程零文件改动。
- **异构模型交叉验证**：JaXon 允许为 `reviewer` 绑定与 `coder` 完全不同提供商或不同模型家族的模型（例如 `coder` 用 GPT / Claude，`reviewer` 用 Gemini），利用异构模型的认知差异抓出隐蔽缺陷。
- **跨看板全貌对齐**：`reviewer` 开工时自动获得 `<master_board>`，并可通过 `board_read(owner="coder")` 读取编码员的改动文件清单与自检记录，对照 `PLAN.md` 开展靶向审查。

---

## ③ 为什么 `reviewer` 是这样设计的身份与配置？

- **系统提示（[`APPEND_SYSTEM.md`](./APPEND_SYSTEM.md)）**：
  1. **三方比对基准**：结合 `<master_board>` 中的定稿计划、仓库实际代码与编码成员看板上的检查记录进行独立审查；
  2. **抓大放小，拒绝形式主义**：只抓真实逻辑缺陷、契约不一致、并发/状态机漏洞与安全/脱敏边界遗漏，不纠结排版或措辞细节；
  3. **结构化裁决输出**：在自己的看板（`board_write`）逐项给出明确结论（「同意」或「不同意」）；**不同意时必须指明文件路径与行号、标明属于「方案问题」还是「实现问题」，并给出可直接落地的修改建议**。
- **工具与推理配置（[`settings.json`](./settings.json) + [`mcp.json`](./mcp.json)）**：
  - `defaultTools: ["read", "grep", "find", "ls"]`：**严格只读**，不含任何文件修改或命令执行工具；
  - `defaultThinkingLevel: "high"`：通过深度推理追踪跨文件调用链与状态机边界；
  - 挂载 `@upstash/context7-mcp`（[`mcp.json`](./mcp.json)）：核查代码中调用的外部库 API 是否符合官方规范。

---

## ④ 具体怎么设计、有什么值得注意？

1. **为什么必须区分「方案问题」与「实现问题」？**
   这是 `reviewer` 看板最关键的设计细节：当 `reviewer` 标明某项不同意属于**「实现问题」**时，主控直接用 `session_send` 退回 `coder` 修复；当标明属于**「方案问题」**（即 `PLAN.md` 本身设计有误）时，主控才能及时退回 `planner` 修订设计，避免把设计硬伤打回给不能改 `PLAN.md` 的 `coder` 造成死循环。
2. **复评时复用同一会话**：当 `coder` 按评审意见修复完毕后，主控应通过 `session_send` 唤醒原有的 `reviewer` 会话进行增量复评，这样 `reviewer` 可以直接对照自己上一轮的看板逐项核销。
