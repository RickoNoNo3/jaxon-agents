# `local-qwen` 预设示例：本机 `127.0.0.1` 免凭据推理端点（Ollama / vLLM）

> 所属分类：[`examples/agents/`](../README.md) · 同目录文件：[`DESCRIPTION`](./DESCRIPTION) · [`APPEND_SYSTEM.md`](./APPEND_SYSTEM.md) · [`settings.json`](./settings.json) · [`models.json`](./models.json)

---

## ① 为什么团队结构中需要本地免凭据角色？

在真实研发团队中，并非所有席位都需要消耗昂贵的云端商业 API 配额，也并非所有代码都允许发往公网：
1. **隐私与离线合规场景**：涉及内网核心资产或无外网环境时，需要完全运行在本机回环地址（`127.0.0.1`）上的本地开源模型承担编码与分析；
2. **高频低成本辅助席位**：在云端主力模型（如 `planner`、`reviewer`）之外，配置一个基于本机 Ollama、vLLM、LM Studio 或 llama.cpp 的零成本编码/检索席位，可随时处理日常重构、模块草拟或批量代码扫描。

---

## ② 为什么用 JaXon 能良好实现本地免凭据接入？

普通多智能体工具往往强制要求所有模型先配置 API Key，否则拒绝启动。而 JaXon 在就绪状态机（Readiness Service）中专门设计了**本机免凭据端点直通机制**：
- 当预设包含自定义 `models.json`，且其 `defaultProvider` 对应的 `baseUrl` 指向本机环回地址（`127.0.0.1`、`localhost` 或 `[::1]`）且未配置鉴权头时，系统自动识别其为**免凭据本地端点**；
- 此时该预设**无需绑定任何 `connection`**（`connection: null`），也不会被置为 `degraded`，而是直接排队执行真实的 `Pi` 一次性就绪探针（`pi --print --no-session ...`）；
- 只要本机推理服务正在运行并返回响应，预设即刻转为 `ready`，可与其它云端 OAuth / API 角色在同一座 Station 内无缝协同。

---

## ③ 为什么 `local-qwen` 是这样设计的身份与配置？

- **模型路由声明（[`models.json`](./models.json)）**：
  - 定义提供商 ID 为 `local-ollama`，`baseUrl` 指向 `"http://127.0.0.1:11434/v1"`，协议类型为 `"openai-completions"`（兼容 Ollama、vLLM、LM Studio、llama.cpp 的 `/v1/chat/completions` 接口）；
  - 声明模型 `qwen2.5-coder:32b` 及其 `contextWindow`（`131072`）与 `maxTokens`（`8192`）。
- **运行参数与工具集（[`settings.json`](./settings.json)）**：
  - `defaultProvider: "local-ollama"` 与 `defaultModel: "qwen2.5-coder:32b"`，与 `models.json` 严格对齐；
  - `defaultThinkingLevel: "medium"`：兼顾本机显卡推理吞吐率与代码生成质量，避免过高思考预算拖慢本地首字与完整轮次耗时；
  - `defaultTools: ["read", "edit", "write", "bash", "grep", "find", "ls"]`：赋予完整的工作区文件读写与命令执行能力。
- **系统提示（[`APPEND_SYSTEM.md`](./APPEND_SYSTEM.md)）**：
  - 简洁明了地要求按 `<master_board>` 与派单指令完成工作区编码或分析，并在 Station 模式下将关键进展与结论写入个人看板。

---

## ④ 具体怎么设计、有什么值得注意？

1. **先拉取模型并启动本地服务，再执行 `agent_test`**：
   - 以 Ollama 为例，先在本机执行 `ollama pull qwen2.5-coder:32b` 并确保 `127.0.0.1:11434` 处于监听状态；
   - 若创建预设时本地服务尚未启动，预设状态会显示为 `test_failed`；启动本地服务后，调用一次 `agent_test(name="local-qwen")`（或在控制台点击测试）即可立刻转为 `ready`。
2. **切换为 vLLM 或其他本地模型**：
   - 只需修改 `models.json` 中的 `baseUrl`（例如 vLLM 默认的 `http://127.0.0.1:8000/v1`）以及 `models[0].id` 与 `settings.json` 中的 `defaultModel`，保持两者名称一致即可。
3. **本地地址安全边界**：
   - 只有指向 `127.0.0.1`、`localhost` 或 `[::1]` 的端点才享受免 Connection 直通；若指向局域网其他机器或公网网关，请使用 Custom 连接（见 [`custom-gateway`](../custom-gateway/)）以纳入统一状态管理。
