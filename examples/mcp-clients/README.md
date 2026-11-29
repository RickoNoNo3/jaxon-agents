# MCP 客户端接入配置详解 (MCP Clients)

> 所属分类：[`examples/`](../README.md) · 配置文件：[`claude-code.json`](./claude-code.json) · [`codex.toml`](./codex.toml) · [`opencode.json`](./opencode.json)

本目录提供将你日常使用的编码 CLI（**Claude Code**、**Codex**、**OpenCode**）挂载为 **JaXon Agents** 主控（`master`）的标准配置文件。

> 💡 **一句话交给 AI 自动配**：你无需手动复制粘贴这些配置文件——直接把仓库地址发给你的编码 CLI，让它参照本目录自动挂载即可。

---

## ① 主控接入层设计理念：老板是老板，员工是员工

许多多智能体工具试图把用户锁进一个封闭的自研聊天界面里，一旦关闭窗口或切换工具，整个团队的上下文就随之归零。
而在真实的工程团队中，**老板可以换，员工要一如既往稳步前行**：
- 你日常顺手的人机交互软件（无论是 Claude Code、Codex 还是 OpenCode）就是天生的**主控（`master`）**；
- 协作站里的子智能体成员（`planner`、`coder`、`reviewer` 等）则拥有常驻后台的持久化会话——即使主控终端重启、断连，或者你中途从 Claude Code 切换到 OpenCode 继续指挥，所有成员的持久会话（`session.jsonl`）、案头看板（`<your_board>`）与子工作区都会继续运转。

---

## ② 「薄中继 + 常驻守护进程」双层架构

为了实现主控无关（Master-Agnostic）与现场持久化，`jaxon-agents` 将运行态拆分为两层：
1. **前端 `stdio` 薄中继（Relay）**：你在客户端配置中指向的 `node /path/to/jaxon-agents/dist/index.js` 是一个轻量的 MCP `stdio` 中继进程，负责把主控 CLI 的 MCP 请求转发给本机后台守护进程；
2. **后台单例常驻守护进程（Daemon）**：本机单例后台守护进程持有所有 `Pi` 子智能体会话、看板状态机与 `127.0.0.1` Web 控制台。多个 MCP 客户端可同时接入同一个守护进程；主控 CLI 退出时仅关闭薄中继，后台正在运行的子智能体轮次不受影响。
3. **事件级 `checkpoint` 等待与进度心跳防断连**：当主控发起 `session_read(wait_ms)`（单次上限 `MAX_WAIT_MS = 240000` ms / 240 秒，默认 `wait_until="checkpoint"` 在看板更新、发 `cue`、首次写文件、每 3 步工具、报错偏航或同站异动时 `< 1 s` 即时返回）且客户端附带 `_meta.progressToken` 时，守护进程会定期推送 `notifications/progress`（内含实时 `turn_progress`，且模型 `thinking` 流式增量与输出流同步刷新 `last_output_age_ms`），平稳跨越多分钟的重度推理或编码轮次。

---

## ③ 三个客户端配置的设计要点与差异

| 配置文件 | 适用客户端 | 默认配置文件位置 | 超时配置字段与设计说明 |
|---|---|---|---|
| [`claude-code.json`](./claude-code.json) | **Claude Code** | `~/.claude.json` 或项目根目录 `.mcp.json` | 使用标准 `"type": "stdio"` 挂载 `node /path/to/jaxon-agents/dist/index.js` |
| [`codex.toml`](./codex.toml) | **OpenAI Codex CLI** | `~/.codex/config.toml` | 显式设置 `tool_timeout_sec = 1800`（30 分钟），防止子智能体在长轮次等待时被客户端提前掐断 |
| [`opencode.json`](./opencode.json) | **OpenCode V2** | `~/.config/opencode/opencode.json` 或项目级 `.opencode.json` | 使用 `"type": "local"` 数组命令格式，并设置 `timeout.execution = 1800000`（1800 秒 / 30 分钟） |

---

## ④ 配置步骤与验证方法

1. **先完成构建再挂载**：
   首次拉取源码仓库后，先运行 `./init.sh`（Windows 运行 `node scripts/init.mjs`）生成 `dist/index.js`，并将配置文件中的 `/path/to/jaxon-agents` 替换为你本机仓库的实际绝对路径（若通过全局安装，也可直接使用可执行命令 `jaxon-agents`）。
2. **长轮询超时与游标幂等续读**：
   - `session_read` 在子智能体触发检查点事件或轮次结束时会 **`< 1 s` 提前返回**（`session_list` 则为立即返回的纯集体状态快照），因此把客户端工具超时设大（如 `1800s`）不会增加正常等待时间，只会避免长任务被客户端误杀；
   - 即便某次等待因客户端超时中断，主控也只需携带上一次返回的同一个 `cursor` 重新调用 `session_read`，增量历史消息不重不漏。
3. **验证接入是否就绪**：
   启动编码 CLI 后，确认 `jaxon-agents` MCP 服务已连接且工具列表包含完整的 **27 个工具**（会话 8 + 内置管家 1 + 预设 7 + 连接与状态 2 + Station 与看板 9，权威契约见 [`Manual for Master Agents` (`README.agent.md` `§2`)](../../README.agent.md)），主控上下文会自动收到 `SERVER_INSTRUCTIONS` 协同规范。
