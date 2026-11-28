# Agent 预设示例详解 (Agent Presets)

在 **JaXon Agents** 中，每一个子智能体预设（`agents/<name>/`）都是一个**自包含、不可变版本化（`rev_xxxx`）的 Pi 原生配置目录**。JaXon 为每个席位开放 **「模型 — 提示 — 工具 — 技能 — 记忆」** 全自由链路，同时将认证凭据收敛在受 `0600` 权限保护的本机 **连接（Connection）** 中——**任何预设文件均不包含明文 API Key 或 OAuth 令牌**。

本目录包含 5 个极具代表性的预设范本（3 个核心角色原型 + 2 个异构端点接入范本），下文按**「① 为什么团队需要这样的角色分化与端点形态 → ② 为什么用 JaXon 的预设机制能良好实现 → ③ 为什么每个预设是这样设计的身份与配置 → ④ 具体怎么设计、有什么值得注意」**展开说明：

| 目录 | 预设名 | 类型定位 | `defaultProvider` / `defaultModel` | 工具集 (`defaultTools`) | 核心设计特征 |
|---|---|---|---|---|---|
| [`planner/`](./planner/) | `planner` | 角色原型：规划师 | 按连接绑定 | 全读写 + `context7` MCP | 高推理等级（`high`），围绕 `<master_board>` 与成员阻塞看板起草并维护 `PLAN.md` |
| [`coder/`](./coder/) | `coder` | 角色原型：编码员 | 按连接绑定 | 全读写 + `bash` + `context7` MCP | 对定稿 `PLAN.md` 严格只读，遇设计矛盾立即写看板停手，收尾必跑轻量类型检查 |
| [`reviewer/`](./reviewer/) | `reviewer` | 角色原型：评审员 | 按连接绑定 | **纯只读**（`read, grep, find, ls`） | 从工具权限底层剥离写与执行能力，逐项给出「同意 / 不同意 + 行号 + 方案/实现归类」 |
| [`local-qwen/`](./local-qwen/) | `local-qwen` | 端点范本：本地免凭据 | `local-ollama` / `qwen2.5-coder:32b` | 全读写 + `bash` | 通过 `models.json` 指向 `http://127.0.0.1:11434/v1`，**无需绑定任何 Connection** 即可直接通过真实就绪检测并运行 |
| [`custom-gateway/`](./custom-gateway/) | `custom-gateway` | 端点范本：自定义兼容网关 | `corp-gateway` / `deepseek-v3` | 全读写 + `bash` | 展示绑定 Custom 连接（OpenAI / Anthropic / Google 兼容协议）时由守护进程自动合成的 `models.json` 结构 |

---

## ① 为什么任务需求与团队结构需要这样的角色分化？

真正的集体智慧，从来不是给同一个模型、同一套全开权限贴上三个不同头衔就能分出来的：
- **规划（`planner`）与编码（`coder`）不能混为一谈**：规划需要站在全局视角定义模块边界与接口契约；而编码需要严格按定稿落地。若让编码员拥有随意修改 `PLAN.md` 的自由，遇到难写的接口时它很容易顺手改低验收标准。
- **评审（`reviewer`）必须在权限与视角上双重独立**：如果给评审员开放 `edit / write / bash` 工具，它在审查时常会忍不住直接动手改代码，导致工作区出现未经主控裁决的隐式改动；同时，使用与 `coder` 同源的模型自审容易复现相同的逻辑盲区。
- **不同任务席位对算力、成本与数据边界的需求截然不同**：核心架构与疑难排障需要顶尖云端推理模型，企业内部代码需要走私有合规网关（`custom-gateway`），而高频日常分析或离线环境则需要零成本、不出本机的本地模型（`local-qwen`）。

---

## ② 为什么用 JaXon 的预设机制能良好实现？

1. **不可变版本快照（`rev_xxxx`）**：每次调用 `agent_create` 或 `agent_update` 修改指令、工具或模型绑定时，系统都会原子发布一个新的不可变版本目录；正在运行的会话锁定各自启动时的版本快照，绝不会因中途改配置而发生上下文错乱。
2. **预设配置与连接凭据彻底解耦**：`settings.json` 与 `models.json` 只声明模型路由与参数，真正的 OAuth 令牌或 API Key 存储在 `state/connections/<connection_id>/auth.json`（`0600` 权限）中，仅在守护进程拉起 `Pi` 子进程时按需注入。
3. **同角色多会话并行（`session_start` / `session_duplicate`）与预设克隆派生（`agent_duplicate`）**：同一角色需要并行执行多项独立任务时，直接调用 `session_start` 新开平等会话（或调用 `session_duplicate` 从已有上下文分叉）即可；当需要一个具备**不同系统指令、不同工具配置或不同模型连接**的新角色变体（如从编码预设派生出专职文档角色 `docs-specialist` 或异构模型席位 `coder-alt`）时，可调用 `agent_duplicate`——若模型与连接未变，新预设会自动复用原连接并**直接继承 `ready` 就绪状态**。
4. **真实的一次性 `Pi` 就绪探针（Readiness Probe）**：绑定连接或声明本地免凭据端点后，守护进程会后台执行真实的 `pi --print --no-session` 最小探针，确保模型与工具链真正可用后才置为 `ready`。

---

## ③ 为什么每个预设是这样设计的身份与配置？

### 1. `planner` —— 架构规划与定稿预设
> 配置文件：[`planner/DESCRIPTION`](./planner/DESCRIPTION) · [`planner/APPEND_SYSTEM.md`](./planner/APPEND_SYSTEM.md) · [`planner/settings.json`](./planner/settings.json) · [`planner/mcp.json`](./planner/mcp.json) · [独立说明 (`planner/README.md`)](./planner/README.md)

- **身份与提示设计（`APPEND_SYSTEM.md`）**：明确要求根据 `<master_board>` 中的目标与约束编写或修订 `PLAN.md`；当进入回环维护时，必须通过 `board_read` 读取提出硬阻塞或评审异议的成员看板，逐条回应并落入 `PLAN.md`，最后用 `board_write` 更新设计决策与未决问题。
- **工具与模型配置（`settings.json` / `mcp.json`）**：开启 `defaultThinkingLevel: "high"` 以保障深度架构推演；配备文件读写与代码检索工具，并通过 `mcp.json` 挂载 `@upstash/context7-mcp` 以查阅最新第三方库官方文档，避免凭过时记忆设计接口。

### 2. `coder` —— 生产代码实现预设
> 配置文件：[`coder/DESCRIPTION`](./coder/DESCRIPTION) · [`coder/APPEND_SYSTEM.md`](./coder/APPEND_SYSTEM.md) · [`coder/settings.json`](./coder/settings.json) · [`coder/mcp.json`](./coder/mcp.json) · [独立说明 (`coder/README.md`)](./coder/README.md)

- **身份与提示设计（`APPEND_SYSTEM.md`）**：立下三条核心工程纪律——① 严格按 `<master_board>` 锁定的定稿 `PLAN.md` 实现代码，**保持 `PLAN.md` 只读，绝不擅自修改计划文档**；② 遇到计划缺失关键契约或前后矛盾等硬阻塞时，在自己看板写清卡点、涉及文件与可选方案，**立即结束本轮交回主控裁决**；③ 收尾时必须在看板附上改动文件清单与类型检查（如 `tsc --noEmit`）结果。
- **工具与模型配置（`settings.json` / `mcp.json`）**：配备 `["read", "write", "edit", "bash", "grep", "find", "ls"]` 全套生产工具及 `context7` 文档查询能力。适合绑定代码实现与数理分析能力突出的模型（如 Claude Sonnet/Opus、GPT 编码模型或 DeepSeek）。

### 3. `reviewer` —— 只读独立交叉评审预设
> 配置文件：[`reviewer/DESCRIPTION`](./reviewer/DESCRIPTION) · [`reviewer/APPEND_SYSTEM.md`](./reviewer/APPEND_SYSTEM.md) · [`reviewer/settings.json`](./reviewer/settings.json) · [`reviewer/mcp.json`](./reviewer/mcp.json) · [独立说明 (`reviewer/README.md`)](./reviewer/README.md)

- **身份与提示设计（`APPEND_SYSTEM.md`）**：开篇点明「只读独立交叉评审专家」身份，要求结合 `<master_board>` 定稿计划、仓库实际代码与 `coder` 看板记录进行审查；遵循「抓大放小」原则，只抓真实逻辑缺陷、契约不一致、并发/状态机漏洞与安全边界遗漏；在看板上逐项给出「同意 / 不同意」，**不同意时必须指明文件路径与行号、标明属于「方案问题」还是「实现问题」**，以便主控精准决定是退回 `planner` 还是退回 `coder`。
- **工具与模型配置（`settings.json`）**：**`defaultTools` 严格锁死为 `["read", "grep", "find", "ls"]`**——物理移除 `write`、`edit` 与 `bash`，从机制上保证评审过程零副作用。建议绑定与 `coder` 不同家族的模型（如 Gemini 或异构推理模型）以形成互补视角。

### 4. `local-qwen` —— 本机 `127.0.0.1` 免凭据推理预设
> 配置文件：[`local-qwen/DESCRIPTION`](./local-qwen/DESCRIPTION) · [`local-qwen/APPEND_SYSTEM.md`](./local-qwen/APPEND_SYSTEM.md) · [`local-qwen/settings.json`](./local-qwen/settings.json) · [`local-qwen/models.json`](./local-qwen/models.json) · [独立说明 (`local-qwen/README.md`)](./local-qwen/README.md)

- **为什么这样设计**：面向本地部署的 Ollama、vLLM、LM Studio 或 llama.cpp 服务（监听 `127.0.0.1` / `localhost` / `[::1]`），本身无需 API Key。JaXon 专门支持**本地免凭据端点直通**：只要在预设的 `models.json` 中声明环回地址端点且不含鉴权头，系统就不会要求绑定 `connection`，也不会将其标为 `degraded`，而是直接执行真实 `Pi` 就绪检测。
- **配置细节（`settings.json` + `models.json`）**：`models.json` 定义 `local-ollama` 提供商（`baseUrl: "http://127.0.0.1:11434/v1"`, `api: "openai-completions"`）及 `qwen2.5-coder:32b` 模型上下文窗口；`settings.json` 将 `defaultThinkingLevel` 设为 `"medium"`，在本地显卡推理延迟与代码生成质量之间取得平衡。

### 5. `custom-gateway` —— 企业级 / 第三方 Custom 兼容网关预设
> 配置文件：[`custom-gateway/DESCRIPTION`](./custom-gateway/DESCRIPTION) · [`custom-gateway/APPEND_SYSTEM.md`](./custom-gateway/APPEND_SYSTEM.md) · [`custom-gateway/settings.json`](./custom-gateway/settings.json) · [`custom-gateway/models.json`](./custom-gateway/models.json) · [独立说明 (`custom-gateway/README.md`)](./custom-gateway/README.md)

- **为什么这样设计**：许多团队通过企业统一大模型网关、自建推理路由或第三方聚合服务（兼容 OpenAI `openai-completions`、Anthropic `anthropic-messages` 或 Google `google-generative-ai` 协议）接入模型。`custom-gateway` 展示了这类端点在预设中的落盘形态。
- **配置细节与自动生成机制**：当用户在 Web 控制台 **Connections** 页面新建 `Custom` 连接（选择兼容协议、填入 `baseUrl`、`modelId`、`provider` 与 API Key）并将其绑定到任意预设时，守护进程的 `revisionForConnection()` 会**自动生成同构的 `models.json` 并同步 `settings.json` 的 `defaultProvider` / `defaultModel`**；API Key 则严格锁在 `state/connections/<connection_id>/auth.json` 中，永不写入预设目录下的 `models.json`。

---

## ④ 具体怎么设计一个预设、有什么值得注意？

1. **编写 `APPEND_SYSTEM.md` 的三要素结构**：
   - **第一句定角色与核心交付物**（如“你是 `coder`，负责按定稿计划实现生产代码”）；
   - **明确硬边界与停手条件**（什么文件只读、什么目录不能碰、遇到什么情况必须写看板停手交回主控，而不是硬猜硬写）；
   - **明确看板纪律**（何时用 `board_read` 读哪位同伴的看板，收尾时在 `<your_board>` 必须留下哪些结构化结论）。
2. **权限最小化原则**：
   - 凡是评审、审计、事实核查类角色，务必将 `defaultTools` 限制为 `["read", "grep", "find", "ls"]`；
   - 凡是纯文档撰写角色（如 `writer`），无需开启 `bash`，并在指令中禁止修改 `src/` 代码。
3. **模型选配提醒**：
   - 善用异构模型搭配（例如让 A 家族模型写代码，让 B 家族模型做交叉评审）；
   - 根据作者亲身实测经验，对 **GPT 6 及以上模型**，除**代码实现与数学分析**外请谨慎用于其他工作（尤其不要让它担任主控 Agent），建议将它们专注安排在 `coder` 或数理攻坚席位上。

---

## 三种导入与创建方式

### 1. 通过自然语言委托 `ask_jaxon` 创建或派生（推荐）
```json
{
  "text": "请参考 /path/to/jaxon-agents/examples/agents/planner 目录下的配置，帮我创建 planner、coder、reviewer 三个预设，并结合当前可用连接为它们绑定合适的模型。"
}
```
或者在需要定制不同职责说明、不同工具集或不同连接时，基于已有就绪预设秒级克隆新角色变体（模型与连接未变时直接继承 `ready` 状态）：
```json
{
  "source": "coder",
  "name": "coder-alt",
  "description": "第二路并行编码成员"
}
```

### 2. 通过 MCP 工具 `agent_create` 直接创建
- **创建只读评审预设（`reviewer`）**：
```json
{
  "name": "reviewer",
  "description": "独立交叉评审",
  "thinking": "high",
  "tools": ["read", "grep", "find", "ls"],
  "instructions": "...(读取 examples/agents/reviewer/APPEND_SYSTEM.md)...",
  "files": {
    "mcp.json": "...(读取 examples/agents/reviewer/mcp.json)..."
  }
}
```
- **创建本地免凭据预设（`local-qwen`）**：
```json
{
  "name": "local-qwen",
  "description": "本地免凭据推理编码预设（Ollama / vLLM 127.0.0.1 OpenAI-Compatible）",
  "provider": "local-ollama",
  "model": "qwen2.5-coder:32b",
  "thinking": "medium",
  "tools": ["read", "edit", "write", "bash", "grep", "find", "ls"],
  "instructions": "...(读取 examples/agents/local-qwen/APPEND_SYSTEM.md)...",
  "files": {
    "models.json": "...(读取 examples/agents/local-qwen/models.json)..."
  }
}
```

### 3. 通过 Web 控制台可视化配置
运行 `node dist/index.js console` 打开控制台：在 **Connections** 页管理 OAuth / API / Custom 连接，在 **Agents** 页新建或编辑预设的模型绑定、工具集、思考等级与高级文件（`APPEND_SYSTEM.md`、`models.json`、`mcp.json`）。
