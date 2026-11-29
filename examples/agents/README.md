# Agent 角色预设示例详解 (Agent Presets)

在 **JaXon Agents** 中，每一个子智能体预设（Agent Preset）都拥有独立的版本化目录（`agents/<name>/revisions/rev_xxxx/`），把 **「模型与连接 — 系统提示 — 工具集权限 — 外部 MCP / 技能 — 会话换用档位（`session_switch`）与看板记忆」** 完整解耦。

本目录提供 5 个开箱即用的标准预设范本（3 个核心工程角色原型 + 2 个特殊模型端点范本），均按**「① 角色分化的工程必要性 → ② JaXon 预设与版本机制支撑 → ③ 角色身份与权限配置细节 → ④ 预设编写与选模纪律」**展开：

| 预设目录 | 预设名称 | 类型定位 | 默认 Provider / Model | 换用档位 (`jaxonSessionSwitch`) | 工具权限边界 (`defaultTools`) | 核心设计亮点 |
|---|---|---|---|---|---|---|
| [`planner/`](./planner/) | `planner` | 角色原型：规划员 | 按连接绑定 | `"balanced"` | 全读写 + `bash` + `context7` MCP | 高思考预算（`high`），专注代码调研与维护 `PLAN.md`，回环时读取同伴看板修订设计 |
| [`coder/`](./coder/) | `coder` | 角色原型：编码员 | 按连接绑定 | `"eager"` | 全读写 + `bash` + `context7` MCP | **对 `PLAN.md` 严格只读**；遇接口硬阻塞写看板停手，完工跑 `tsc --noEmit` 并 `cue` 评审 |
| [`reviewer/`](./reviewer/) | `reviewer` | 角色原型：评审员 | 按连接绑定 | `"strictly_eager"` | **纯只读**（`read, grep, find, ls`） | 从工具权限底层剥离写与执行能力，逐项给出「同意 / 不同意 + 行号 + 方案/实现归类」 |
| [`local-qwen/`](./local-qwen/) | `local-qwen` | 端点范本：本地免凭据 | `local-ollama` / `qwen2.5-coder:32b` | `"balanced"`（默认） | 全读写 + `bash` | 通过 `models.json` 指向 `http://127.0.0.1:11434/v1`，**无需绑定任何 Connection** 即可直接通过真实就绪检测并运行 |
| [`custom-gateway/`](./custom-gateway/) | `custom-gateway` | 端点范本：自定义兼容网关 | `corp-gateway` / `deepseek-v3` | `"balanced"`（默认） | 全读写 + `bash` | 展示绑定 Custom 连接（OpenAI / Anthropic / Google 兼容协议）时由守护进程自动合成的 `models.json` 结构 |

---

## ① 角色分化的工程必要性：职责、权限与模型各司其职

集体智慧不是靠给同一个模型、同一套全开权限贴上三个头衔分出来的：
- **规划（`planner`）与编码（`coder`）职责分离**：规划需要站在全局视角定义模块边界与接口契约；而编码需要严格按定稿落地。若让编码员拥有随意修改 `PLAN.md` 的自由，遇到难写的接口时它很容易顺手改低验收标准。
- **评审（`reviewer`）在权限与视角上双重独立**：如果给评审员开放 `edit / write / bash` 工具，它在审查时常会忍不住直接动手改代码，导致工作区出现未经主控裁决的隐式改动；同时，使用与 `coder` 同源的模型自审容易复现相同的逻辑盲区。
- **不同角色对算力、成本与数据边界的需求不同**：核心架构与疑难排障需要强推理模型，企业内部代码需要走私有合规网关（`custom-gateway`），而高频日常分析或离线环境则适合零成本、不出本机的本地模型（`local-qwen`）。

---

## ② JaXon 预设机制：版本快照、无席位并行与原地换源

1. **不可变版本快照（`rev_xxxx`）与已有会话原地换源（`agent_update`）**：每次调用 `agent_create` 或 `agent_update` 修改指令、工具或模型绑定时，系统都会原子发布新的不可变版本目录。会话的指令层（`APPEND_SYSTEM.md`、工具集）锁定在创建时版本以维持 `system` 前缀缓存稳定；而来源层（模型、连接、思考级别）可通过 `agent_update(apply_to_sessions="all")` 在轮次边界**原地切换**，完整保留对话历史与排队轮次。
2. **预设配置与连接凭据彻底解耦**：`settings.json` 与 `models.json` 只声明模型路由与参数，真正的 OAuth 令牌或 API Key 存储在 `state/connections/<connection_id>/auth.json`（`0600` 权限）中，仅在守护进程拉起 `Pi` 子进程时按需注入。
3. **无席位平等会话并行（`session_start` / `session_duplicate`）与预设克隆派生（`agent_duplicate`）**：同一角色需要并行执行多项独立任务时，直接调用 `session_start` 新开平等会话（或调用 `session_duplicate` 从已有上下文分叉）即可，它们共用同一块角色看板；当需要具备**不同系统指令、不同工具配置或不同模型连接**的新角色变体（如从 `coder` 派生出专职文档角色 `docs-specialist` 或第二路异构编码 `coder-alt`）时，调用 `agent_duplicate`——若模型与连接未变，新预设会自动复用原连接并**直接继承 `ready` 就绪状态**。
4. **角色会话换用档位（`session_switch` / `jaxonSessionSwitch`）**：每个预设可配置 `strictly_eager`（一任务一会话，如 `reviewer`）、`eager`（一场景/版本一会话，如 `coder`）、`balanced`（默认，出现版本混淆信号才换，如 `planner`）或 `conservative`（明确指定才换），辅助主控权衡提示缓存经济与上下文洁净度。
5. **真实的一次性 `Pi` 就绪探针（Readiness Probe）**：绑定连接或声明本地免凭据端点后，守护进程后台执行真实的 `pi --print --no-session` 最小探针，确保模型与工具链可用后才置为 `ready`。

---

## ③ 五个标准预设的身份与配置细节

### 1. `planner` —— 架构规划与定稿预设
> 配置文件：[`planner/DESCRIPTION`](./planner/DESCRIPTION) · [`planner/APPEND_SYSTEM.md`](./planner/APPEND_SYSTEM.md) · [`planner/settings.json`](./planner/settings.json) · [`planner/mcp.json`](./planner/mcp.json) · [独立说明 (`planner/README.md`)](./planner/README.md)

- **身份与提示设计（`APPEND_SYSTEM.md`）**：开工首步先更新 `planner` 看板写明调研与设计思路，根据 `<master_board>` 中的目标与约束编写或修订 `PLAN.md`；回环维护时通过 `board_read` 读取提出硬阻塞或评审异议的同事看板，逐条回应并落入 `PLAN.md`，完成后用 `board_write` 更新设计决策并发 `cue` 提醒下游同事。
- **工具与模型配置（`settings.json` / `mcp.json`）**：开启 `defaultThinkingLevel: "high"` 与 `jaxonSessionSwitch: "balanced"`；配备文件读写与代码检索工具，并通过 `mcp.json` 挂载 `@upstash/context7-mcp` 以查阅最新第三方库官方文档。

### 2. `coder` —— 生产代码实现预设
> 配置文件：[`coder/DESCRIPTION`](./coder/DESCRIPTION) · [`coder/APPEND_SYSTEM.md`](./coder/APPEND_SYSTEM.md) · [`coder/settings.json`](./coder/settings.json) · [`coder/mcp.json`](./coder/mcp.json) · [独立说明 (`coder/README.md`)](./coder/README.md)

- **身份与提示设计（`APPEND_SYSTEM.md`）**：立下三条核心工程纪律——① 开工首步先更新看板写明实现方案，严格按 `<master_board>` 锁定的定稿 `PLAN.md` 实现代码，**保持 `PLAN.md` 只读，绝不擅自修改计划文档**；② 遇到计划缺失关键契约或前后矛盾等硬阻塞时，在自己看板写清卡点、涉及文件与可选方案（可发 `cue` 提醒 `planner`），**立即结束本轮交回主控裁决**；③ 收尾时在看板附上改动文件清单与类型检查（如 `tsc --noEmit`）结果，并发 `cue` 唤醒 `reviewer`。
- **工具与模型配置（`settings.json` / `mcp.json`）**：配备 `["read", "write", "edit", "bash", "grep", "find", "ls"]` 全套生产工具、`jaxonSessionSwitch: "eager"` 及 `context7` 文档查询能力。适合绑定代码实现与数理分析能力突出的模型。

### 3. `reviewer` —— 只读独立交叉评审预设
> 配置文件：[`reviewer/DESCRIPTION`](./reviewer/DESCRIPTION) · [`reviewer/APPEND_SYSTEM.md`](./reviewer/APPEND_SYSTEM.md) · [`reviewer/settings.json`](./reviewer/settings.json) · [`reviewer/mcp.json`](./reviewer/mcp.json) · [独立说明 (`reviewer/README.md`)](./reviewer/README.md)

- **身份与提示设计（`APPEND_SYSTEM.md`）**：点明「只读独立交叉评审专家」身份，结合 `<master_board>` 定稿计划、仓库实际代码与 `coder` 看板记录进行审查；遵循「抓大放小」原则，只抓真实逻辑缺陷、契约不一致、并发/状态机漏洞与安全边界遗漏；在看板上逐项给出「同意 / 不同意」，**不同意时必须指明文件路径与行号、标明属于「方案问题」还是「实现问题」**，以便精准分流回环。
- **工具与模型配置（`settings.json`）**：**`defaultTools` 严格锁死为 `["read", "grep", "find", "ls"]`**（物理移除 `write`、`edit` 与 `bash`），配置 `jaxonSessionSwitch: "strictly_eager"`（一任务一会话）。建议绑定与 `coder` 不同家族的模型以形成互补视角。

### 4. `local-qwen` —— 本机 `127.0.0.1` 免凭据推理预设
> 配置文件：[`local-qwen/DESCRIPTION`](./local-qwen/DESCRIPTION) · [`local-qwen/APPEND_SYSTEM.md`](./local-qwen/APPEND_SYSTEM.md) · [`local-qwen/settings.json`](./local-qwen/settings.json) · [`local-qwen/models.json`](./local-qwen/models.json) · [独立说明 (`local-qwen/README.md`)](./local-qwen/README.md)

- **免凭据直通机制**：面向本地部署的 Ollama、vLLM、LM Studio 或 llama.cpp 服务（监听 `127.0.0.1` / `localhost` / `[::1]`），本身无需 API Key。只要在预设的 `models.json` 中声明环回地址端点且不含鉴权头，系统无需绑定 `connection` 即可直接执行真实 `Pi` 就绪检测并置为 `ready`。
- **配置细节（`settings.json` + `models.json`）**：`models.json` 定义 `local-ollama` 提供商（`baseUrl: "http://127.0.0.1:11434/v1"`, `api: "openai-completions"`）及 `qwen2.5-coder:32b` 模型上下文窗口；`settings.json` 将 `defaultThinkingLevel` 设为 `"medium"`，兼顾本地推理吞吐与代码质量。

### 5. `custom-gateway` —— 企业级 / 第三方 Custom 兼容网关预设
> 配置文件：[`custom-gateway/DESCRIPTION`](./custom-gateway/DESCRIPTION) · [`custom-gateway/APPEND_SYSTEM.md`](./custom-gateway/APPEND_SYSTEM.md) · [`custom-gateway/settings.json`](./custom-gateway/settings.json) · [`custom-gateway/models.json`](./custom-gateway/models.json) · [独立说明 (`custom-gateway/README.md`)](./custom-gateway/README.md)

- **自定义网关接入**：面向企业统一大模型网关、自建推理路由或第三方聚合服务（兼容 OpenAI `openai-completions`、Anthropic `anthropic-messages` 或 Google `google-generative-ai` 协议）。
- **自动合成与密钥隔离**：当用户在 Web 控制台 **Connections** 页面新建 `Custom` 连接（选择兼容协议、填入 `baseUrl`、`modelId`、`provider` 与 API Key）并绑定到任意预设时，守护进程会**自动生成同构的 `models.json` 并同步 `settings.json` 的 `defaultProvider` / `defaultModel`**；API Key 严格锁在 `state/connections/<connection_id>/auth.json` 中，永不写入预设目录下的 `models.json`。

---

## ④ 预设编写与选模纪律

1. **编写 `APPEND_SYSTEM.md` 的三要素结构**：
   - **第一句定角色与核心交付物**（如“你是 `coder`，负责按定稿计划实现生产代码”）；
   - **明确硬边界与停手条件**（什么文件只读、什么目录不能碰、遇到什么情况必须写看板停手，而不是硬猜硬写）；
   - **配合内置三项协作本能明确看板与 `cue` 交接点**（开工首步更看板、何时用 `board_read` 读哪位同事的看板、收尾时在 `<your_board>` 留下哪些结论并 `cue` 哪位同事）。
2. **权限最小化原则**：
   - 凡是评审、审计、事实核查类角色，务必将 `defaultTools` 限制为 `["read", "grep", "find", "ls"]`；
   - 凡是纯文档撰写角色（如 `writer`），无需开启 `bash`，并在指令中禁止修改 `src/` 代码。
3. **模型选配提醒**：
   - 善用异构模型搭配（例如让 A 家族模型写代码，让 B 家族模型做交叉评审）；
   - 根据作者实测经验，对 **GPT 6 及以上模型**，建议专用于**代码实现与数学分析**类角色，请谨慎用于其他工作（尤其不要让它担任主控 Agent）。

---

## 三种导入与创建方式

### 1. 问 Master 或问 JaXon，用一句自然语言创建或克隆（推荐）
在编码 CLI 中对 **Master** 说，或在 Web 控制台右下角 **Ask JaXon** 中输入：
```text
请参考 /path/to/jaxon-agents/examples/agents 下的配置，帮我创建 planner、coder、reviewer 三个预设，并结合当前可用连接为它们绑定合适的模型。
```
需要派生不同配置或不同模型连接的角色变体时，调用 `agent_duplicate` 秒级克隆（模型与连接未变时直接继承 `ready` 状态）：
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
运行 `node dist/index.js console` 打开控制台：在 **Connections** 页管理 OAuth / API / Custom 连接，在 **Agents** 页新建或编辑预设的模型绑定、换会话档位（`Session switch`）、工具集、思考等级与高级文件（`APPEND_SYSTEM.md`、`models.json`、`mcp.json`）。
