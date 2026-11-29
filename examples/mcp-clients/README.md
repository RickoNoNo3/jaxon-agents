# MCP 客户端接入配置详解 (MCP Clients)

> 所属分类：[`examples/`](../README.md) · 配置文件：[`claude-code.json`](./claude-code.json) · [`codex.toml`](./codex.toml) · [`opencode.json`](./opencode.json)

本目录提供把**你的Agent应用**（如 **Claude Code**、**Codex**、**OpenCode**）通过 MCP（让 AI 客户端调用外部工具的统一接口）接入 **JaXon Agents** 担任主控的现成配置。

> 💡 **推荐方式（交给 AI 自动完成）**：直接把本仓库路径发给你的Agent应用，让它帮你完成构建、替换真实路径并写入对应客户端配置文件。

---

## ① 为什么接你现有的Agent应用：「老板是老板，员工是员工」

很多多智能体工具把你锁进一个封闭聊天界面，窗口一关，上下文全丢。  
**老板可以换，员工要一如既往稳步前行**：
- **老板（你的Agent应用 / 主控）**＝ 你手头的 Claude Code、Codex 或 OpenCode；
- **员工（子智能体成员）**＝ 常驻后台独立运行的 `planner`、`coder`、`reviewer` 等角色。

就算你的终端重启、断连，甚至中途从 Claude Code 换到 OpenCode 继续指挥，后台团队的对话记录、共享看板和工作区都不会中断。

---

## ② 背后两层架构：为什么断连也能继续跑

1. **前端轻中继**：配置里启动的 `node /path/to/jaxon-agents/dist/index.js` 只负责把请求转发给后台，随客户端生灭，不保存任务状态。
2. **后台常驻守护进程**：本机唯一后台主服务持有所有子智能体会话、共享看板和 `127.0.0.1` Web 控制台，支持多个你的Agent应用同时连入。
3. **长任务不被客户端误杀**：后台服务会定期向客户端推送进度心跳，并在成员写看板、发同级提醒 `cue`、首次写文件或报错等检查点即时唤醒主控（底层参数契约见 [`README.agent.md` `§6`](../../README.agent.md)）。

---

## ③ 三个客户端配置差异一览

| 配置文件 | 适用客户端 | 默认配置文件位置 | 关键设置说明 |
|---|---|---|---|
| [`claude-code.json`](./claude-code.json) | **Claude Code** | `~/.claude.json` 或项目根目录 `.mcp.json` | 标准 `stdio` 接入 `node /path/to/jaxon-agents/dist/index.js` |
| [`codex.toml`](./codex.toml) | **OpenAI Codex CLI** | `~/.codex/config.toml` | 设置 `tool_timeout_sec = 1800`（30 分钟），防止长任务被提前掐断 |
| [`opencode.json`](./opencode.json) | **OpenCode V2** | `~/.config/opencode/opencode.json` 或项目级 `.opencode.json` | 使用 `"type": "local"` 命令数组并设置 `timeout.execution = 1800000`（30 分钟） |

---

## ④ 接入与启动步骤

1. **完成构建并挂载配置（二选一）**：
   - **AI 自动配置（推荐）**：把仓库路径和本目录交给你的Agent应用，让它运行一次 `./init.sh`（Windows 为 `node scripts/init.mjs`），把模板里的 `/path/to/jaxon-agents` 替换成真实绝对路径后写入客户端配置；
   - **手动配置**：先在仓库根目录运行 `./init.sh` 生成 `dist/index.js`，再把对应配置模板中的 `/path/to/jaxon-agents` 改为你本机实际路径（若全局安装也可直接用 `jaxon-agents` 命令）。
2. **长超时设置不会拖慢日常响应**：
   主控等待子智能体时，遇到写看板、喊同事或轮次结束会 `< 1 s` 提前返回；把客户端超时设成 30 分钟只是为了避免长编码或长推理任务被误掐断。即使客户端侧意外超时，主控带原游标 `cursor` 续读也不会漏消息。
3. **验证工具已就绪**：
   重启你的Agent应用后，确认 `jaxon-agents` MCP 服务已连上，且包含完整的 **28 个工具**（会话 8 + 内置管家 2 + 预设 7 + 连接与状态 2 + Station 与看板 9，完整契约见 [`README.agent.md` `§2`](../../README.agent.md)）。
4. **冷启动一次绑定 `JaXon`（`init_jaxon`）**：
   在本地 Web 控制台 **Connections** 页填好模型凭据（或准备本机 `127.0.0.1` 免凭据推理端点）后，直接向你的Agent应用提需求即可——主控会自动调用 `connection_list` 和一次 `init_jaxon` 完成内置管家 `JaXon` 的模型绑定与可用性探测（无需再去 **Agents** 页手动绑定），之后统一通过 `ask_jaxon` 管理角色和协作站。
