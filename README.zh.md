<div align="center">
  <img src="assets/jaxon-logo.svg" width="80" height="80" alt="JaXon Agents Logo" />
  <h1>JaXon Agents</h1>
  <h2>你的常驻多模型团队</h2>
  <h3>
    <a href="./README.md"><strong>Click to Switch to Full English README</strong></a> &nbsp;｜&nbsp; <strong>简体中文</strong>
  </h3>
  <p>
    <a href="#core-principles"><strong>核心理念</strong></a> · <a href="#quick-start"><strong>快速配置</strong></a> · <a href="#examples"><strong>实战示例</strong></a> · <a href="./README.agent.md"><strong>主控Agent技术手册</strong></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/jaxon-demo.gif" width="100%" alt="示意动画：规划、编码与评审角色在各自看板交接，由你的Agent应用实时调度。" />
</p>
<p align="center">
  <em><strong>角色协同示意动画</strong>：各角色各司其职、按需交接任务，你的Agent应用按现场进展实时进行调度、增删新角色。</em><br/>
  <em><strong>Role-Driven Collaboration Demo</strong>: Roles work while your Agent app steers and maintains.</em>
</p>

---

<h2 id="core-principles">核心设计理念：拒绝死流水线，按现场进展协同</h2>

**JaXon Agents**是运行在本机后台的多模型团队服务。接入任何支持MCP的**Agent应用**作为主控，即可指挥一支各司其职的AI角色团队在共享看板上交接任务、协同工作——不用事先画死流程图。

### 1. 计划永远赶不上变化——不预设死板流程图

![Web控制台中的Station活动图：展示角色活跃状态、会话列表，以及派单、汇报与同级消息线](docs/assets/station-activity.png)

<em><strong>自举开发本项目的真实现场</strong>：Agents实时呈现主控派单、角色汇报与同事间提醒。</em>

> 工作本身会产生新知识，而新知识有资格改写工作原有的边界定义。
>
> **JaXon**拒绝预定的死板流水线与箭头指向，避开看似流畅实则总脱轨的SOP与KPI，专注于目标的理解、研判与实时调整，是谓智能。

- **蓝图还没落地就会过时**：动手前画死流程图，前提是所有边界在开工前都已看清；真实工程一进入代码深水区，总会浮现意料之外的接口缺口与状态边界。硬绑死箭头要么迫使下游将错就错，要么逼着单智能体悄悄降低标准硬凑交差。
- **把“走完流程”当成“解决问题”**：刚性SOP让智能体消耗上下文去应付中间交接仪式，而不是回到真正卡住的环节重新划定边界。
- **让每个角色围绕现实动态调整**：你的Agent应用只给出目标与验收条件，各角色在共享看板写下实际做法与发现，并通过同级提醒直接唤醒相关同事——方案有缺口退回规划，实现或测试有缺陷退回编码，始终贴着真实进展运转。

### 2. 老板是老板，员工是员工——换掉你的Agent应用，后台团队照常干活

> 老板可以换，员工要一如既往稳步前行。当角色接下明确职责、带着延续的过往在案头留存记录并回应同伴期待，才真正拥有自己的位置。

**JaXon**采用主控无关、常驻活跃的MCP架构，任选你喜欢的人机交互软件，子智能体工作区随时继续推进。

- **主控无关**：通过MCP连接，持续管理整座协作站。今天用Claude Code，明天换OpenCode，随时接手同一支团队。
- **关终端不掉线**：角色会话与共享看板**常驻本地磁盘**，随时接入继续工作。

### 3. 三个臭皮匠，顶个诸葛亮——不同角色用不同模型、工具和记忆

> 集思广益不靠给同一个人贴三张标签，而是要给每个角色留出独立生长的空间——接触不同的知识、掌握趁手的工具、养成独立的判断。

**JaXon**为每个角色开放“模型-提示-工具-技能-记忆”全自由的递归自我改进完备链路，让智能生长。

同一协作站可混用**订阅制OAuth**、主流模型**API**，以及**任何自定义兼容网关**，**独立配置每个角色的提示词、工具权限、外部MCP与技能**。

---

<h2 id="quick-start">快速配置</h2>

### 让AI帮你配

**发给你的Agent应用**：

```text
从github.com/rickonono3/jaxon-agents安装MCP并协助我完成配置
```

<details>
<summary><strong>若选择手动配置，请展开：</strong></summary>

- **环境要求**：Linux、macOS或Windows x64，**Node.js`>=22.19.0`**。
- **构建并启动后台服务**：
  ```bash
  git clone https://github.com/RickoNoNo3/jaxon-agents.git
  cd jaxon-agents
  ./init.sh   # Windows PowerShell: node scripts/init.mjs
  ```
  终端会打印本地Web控制台地址，默认`http://127.0.0.1:7391`。
- **MCP配置模板**：[`claude-code.json`](./examples/mcp-clients/claude-code.json) · [`codex.toml`](./examples/mcp-clients/codex.toml) · [`opencode.json`](./examples/mcp-clients/opencode.json)

</details>

### 问问AI，也问问JaXon

- **问你的Agent应用**：直接交代项目目标，由它调用`JaXon`工具，调配角色协作，并按目标推进。
- **问JaXon（Ask JaXon）**：在Web控制台用自然语言增改角色、切换模型、更改设置项，甚至直接目标导向地建立完整协作站。
- **指示各员工Agents**：Web控制台中提供直接在角色会话框发消息实时引导的能力，避免空转。
- **开箱即用示例库**：在随包提供的[`examples/`](./examples/)查看精选的开箱即用实战模板——快速装配角色预设与协作站，并完成主控-角色间磨合。

### 凭据仍完全由你控制

在本地Web控制台的**Connections**页登录OAuth订阅账号或填入API Key。所有凭据仅保存在本机受保护目录，你的Agent应用、`JaXon`与各角色会话只能引用连接名，无法读取明文密钥或增改凭据。

> 作者提醒：实测GPT-6及以上模型建议专用于代码实现与数学分析，其他工作慎用，尤其不要作主控Agent。否则，他会把你的工作区搅成一锅粥。

---

<h2 id="examples">实战示例</h2>

### 典型示例：规划⇄编码⇄测试⇄独立评审

> 目录：[`examples/stations/dev-loop/`](./examples/stations/dev-loop/) · 角色预设：[`planner`](./examples/agents/planner/) · [`coder`](./examples/agents/coder/) · [`tester`](./examples/agents/tester/) · [`reviewer`](./examples/agents/reviewer/) · 调用轨迹：[`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)

#### 为什么拆成四个角色

1. **防编码中途擅改方案**：单会话既做计划又写代码，卡壳时常悄悄降标准或破坏兼容。拆开后**`planner`**管设计，**`coder`**对方案只读——发现方案走不通必须在看板写明卡点停手，退回`planner`改设计。
2. **编码与测试分离，防自己写码自己验的自锁**：让`coder`兼任编写并运行全部验收测试，容易被实现假设同化或反复调宽断言陷入局部自锁。拆出**`tester`**专职在隔离环境执行功能与回归验收，对生产代码只读，测不过直接按归属退回。
3. **防自审盲区与越权改码**：刚写完几百行代码很难审出自己的漏洞；有写权限的评审又爱直接改文件、跳过类型检查。**`reviewer`**换用异构模型且锁死纯只读权限，只能在看板标出「同意/不同意+文件:行号」，按方案问题退回`planner`、按实现问题退回`coder`。

| `dev-loop`角色 | 预设与权限 | 职责与协同 |
|---|---|---|
| **`planner`** | [`examples/agents/planner/`](./examples/agents/planner/)<br>代码读写+官方文档检索 | 调研代码、起草或修订设计方案与验收条件，记录关键决策。 |
| **`coder`** | [`examples/agents/coder/`](./examples/agents/coder/)<br>工作区读写+终端构建检查 | 编写代码，不同时编写测试以避免流程自锁出不来；对定稿方案严格只读；写完代码并跑通类型检查后唤醒`tester`，遇到方案卡点时停手回报。 |
| **`tester`** | [`examples/agents/tester/`](./examples/agents/tester/)<br>主仓源码只读+隔离测试执行 | 在指定隔离环境编写并运行功能与回归测试，将实测结果写入`tester`看板并唤醒`reviewer`（未通过则退回`coder`或`planner`）。 |
| **`reviewer`** | [`examples/agents/reviewer/`](./examples/agents/reviewer/)<br>纯只读文件检索 | 只读核对代码、设计方案与`coder`/`tester`看板；在`reviewer`看板给出「同意/不同意+文件:行号与解释」。 |

#### 怎么跑起来

**发给你的Agent应用**：

```text
请让JaXon参考/path/to/jaxon-agents/examples创建planner、coder、reviewer、tester预设与dev-loop协作站，并带领dev-loop团队在/path/to/your-project完成以下需求的设计、实现、隔离测试与独立评审：<你的需求>
```

1. **主控（`master`）立项**：将目标与约束写入公共主控看板，派出`planner`。
2. **`planner`定稿**：调研代码并写出设计方案；主控在看板锁定方案路径后派出`coder`。
3. **`coder`实现或报卡点**：先写看板后改码，跑通类型检查后直接发同级提醒唤醒`tester`；若方案接口有缺漏，写看板停手交回`planner`。
4. **`tester`隔离测试验收**：对生产代码保持只读，在隔离环境中执行构建与功能/回归测试，将实测结论写入看板并唤醒`reviewer`（未通过则退回`coder`或`planner`）。
5. **`reviewer`只读挑刺**：结合设计方案与`coder`、`tester`看板在看板列出`文件:行号`审阅意见；实现问题退回原`coder`会话续跑，直至全部通过。

---

### 更多随包示例

- **协作站模板**
  - [`examples/stations/dev-loop/`](./examples/stations/dev-loop/)：规划⇄编码⇄测试⇄只读评审闭环，按方案与实现分流回环。
  - [`examples/stations/parallel-coders/`](./examples/stations/parallel-coders/)：契约先行，双路不交集文件并行编码与汇合评审。
  - [`examples/stations/research-writer/`](./examples/stations/research-writer/)：源码契约调研、技术主笔与事实脱敏审校。
- **角色与端点预设**
  - [`planner`](./examples/agents/planner/) · [`coder`](./examples/agents/coder/) · [`reviewer`](./examples/agents/reviewer/) · [`tester`](./examples/agents/tester/)：规划、编码、纯只读评审与隔离测试预设。
  - [`local-qwen`](./examples/agents/local-qwen/)：本机`127.0.0.1`免凭据Ollama/vLLM预设，直连`http://127.0.0.1:11434/v1`。
  - [`custom-gateway`](./examples/agents/custom-gateway/)：OpenAI/Anthropic/Google兼容自定义网关预设。
- **端到端调用轨迹**
  - [`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)：冷启动、编码卡点退回规划、检查点等待与评审返工实录。
  - [`02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md)：缺凭据恢复、角色克隆派生与动态换阵。
- **MCP客户端配置**
  - [`claude-code.json`](./examples/mcp-clients/claude-code.json) · [`codex.toml`](./examples/mcp-clients/codex.toml) · [`opencode.json`](./examples/mcp-clients/opencode.json)

---

## 主控Agent技术手册与常用命令

- **[主控Agent技术手册](./README.agent.md)**：面向主控Agent与工程实现者进行精细阅读的完整MCP工具契约、状态机和内置策略。

```bash
node dist/index.js --help          # 查看可用命令
node dist/index.js console --help  # 查看控制台启动参数
node dist/index.js console         # 确保后台服务运行并打印Web控制台URL
node dist/index.js status          # 以JSON打印后台健康状态、代码指纹与活跃会话统计
npm run typecheck                  # 运行TypeScript类型检查，不改动dist/
npm run build                      # 原子编译src/ -> dist/，后台服务在静默窗口自动热升级
```

