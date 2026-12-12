# Agent 角色预设示例详解 (Agent Presets)

在 **JaXon Agents** 中，每个角色预设都保存为独立版本化目录，把**「模型与连接 — 系统提示 — 工具权限 — 外部 MCP — 会话换用档位」**解耦管理，方便按需组合或克隆。

本目录提供 **6 个基础预设范本**（4 个工程角色原型 + 2 个特殊端点接入范本）：

| 预设目录 | 预设名 | 定位 | 默认 Provider / Model | 会话换用档位 (`session_switch`) | 工具权限边界 | 一句话亮点 |
|---|---|---|---|---|---|---|
| [`planner/`](./planner/) | `planner` | 规划员 | 按连接绑定 | `"balanced"`（默认） | 全读写 + `bash` + `context7` | 高思考预算，专注调研并维护 `PLAN.md` |
| [`coder/`](./coder/) | `coder` | 编码员 | 按连接绑定 | `"eager"` | 全读写 + `bash` + `context7` | **对 `PLAN.md` 严格只读**，卡壳停手不硬改方案 |
| [`reviewer/`](./reviewer/) | `reviewer` | 评审员 | 按连接绑定 | `"strictly_eager"` | **纯只读**（`read, grep, find, ls`） | 物理剥离写与执行权限，只标缺陷行号与归类 |
| [`tester/`](./tester/) | `tester` | 测试员 | 按连接绑定 | `"eager"` | 隔离测试读写 + `bash`（主仓源码与 `PLAN.md` 严格只读） | 专注隔离运行与功能/回归验收，避免编码自测自锁 |
| [`local-qwen/`](./local-qwen/) | `local-qwen` | 本地免凭据端点 | `local-ollama` / `qwen2.5-coder:32b` | `"balanced"`（默认） | 全读写 + `bash` | 直连本机 `http://127.0.0.1:11434/v1`，**免配 Connection** |
| [`custom-gateway/`](./custom-gateway/) | `custom-gateway` | 自定义兼容网关 | `corp-gateway` / `deepseek-v3` | `"balanced"`（默认） | 全读写 + `bash` | 绑定 Custom 连接时由守护进程自动合成 `models.json` |

> 注：协作站示例 [`research-writer/`](../stations/research-writer/) 中使用的 `writer` 属于按需创建的自定义角色，可直接用任意擅长写作的模型新建或从现有角色克隆，因此未单独列为本目录基础范本。

---

## ① 为什么要把角色拆开：三个臭皮匠，顶个诸葛亮

集思广益不是靠给同一个大脑贴三张头衔分出来的，而是要给每个角色留出独立生长的空间：
- **规划与编码分开**：如果编码员能随意改 `PLAN.md`，遇到难写的接口时它很容易悄悄降低验收标准。拆开后，`coder` 对计划只读，卡壳必须停手交回 `planner`。
- **编码与测试分离**：让 `coder` 兼任编写并运行全部验收测试，遇到失败很容易反复放宽断言或陷入局部自锁。拆出 `tester` 对生产代码保持只读并在隔离环境独立验收，问题直接按归属退回。
- **评审在权限与模型上双重独立**：给评审员开放 `edit / write / bash`，它往往会顺手直接改代码；用与 `coder` 同源的模型自审，又容易复现相同盲区。锁死纯只读并搭配异构模型，审查才真正有效。
- **按场景选模型与端点**：复杂规划和交叉审查适合强推理模型；企业内网代码走合规网关 `custom-gateway`；高频扫描或离线环境适合零成本、不出本机的本地模型 `local-qwen`。

---

## ② JaXon 预设的 5 个核心机制

1. **不可变版本快照与运行中换模型**：每次修改预设都会生成新版本 `rev_xxxx`。已有会话的提示词与工具快照保持稳定；模型与连接可在轮次边界原地切换（`agent_update` 的 `apply_to_sessions="all"` 作用于站外会话，站内会话需经对应 Station Promise 显式传入 `session_id[]`），完整保留对话历史。
2. **配置与密钥彻底隔离**：预设文件只写模型名和路由，不含密钥；OAuth 令牌和 API Key 以 `0600` 权限单独存在 `auth.json` 中，任何角色都读不到明文密钥。
3. **同角色平等并行与一键克隆**：同一角色需要同时跑多份独立任务时，直接多开 `session_start` 或从历史分叉 `session_duplicate`，各自拥有独立会话看板并支持按角色聚合查阅；需要改提示词或换模型的新角色变体时，用 `agent_duplicate` 秒级克隆（模型未变时直接继承 `ready` 状态）。
4. **会话换用档位 `session_switch`**：决定主控何时复用老会话、何时重开干净会话：
   - `strictly_eager`：一任务一会话（如 `reviewer`）；
   - `eager`：同一特性/版本内续用，换场景或出新包就换（如 `coder`、`tester`）；
   - `balanced`（默认）：出现版本混淆等信号才换（如 `planner`）；
   - `conservative`：只有主控或人类明确要求才换。
5. **真实就绪探测**：绑定连接或声明本地免凭据端点后，后台自动发一次最小真实探测确认模型和工具链可用，通过后才置为 `ready`。

---

## ③ 六个范本的重点配置

### 1. `planner` —— 架构规划与定稿
> 文件：[`planner/DESCRIPTION`](./planner/DESCRIPTION) · [`planner/APPEND_SYSTEM.md`](./planner/APPEND_SYSTEM.md) · [`planner/settings.json`](./planner/settings.json) · [`planner/mcp.json`](./planner/mcp.json) · [独立说明](./planner/README.md)

- 开工先更新 `planner` 看板写明调研思路，按 `<master_board>` 目标起草或修订 `PLAN.md`；收到阻塞或评审退回时，通过 `board_read` 读取同事看板逐条回应。
- 开启 `high` 思考等级与 `"balanced"` 换用档位，挂载 `context7` MCP 查阅第三方库官方文档。

### 2. `coder` —— 生产代码实现
> 文件：[`coder/DESCRIPTION`](./coder/DESCRIPTION) · [`coder/APPEND_SYSTEM.md`](./coder/APPEND_SYSTEM.md) · [`coder/settings.json`](./coder/settings.json) · [`coder/mcp.json`](./coder/mcp.json) · [独立说明](./coder/README.md)

- **三条硬纪律**：① 开工先写看板说明做法，**对定稿 `PLAN.md` 严格只读**；② 遇到计划缺契约或矛盾时在自己看板写清卡点并停手，绝不擅自改计划；③ 收尾附上改动清单与类型检查结果，并发 `cue` 唤醒下游测试（如 `tester`）或评审（`reviewer`）。
- 配备全套读写与终端命令工具，换用档位为 `"eager"`。

### 3. `reviewer` —— 只读独立交叉评审
> 文件：[`reviewer/DESCRIPTION`](./reviewer/DESCRIPTION) · [`reviewer/APPEND_SYSTEM.md`](./reviewer/APPEND_SYSTEM.md) · [`reviewer/settings.json`](./reviewer/settings.json) · [`reviewer/mcp.json`](./reviewer/mcp.json) · [独立说明](./reviewer/README.md)

- **权限物理只读**：`defaultTools` 仅保留 `["read", "grep", "find", "ls"]`，彻底移除 `write`、`edit` 与 `bash`，换用档位为 `"strictly_eager"`。
- 提示词要求逐项给出「同意 / 不同意」，不同意时必须写明**文件路径 + 行号**，并区分**「方案问题」**还是**「实现问题」**。

### 4. `tester` —— 隔离测试执行与验收
> 文件：[`tester/DESCRIPTION`](./tester/DESCRIPTION) · [`tester/APPEND_SYSTEM.md`](./tester/APPEND_SYSTEM.md) · [`tester/settings.json`](./tester/settings.json) · [独立说明](./tester/README.md)

- **隔离运行与主仓只读**：对主仓库生产代码与 `PLAN.md` 严格只读，只在指定隔离目录编写测试脚本并执行构建、类型检查与功能/回归验收；换用档位为 `"eager"`（同一被测构建内续用，出新包或新版本即换新会话）。
- 提示词要求先写看板记录被测对象，再如实记录命令、退出码与最小复现路径，并区分「实现缺陷」与「计划契约缺口」。

### 5. `local-qwen` —— 本机 `127.0.0.1` 免凭据推理
> 文件：[`local-qwen/DESCRIPTION`](./local-qwen/DESCRIPTION) · [`local-qwen/APPEND_SYSTEM.md`](./local-qwen/APPEND_SYSTEM.md) · [`local-qwen/settings.json`](./local-qwen/settings.json) · [`local-qwen/models.json`](./local-qwen/models.json) · [独立说明](./local-qwen/README.md)

- 面向本机运行的 Ollama、vLLM、LM Studio 或 llama.cpp（监听 `127.0.0.1` / `localhost` / `[::1]`）。`models.json` 指向 `http://127.0.0.1:11434/v1` 且不含鉴权头，无需绑定 `connection` 即可通过就绪探测。

### 6. `custom-gateway` —— 企业级 / 第三方兼容网关
> 文件：[`custom-gateway/DESCRIPTION`](./custom-gateway/DESCRIPTION) · [`custom-gateway/APPEND_SYSTEM.md`](./custom-gateway/APPEND_SYSTEM.md) · [`custom-gateway/settings.json`](./custom-gateway/settings.json) · [`custom-gateway/models.json`](./custom-gateway/models.json) · [独立说明](./custom-gateway/README.md)

- 适配 LiteLLM、OneAPI 或内网私有路由等 OpenAI / Anthropic / Google 兼容接口。在控制台 **Connections** 页建好 `Custom` 连接并绑定后，守护进程自动合成 `models.json`，密钥依然锁在 `auth.json` 中。

---

## ④ 编写新预设与选模建议

1. **提示词 `APPEND_SYSTEM.md` 写清三件事**：① 第一句定角色与交付物；② 写清只读边界和停手条件；③ 写明何时更新自己看板、何时用 `cue` 提醒哪位同事。
2. **权限最小化**：评审/审校类角色只给只读工具 `read, grep, find, ls`；纯文档主笔无需 `bash`，且明确禁止修改业务源码。
3. **模型搭配提醒**：善用异构模型搭配编码与交叉评审。作者提醒：实测 GPT-6 及以上模型建议专用于代码实现与数学分析，其他工作慎用，尤其不要作主控 Agent。

---

## 三种导入与创建方式

### 1. 问你的Agent应用或问 JaXon，用一句话自动创建（推荐）
直接对 **你的Agent应用（Master）** 说，或在 Web 控制台 **Ask JaXon** 输入：
```text
请参考 /path/to/jaxon-agents/examples/agents 下的配置，帮我创建 planner、coder、reviewer、tester 四个预设，并结合当前可用连接为它们绑定合适的模型。
```
需要克隆变体时调用 `agent_duplicate`（模型未变时直接继承 `ready`）：
```json
{
  "source": "coder",
  "name": "coder-alt",
  "description": "第二路并行编码成员"
}
```

### 2. 通过 MCP 工具 `agent_create` 直接创建
```json
{
  "name": "reviewer",
  "description": "独立交叉评审",
  "thinking": "high",
  "session_switch": "strictly_eager",
  "tools": ["read", "grep", "find", "ls"],
  "instructions": "...(读取 examples/agents/reviewer/APPEND_SYSTEM.md)...",
  "files": {
    "mcp.json": "...(读取 examples/agents/reviewer/mcp.json)..."
  }
}
```

### 3. 通过 Web 控制台可视化配置
运行 `node dist/index.js console` 打开控制台：在 **Connections** 页管理凭据连接，在 **Agents** 页新建或编辑成员预设的模型、换用档位与工具集。内置管家 `JaXon` 本身无需在此页手动绑定，冷启动时由你的Agent应用调用一次 `init_jaxon` 自动完成绑定与探测。
