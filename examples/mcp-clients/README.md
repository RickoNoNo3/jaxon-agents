# MCP 客户端接入配置 (MCP Clients)

`jaxon-agents` 采用 **stdio 薄中继（Relay）+ 常驻守护进程（Daemon）** 架构。任何支持标准 MCP stdio 协议的客户端只需指向构建产物 `<repo>/dist/index.js`（或执行 `npm link` 后的全局命令 `jaxon-agents`）。

多个客户端并发连接时自动共享同一个后台守护进程；客户端退出不会中断正在运行的子 Agent 会话。

---

## 配置文件一览

- [`codex.toml`](./codex.toml) — OpenAI Codex CLI (`~/.codex/config.toml`)
- [`opencode.json`](./opencode.json) — OpenCode (`~/.config/opencode/opencode.json` 或项目级 `.opencode.json`)
- [`claude-code.json`](./claude-code.json) — Claude Code (`~/.claude.json` 或项目级 `.mcp.json`)

---

## 关键配置项说明

1. **命令路径必须指向 `dist/index.js`**：
   首次拉取仓库后请先运行 `./init.sh`（或 `npm ci && npm run build`）生成 `dist/`。请将配置中的 `/path/to/jaxon-agents` 替换为你本机仓库的实际绝对路径。
2. **工具调用超时（Tool Timeout）与进度重置**：
   - `session_read`、`session_list` 与 `agent_test` 支持不设上限的 `wait_ms` 长轮询（子 Agent 轮次一旦结束即在毫秒级提前返回）。
   - 当客户端在请求中附带 `_meta.progressToken` 时，`jaxon-agents` 会在等待期间**每 15 秒**主动发送一次 `notifications/progress`（包含当前状态与 `turn_progress` 摘要）。
   - **强烈建议**：在客户端中开启“收到进度通知即重置超时”，或将 MCP 工具调用超时设为较大值（如 Codex 的 `tool_timeout_sec = 1800`、OpenCode V2 `mcp.servers.<name>.timeout.execution = 1800000`）。即使客户端超时中断了等待，主控 Agent 也只需携带同一个 `cursor` 重新调用 `session_read`，历史增量不重不漏。
3. **验证接入是否成功**：
   启动客户端后，检查 MCP 工具列表应恰好包含 **25 个工具**（17 个基础会话/预设/连接/状态工具 + 8 个 Station 与看板工具），且客户端上下文会自动注入 `jaxon-agents` 的 `SERVER_INSTRUCTIONS` 调度规范。
