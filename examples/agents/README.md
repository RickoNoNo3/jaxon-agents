# Agent 预设示例 (Agent Presets)

每个被 **JaXon Agents** 托管的预设（`agents/<name>/`）都是一个自包含、不可变版本化的 **Pi 原生配置目录**。模型差异完全收敛在配置层，凭据则通过抽象的 **连接（Connection）** 安全共享，**任何预设文件均不包含 API Key 或 OAuth 令牌**。

---

## 示例预设一览

| 目录 | 预设名 | `defaultProvider` / `defaultModel` | 工具权限 | 核心特性与用途 |
|---|---|---|---|---|
| [`planner/`](./planner/) | `planner` | 自选 | 全读写 + `context7` MCP | 负责复杂系统调研、编写与修订实施计划 `PLAN.md` |
| [`coder/`](./coder/) | `coder` | 自选 | 全读写 + `context7` MCP | 按定稿 `PLAN.md` 实现生产代码 |
| [`reviewer/`](./reviewer/) | `reviewer` | 自选 | **只读** (`read, grep, find, ls`) | 独立交叉评审，结合定稿计划、代码与看板记录逐项给出结论 |
| [`local-qwen/`](./local-qwen/) | `local-qwen` | `local-ollama` / `qwen2.5-coder:32b` | 全读写 | **本地免凭据端点**：通过 `models.json` 指向 `http://127.0.0.1:11434/v1`，无需绑定任何 Connection 即可直接通过真实就绪检测并运行 |
| [`custom-gateway/`](./custom-gateway/) | `custom-gateway` | `corp-gateway` / `deepseek-v3` | 全读写 | **Custom 自定义端点范本**：展示绑定 Custom 连接（OpenAI / Anthropic / Google 兼容协议）时自动生成的 `models.json` 结构 |

---

## 三种导入与创建方式

### 1. 通过 MCP 工具 `agent_create` 直接创建

- **创建普通预设（创建后在控制台选择模型并绑定连接）**：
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
> **就绪状态行为**：由于 `models.json` 显式声明了 `http://127.0.0.1:11434/v1` 且不含任何鉴权头，系统识别其为**本地免凭据端点**，不会标记为 `degraded`，而是直接排队执行真实 Pi 就绪检测（`pi --print --no-session ... "Reply with OK."`）。若本地推理服务未启动，状态为 `test_failed`；启动本地服务后调用 `agent_test(name="local-qwen")` 即可转为 `ready`。

### 2. 通过 `ask_jaxon` 自然语言创建或复制变体

```json
{
  "text": "请参考 /path/to/jaxon-agents/examples/agents/planner 目录下的配置文件，帮我创建名为 planner 的预设，并询问我要使用的模型与连接。"
}
```
或者基于已有就绪预设秒级克隆变体（共享连接并直接继承 `ready` 状态）：
```json
{
  "source": "coder",
  "name": "coder-alt",
  "description": "第二路并行编码成员"
}
```

### 3. 通过 Web 控制台（支持高级文件编辑与 Custom 连接生成）

1. 运行 `node dist/index.js console` 获取 `console_url`（默认 `http://127.0.0.1:7391`）并在浏览器打开。
2. 若使用 **Custom 网关**（如 `custom-gateway`）：先在 **Connections（连接）** 页选择 `Custom` 单选项，填入兼容协议（`openai` / `anthropic` / `google`）、API URL（如 `https://llm-gateway.example.com/v1`）、模型 ID（`deepseek-v3`）、Provider ID（`corp-gateway`）、标签与 API Key。
3. 在 **Agents（预设）** 页新建预设或进入已有预设的 **高级（Advanced）** 区域，直接粘贴 `settings.json`、`models.json`、`mcp.json` 与 `APPEND_SYSTEM.md`，保存后自动发布新不可变版本 `rev_xxxx`。将 Custom 连接绑定到预设时，系统会自动生成并同步对应的 `models.json`。
