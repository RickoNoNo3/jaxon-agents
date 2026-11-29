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
  <em><strong>角色协同示意动画</strong>：各角色通过共享看板交接，你的Agent应用按现场进展实时调度。</em><br/>
  <em><strong>Role-Driven Collaboration Demo</strong>: Roles hand off on shared boards while your Agent app steers each step live.</em>
</p>

---

<h2 id="core-principles">核心设计理念：拒绝死流水线，按现场进展协同</h2>

**JaXon Agents**是运行在本机后台的常驻多模型团队服务。接入**Claude Code**、**Codex**、**OpenCode**等**你的Agent应用**作为主控，即可指挥一支各司其职的AI角色团队在共享看板上交接协同——不用事先画死流程图。

### 1. 计划永远赶不上变化——不预设死板流程图

![Web控制台中的协作站活动图：展示角色活跃状态、单行会话主题，以及派单、汇报与同级提醒连线](docs/assets/station-activity.png)

<em><strong>开发JaXon本项目的自举现场</strong>：连线实时呈现主控派单、角色汇报与同事间直接提醒。</em>

> **计划永远赶不上变化**：工作本身会产生新知识，而新知识有资格改写工作原有的边界。JaXon拒绝预定的死板流水线与箭头指向，避开看似流畅实则总脱轨的SOP与KPI，专注于目标的理解、研判与实时调整，是谓智能。

- **派单只给目标，做法归角色**：你的Agent应用只下达目标与验收条件，你的明确要求原样直达；具体怎么做由各角色自己定。
- **看板留痕，同事直连**：每个角色一块共享Markdown看板，动手前先写做法；需要配合时直接发同级提醒唤醒同事，不用主控传话。
- **按现场随时转向**：实现小漏退回编码，方案硬伤退回规划，遇上重活随时加开并行会话或克隆新角色。

### 2. 老板是老板，员工是员工——换掉你的Agent应用，后台团队照常干活

> **老板是老板，员工是员工**：老板可以换，员工要一如既往稳步前行。当角色接下明确职责、带着延续的过往在案头留存记录并回应同伴期待，才真正拥有自己的位置；JaXon采用主控无关、常驻活跃的MCP架构，任选你喜欢的人机交互软件，子智能体工作区随时继续推进。

- **你的Agent应用随时可换**：本机后台服务通过MCP协议连接你的Agent应用，持续托管整座协作站。今天用Claude Code，明天换Codex或OpenCode，随时接手同一支团队。
- **关终端不掉线**：角色会话与共享看板常驻本地磁盘，休眠后随时唤醒续跑，或借看板交接换开干净新会话。

### 3. 三个臭皮匠，顶个诸葛亮——不同角色用不同模型、工具和记忆

> **三个臭皮匠，顶个诸葛亮**：集思广益不是靠给同一个大脑贴三张头衔分出来的，而是要给每个角色留出独立生长的空间——接触不同知识、握住趁手工具、养成独立判断。JaXon为每个角色开放“模型-提示-工具-技能-记忆”全自由的递归自我改进完备链路，让智能生长。

- **按角色混搭模型与权限**：同一协作站可混用订阅制OAuth、主流模型API、自定义兼容网关与本机免凭据Ollama/vLLM模型，独立配置每个角色的提示词、工具权限、外部MCP与技能。
- **带记忆迭代，守硬性边界**：会话可保留完整历史原地换模型；配置快照与看板记忆跨轮积累，只读等工具权限硬边界始终严格生效。
- **什么时候用JaXon，什么时候不用**：跨天续跑、换Agent应用、多角色反复配合——交给JaXon常驻后台；单窗口短平快小活——直接用你的Agent应用自带功能。

---

<h2 id="quick-start">快速配置</h2>

### 让AI帮你配

**发给你的Agent应用**：

```text
从github.com/rickonono3/jaxon-agents安装MCP并协助我完成配置
```

<details>
<summary><strong>手动命令、环境要求与MCP配置模板</strong></summary>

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

- **问你的Agent应用**：直接交代项目目标。你的Agent应用会调用内置管家`JaXon`装配角色与协作站，并按共享看板调度推进；你明确指定的字句、路径或命令原样直达执行角色。
- **问JaXon（Ask JaXon）**：在Web控制台右下角用自然语言让`JaXon`新建或克隆角色、切换模型连接、调整协作站规则；也可直接在控制台任意角色会话框发消息实时引导。

### 凭据仍完全由你控制

- **凭据只在本地控制台录入**：在本地Web控制台的**Connections**页登录OAuth账号或填入API Key，在**Agents**页给内置管家`JaXon`绑好模型即可开工。本机`127.0.0.1`的Ollama/vLLM免凭据直连。
- **对所有Agent严格隔离**：凭据仅保存在本机后台受保护目录，仅当前系统用户可读。你的Agent应用、`JaXon`与各角色会话只能引用连接名，读不到明文密钥，也无权新建或修改凭据；缺凭据或登录过期时自动暂停，待你在控制台授权后原地续跑。

> 作者提醒：实测GPT-6及以上模型建议专用于代码实现与数学分析，其他工作慎用，尤其不要作主控Agent。

---

<h2 id="examples">实战示例</h2>

### 典型示例：规划⇄编码⇄独立评审

> 目录：[`examples/stations/dev-loop/`](./examples/stations/dev-loop/) · 角色预设：[`planner`](./examples/agents/planner/) · [`coder`](./examples/agents/coder/) · [`reviewer`](./examples/agents/reviewer/) · 调用轨迹：[`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)

#### 为什么拆成三个角色

1. **防编码中途擅改方案**：单会话既做计划又写代码，卡壳时常悄悄降标准或破坏兼容。拆开后**`planner`**管设计，**`coder`**对方案只读——发现方案走不通必须在看板写明卡点停手，退回`planner`改设计。
2. **防自审盲区与越权改码**：刚写完几百行代码很难审出自己的漏洞；有写权限的评审又爱直接改文件、跳过类型检查。**`reviewer`**换用异构模型且锁死纯只读权限，只能在看板标出「同意/不同意+文件:行号」，按方案问题退回`planner`、按实现问题退回`coder`。

| `dev-loop`角色 | 预设与权限 | 职责与协同 |
|---|---|---|
| **`planner`** | [`examples/agents/planner/`](./examples/agents/planner/)<br>代码读写+官方文档检索 | 调研代码库、起草或修订设计方案与验收条件，在`planner`看板记录关键决策。 |
| **`coder`** | [`examples/agents/coder/`](./examples/agents/coder/)<br>工作区读写+终端构建检查 | 动手前先在看板写做法，对定稿方案严格只读；写完代码并跑通类型检查后发同级提醒唤醒`reviewer`，遇方案卡点则写看板停手。 |
| **`reviewer`** | [`examples/agents/reviewer/`](./examples/agents/reviewer/)<br>纯只读文件检索 | 只读核对代码、设计方案与`coder`看板；在`reviewer`看板给出「同意/不同意+文件:行号+方案/实现归类」。 |

#### 怎么跑起来

**发给你的Agent应用**：

```text
请让JaXon参考/path/to/jaxon-agents/examples创建planner、coder、reviewer预设与dev-loop协作站，并带领dev-loop团队在/path/to/your-project完成以下需求的设计、实现与独立评审：<你的需求>
```

1. **主控立项**：将目标与约束写入公共主控看板，派出`planner`。
2. **`planner`定稿**：调研代码并写出设计方案；主控在看板锁定方案路径后派出`coder`。
3. **`coder`实现或报卡点**：先写看板后改码，跑通类型检查后直接发同级提醒唤醒`reviewer`；若方案接口有缺漏，写看板停手交回`planner`。
4. **`reviewer`只读挑刺**：在看板列出`文件:行号`审阅意见；实现问题退回原`coder`会话续跑，直至全部通过。

---

### 更多随包示例

- **协作站模板**
  - [`examples/stations/dev-loop/`](./examples/stations/dev-loop/)：规划⇄编码⇄只读评审闭环，按方案与实现分流回环。
  - [`examples/stations/parallel-coders/`](./examples/stations/parallel-coders/)：契约先行，双路不交集文件并行编码与汇合评审。
  - [`examples/stations/research-writer/`](./examples/stations/research-writer/)：源码契约调研、技术主笔与事实脱敏审校。
- **角色与端点预设**
  - [`planner`](./examples/agents/planner/) · [`coder`](./examples/agents/coder/) · [`reviewer`](./examples/agents/reviewer/)：规划、编码与纯只读评审预设。
  - [`local-qwen`](./examples/agents/local-qwen/)：本机`127.0.0.1`免凭据Ollama/vLLM预设，直连`http://127.0.0.1:11434/v1`。
  - [`custom-gateway`](./examples/agents/custom-gateway/)：OpenAI/Anthropic/Google兼容自定义网关预设。
- **端到端调用轨迹**
  - [`01-dev-loop-e2e.md`](./examples/workflows/01-dev-loop-e2e.md)：冷启动、编码卡点退回规划、检查点等待与评审返工实录。
  - [`02-human-auth-and-roster-switch.md`](./examples/workflows/02-human-auth-and-roster-switch.md)：缺凭据恢复、角色克隆派生与动态换阵。
- **MCP客户端配置**
  - [`claude-code.json`](./examples/mcp-clients/claude-code.json) · [`codex.toml`](./examples/mcp-clients/codex.toml) · [`opencode.json`](./examples/mcp-clients/opencode.json)

---

## 主控Agent技术手册与常用命令

- **[主控Agent技术手册](./README.agent.md)**：面向主控Agent与工程实现者的完整MCP工具契约、状态机、事件级检查点等待策略、双层派单形式门与会话换用规则。

```bash
node dist/index.js --help          # 查看可用命令
node dist/index.js console --help  # 查看控制台启动参数
node dist/index.js console         # 确保后台服务运行并打印Web控制台URL
node dist/index.js status          # 以JSON打印后台健康状态、代码指纹与活跃会话统计
npm run typecheck                  # 运行TypeScript类型检查，不改动dist/
npm run build                      # 原子编译src/ -> dist/，后台服务在静默窗口自动热升级
```
