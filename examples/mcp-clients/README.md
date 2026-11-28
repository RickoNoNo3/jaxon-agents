# MCP 客户端接入配置详解 (MCP Clients)

> 所属分类：[`examples/`](../README.md) · 配置文件：[`claude-code.json`](./claude-code.json) · [`codex.toml`](./codex.toml) · [`opencode.json`](./opencode.json)

本目录提供将你日常使用的编码 CLI（**Claude Code**、**Codex**、**OpenCode**）挂载为 **JaXon Agents** 主控（`master`）的标准配置文件。

---

## ① 为什么主控接入层是这样设计的（老板是老板，员工是员工）？

许多多智能体工具试图把用户锁进一个封闭的自研聊天界面里，一旦关闭窗口或切换工具，整个团队的上下文就随之归零。
而在真实的工程团队中，**老板可以换，员工要一如既往稳步前行**：
- 你日常最顺手的人机交互软件（无论是 Claude Code、Codex 还是 OpenCode）就是天生的**主控（`master`）**；
- 协作站里的子智能体成员（`planner`、`coder`、`reviewer` 等）则应当拥有稳定延续的后台席位——即使主控终端重启、断连，或者你中途从 Claude Code 切换到 OpenCode 继续指挥，所有成员的持久会话（`session.jsonl`）、案头看板（`<your_board>`）与子工作区都必须毫发无损地继续运转。

---

## ② 为什么用 JaXon 的「薄中继 + 常驻守护进程」架构能良好实现？

为了实现真正的主控无关（Lead-Agnostic）与现场持久化，`jaxon-agents` 将运行态拆分为两层：
1. **前端 `stdio` 薄中继（Relay）**：你在客户端配置中指向的 `node /path/to/jaxon-agents/dist/index.js` 只是一个极轻量的 MCP `stdio` 中继进程，负责把主控 CLI 的 MCP 请求转发给本机后台守护进程；
2. **后台单例常驻守护进程（Daemon）**：全机唯一的后台守护进程持有所有 `Pi` 子智能体会话、看板状态机与 `127.0.0.1` Web 控制台。多个 MCP 客户端可同时接入同一个守护进程；主控 CLI 退出时仅关闭薄中继，后台正在运行的子智能体轮次完全不受影响。
3. **长轮询进度心跳防断连**：当主控发起长耗时等待（如 `session_read(wait_ms=180000)`）且客户端附带 `_meta.progressToken` 时，守护进程会**每 15 秒**主动推送一次 `notifications/progress`（内含 `turn_progress` 实时工具调用统计），配合客户端的超时重置机制可平稳跨越多分钟的重度编码或构建轮次。

---

## ③ 三个客户端配置的设计要点与差异

| 配置文件 | 适用客户端 | 默认配置文件位置 | 超时配置字段与设计说明 |
|---|---|---|---|
| [`claude-code.json`](./claude-code.json) | **Claude Code** | `~/.claude.json` 或项目根目录 `.mcp.json` | 使用标准 `"type": "stdio"` 挂载 `node /path/to/jaxon-agents/dist/index.js` |
| [`codex.toml`](./codex.toml) | **OpenAI Codex CLI** | `~/.codex/config.toml` | 显式设置 `tool_timeout_sec = 1800`（30 分钟），防止子智能体在长轮次编码时被客户端提前掐断 |
| [`opencode.json`](./opencode.json) | **OpenCode V2** | `~/.config/opencode/opencode.json` 或项目级 `.opencode.json` | 使用 `"type": "local"` 数组命令格式，并设置 `timeout.execution = 1800000`（1800 秒 / 30 分钟） |

---

## ④ 具体怎么配置、有什么值得注意？

1. **先完成构建再挂载**：
   首次拉取源码仓库后，请先运行 `./init.sh`（或 `npm ci && npm run build`）生成 `dist/index.js`，并将配置文件中的 `/path/to/jaxon-agents` 替换为你本机仓库的实际绝对路径（若通过全局安装，也可直接使用可执行命令 `jaxon-agents`）。
2. **长轮询超时与幂等续读**：
   - `session_read` 与 `agent_test` 的 `wait_ms` 在子智能体轮次结束时会**毫秒级提前返回**（`session_list` 则为立即返回的纯集体状态快照），因此把客户端工具超时设大（如 `1800s`）不会增加正常等待时间，只会避免重度任务被客户端误杀；
   - 即便某次等待因客户端超时中断，主控也只需携带上一次返回的同一个 `cursor` 重新调用 `session_read`，增量历史消息不重不漏。
3. **验证接入是否就绪**：
   启动编码 CLI 后，确认 `jaxon-agents` MCP 服务已连接且工具列表包含完整的 **27 个工具**（会话 8 + 内置管家 1 + 预设 7 + 连接与状态 2 + Station 与看板 9，权威契约见 [`Manual for Master Agents` (`README.agent.md` `§2`)](../../README.agent.md)），主控上下文会自动收到 `SERVER_INSTRUCTIONS` 协同规范。
