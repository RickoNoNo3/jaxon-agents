# JaXon Agents 实战示例库 (Examples)

> 🌐 [**English README (`README.md`)**](../README.md) · [**简体中文 README (`README.zh-CN.md`)**](../README.zh-CN.md) · 🤖 [**智能体手册 (`README.agent.md`)**](../README.agent.md)

本目录收录了 **JaXon Agents** 在真实工程环境中的客户端接入配置、多 Agent 协作站（Station）拓扑模板、Agent 预设（含本地免凭据推理端点与企业级 Custom 网关）以及端到端 MCP 调度轨迹。

> 所有示例均已严格脱敏，不含任何本机路径、私有连接 ID 或真实 API 密钥，可直接复制或通过工具导入使用。

---

## 目录导航

| 目录 | 核心内容 | 适用场景 |
|---|---|---|
| [`mcp-clients/`](./mcp-clients/) | **Codex**、**OpenCode**、**Claude Code** 标准接入配置 | 将 `jaxon-agents` 挂载为主控 Agent 的 MCP Server，解锁全部 25 个多 Agent 协同工具 |
| [`stations/`](./stations/) | **3 种典型协作站拓扑**：<br>• `dev-loop`（规划 → 编码 → 交叉评审闭环）<br>• `parallel-coders`（双编码模块并行 + 汇合评审）<br>• `research-writer`（深度调研 → 技术主笔 → 契约审校） | 用纯自然语言 `STATION.md` + 极简成员名单 `station.json` 驱动任意动态有环流程 |
| [`agents/`](./agents/) | **5 种开箱参考预设**：<br>• `planner`（架构规划与定稿）<br>• `coder`（主力生产编码 + `context7` MCP）<br>• `reviewer`（只读独立交叉评审）<br>• `local-qwen`（**本地免凭据端点**：Ollama / vLLM）<br>• `custom-gateway`（**Custom 协议网关** `models.json` 范本） | 通过 `agent_create`、`ask_jaxon` 或 Web 控制台快速构建隔离的专属子 Agent |
| [`workflows/`](./workflows/) | **端到端 MCP 调用轨迹实录**：<br>• [`01-dev-loop-e2e.md`](./workflows/01-dev-loop-e2e.md)（含冷启动、并行派单、阻塞回环与评审返工）<br>• [`02-human-auth-and-roster-switch.md`](./workflows/02-human-auth-and-roster-switch.md)（含 `NEEDS_HUMAN_AUTH` 原参续做与激活期排队增减员） | 供开发者与主控 Agent 理解非阻塞派单、自适应长轮询与看板同步的最佳实践 |
