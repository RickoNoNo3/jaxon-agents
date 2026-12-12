# `custom-gateway` 预设示例：企业级 / 第三方 Custom 兼容协议网关

> 所属分类：[`examples/agents/`](../README.md) · 同目录文件：[`DESCRIPTION`](./DESCRIPTION) · [`APPEND_SYSTEM.md`](./APPEND_SYSTEM.md) · [`settings.json`](./settings.json) · [`models.json`](./models.json)

---

## ① Custom 兼容协议网关的适用场景：企业统一路由与私有集群

在实际生产环境中，团队的模型来源往往不止官方直连：
1. **企业统一 AI 网关与合规审计**：公司内部通过统一的 API Gateway（如 LiteLLM、OneAPI、Kong 或自研网关）分发 DeepSeek、Claude、GPT 或内部微调模型；
2. **第三方中转与私有化推理集群**：团队使用第三方高可用路由或内网 GPU 集群部署的 vLLM / SGLang 服务，这些端点遵循标准的 **OpenAI（`openai-completions`）**、**Anthropic（`anthropic-messages`）** 或 **Google（`google-generative-ai`）** 协议，但拥有自定义的 `baseUrl`、`provider` 名称与 `modelId`。

`custom-gateway` 示例展示了如何将任意兼容这三大协议的自定义端点接入 JaXon，作为团队中的标准角色参与协作。

---

## ② JaXon 自动合成 `models.json` 与密钥物理隔离机制

- **一行表单自动合成 `models.json`**：当用户在 Web 控制台 **Connections** 页选择 `Custom`，填入兼容协议（`openai` / `anthropic` / `google`）、API URL、模型 ID、提供商 ID 与 API Key，并在 **Agents** 页将该连接绑定到预设时，守护进程的 `revisionForConnection()` 会**自动生成同构的 `models.json` 并同步 `settings.json`**。
- **配置与密钥物理隔离**：预设目录下的 `models.json` 只记录 `baseUrl`、`api` 协议类型与模型元数据（可安全纳入版本管理或作为示例分享），而真实的 API Key 始终以 `0600` 权限锁在 `state/connections/<connection_id>/auth.json` 中，永不进入模型上下文或预设文件。
- **与内置连接同等的门禁、续做保护与原地换源**：若网关 Key 过期或未配置，派单时会统一触发标准的 `NEEDS_HUMAN_AUTH` 门禁并返回 `resume` 原参恢复载荷；同时支持通过 `agent_update` 原地切换运行中会话到该网关连接（全局 Promise 下 `apply_to_sessions="all"` 作用于站外会话，站内会话需经对应 Station Promise 显式指定 `session_id[]`）。

---

## ③ 提供商与协议映射配置细节

- **提供商与协议映射（[`models.json`](./models.json) + [`settings.json`](./settings.json)）**：
  - `settings.json` 声明 `defaultProvider: "corp-gateway"`、`defaultModel: "deepseek-v3"`；
  - `models.json` 声明 `providers["corp-gateway"]`，其中 `baseUrl` 为 `"https://llm-gateway.example.com/v1"`，`api` 为 `"openai-completions"`（若网关走 Anthropic Messages 协议则为 `"anthropic-messages"`，走 Gemini 协议则为 `"google-generative-ai"`）。
- **工具集与推理配置（[`settings.json`](./settings.json)）**：
  - 开启 `defaultThinkingLevel: "high"` 与全套工作区工具 `["read", "edit", "write", "bash", "grep", "find", "ls"]`，使其既可担任主力编码员，也可担任规划或分析角色。

---

## ④ 落地与排障注意事项

1. **优先通过控制台 Custom 连接自动生成，而非手写密钥**：
   - 不要在 `models.json` 中硬编码任何明文 `apiKey` 或私有 Header；
   - 正确做法是在 Web 控制台 **Connections** 页面新建 `Custom` 连接填入 API Key，再将该连接绑定到预设，让系统自动生成并维护 `models.json`。
2. **`baseUrl` 路径后缀对齐协议习惯**：
   - 对于 `openai` 兼容协议，`baseUrl` 通常以 `/v1` 结尾（如 `https://llm-gateway.example.com/v1`）；
   - 绑定连接后，系统会自动运行真实 `Pi` 就绪探针，若路径或模型 ID 填写有误，可在控制台立即看到具体的探测报错信息并修正。
