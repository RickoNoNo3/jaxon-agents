# JaXon Agents 实战示例库 (Examples)

> 🌐 [**English README (`README.md`)**](../README.md) · [**简体中文 README (`README.zh.md`)**](../README.zh.md) · 🤖 [**Manual for Master Agents (`README.agent.md`)**](../README.agent.md)

**JaXon Agents** 让你的Agent应用（Claude Code、Codex、OpenCode）在后台带起一支各司其职的 AI 角色团队，在共享白板（看板）上分工接力。  
本目录收录可直接复用的**协作站（Station）**团队模板、角色预设、调度轨迹和客户端配置，与主 README 中的 [`dev-loop` 典型示例](../README.zh.md#examples) 对应。

> 所有示例均已脱敏，不含本机个人路径或密钥。你不需要手动复制配置——在本地 Web 控制台 **Connections** 页填好凭据（或用本机 `127.0.0.1` 免凭据模型）后，用一句自然语言就能导入并跑起来。

---

## 先分清两个入口：问你的Agent应用 vs 问 JaXon

| 入口 | 它是谁 | 什么时候找它 | 怎么开口 |
|---|---|---|---|
| **🗣️ 问你的Agent应用（Master）** | 你正在用的 Claude Code / Codex / OpenCode 等客户端 | **做具体项目任务**（写功能、修 Bug、做评审） | 直接在客户端对话框下达需求 |
| **🎩 问 JaXon** | 运行在后台的**内置团队管家**（专管角色与团队配置） | **建/改角色预设、换模型、调整团队成员** | 在 Web 控制台打开 **Ask JaXon**，或让你的Agent应用转达 |

> **冷启动提示**：首次使用新实例时，你的Agent应用会自动调用一次 `init_jaxon` 为内置管家 `JaXon` 绑定模型（云端模型走 **Connections** 页凭据，本机 `127.0.0.1` 模型可直接免凭据绑定），无需再去 **Agents** 页手动配置。

### 一句话直接导入示例

- **发给你的Agent应用**（带团队干活）：
  ```text
  请让内置管家 JaXon 参考 /path/to/jaxon-agents/examples 创建 dev-loop 协作站及所需角色预设，并带领团队在 /path/to/your-project 完成：<你的需求>
  ```
- **发给 JaXon**（只建配置）：
  ```text
  请读取 examples/stations/parallel-coders 和 examples/agents 下的配置，帮我创建 planner、coder、coder-alt、reviewer 预设与 parallel-coders 协作站。
  ```

---

## 目录导航

| 目录 | 包含示例 | 解决什么问题 |
|---|---|---|
| [`stations/`](./stations/) | • [`dev-loop/`](./stations/dev-loop/)（示例一：规划 ⇄ 编码 ⇄ 测试 ⇄ 独立评审）<br>• [`parallel-coders/`](./stations/parallel-coders/)（示例二：契约先行 + 双路并行编码 + 汇合评审）<br>• [`research-writer/`](./stations/research-writer/)（示例三：调研定基准 → 主笔 → 只读核对） | 为不同任务拆出合适分工，靠共享看板和同级提醒支持打回返工与并行协作 |
| [`agents/`](./agents/) | • [`planner/`](./agents/planner/)（规划员）<br>• [`coder/`](./agents/coder/)（编码员）<br>• [`reviewer/`](./agents/reviewer/)（纯只读评审）<br>• [`tester/`](./agents/tester/)（隔离测试与验收）<br>• [`local-qwen/`](./agents/local-qwen/)（本机 `127.0.0.1` 免凭据 Ollama / vLLM）<br>• [`custom-gateway/`](./agents/custom-gateway/)（企业或第三方兼容网关） | 给每个角色分别配好模型、提示词、工具权限、记忆方式与会话换用策略 |
| [`workflows/`](./workflows/) | • [`01-dev-loop-e2e.md`](./workflows/01-dev-loop-e2e.md)（有环研发全流程轨迹）<br>• [`02-human-auth-and-roster-switch.md`](./workflows/02-human-auth-and-roster-switch.md)（缺凭据续做与中途动态换阵） | 展示主控 Agent 在实战中如何与后台团队交接（含完整 MCP 请求与返回示例） |
| [`mcp-clients/`](./mcp-clients/) | • [`claude-code.json`](./mcp-clients/claude-code.json)（Claude Code）<br>• [`codex.toml`](./mcp-clients/codex.toml)（Codex CLI）<br>• [`opencode.json`](./mcp-clients/opencode.json)（OpenCode V2） | 把你的Agent应用接成主控，避免长任务超时断连 |

---

## 每个示例怎么读：四层结构说明

本目录下每个示例都按同样四步组织（底层协议与参数细节见 [`README.agent.md`](../README.agent.md) 与 [`workflows/`](./workflows/)）：

1. **① 为什么这样分工**：先看任务哪里容易出错（如一边改计划一边写代码、或自己审自己），再拆出对应角色和返工流向。
2. **② JaXon 怎样支撑团队运转**：
   - **共享看板 + 三项协作习惯**：成员开工先写看板说明做法；写完或遇阻时发 `cue` 直接喊同事来看；职责内发现主控判断有误时直接在看板指出。
   - **派单只给目标 + 纯聊天纠偏**：主控只下达期望目标、必要可观察条件与引用，不微操步骤；你在聊天里亲口指定的字句或命令会原样直达角色，也可在控制台聊天框直接 `steer` 引导。
   - **平等并行与一键克隆**：同一角色可多开并行会话或从历史分叉，各自拥有独立会话看板并支持按角色聚合查阅；需要新配置时可基于现有角色一键克隆。
   - **事件驱动等待**：主控先短等 20–30 秒确认方向，长任务再逐步拉长等待；成员一写看板、发提醒或报错就会立即唤醒主控（详见 [`README.agent.md` `§6`](../README.agent.md)）。
3. **③ 角色如何配置**：说明每个角色选什么模型（云端连接、企业网关或本机 `127.0.0.1` 免凭据端点）、给哪些工具权限，以及何时续用老会话或换新会话（`session_switch`）。
4. **④ 落地步骤与避坑纪律**：给出导入命令、文件修改边界和防死循环规则（如同一问题最多返工两轮）。
