# 0.7.5 源码实例：成员 PTY 启动失败

2026-12-05，本机源码实例的 `session_start` 和 `ask_jaxon` 返回
`INTERNAL_ERROR: MCP error -32000: Connection closed`。`service_status`、
`session_list`、`session_read` 和看板写入仍正常。失败的开始请求分配了会话 ID，
但记录已关闭且没有首轮。排障时先核对会话与请求记录，避免反复创建新会话。

## 原因与证据

- 桥进程和守护进程都未在故障调用期间退出；修复前后的 daemon instance 相同。
- 以守护进程使用的 Node 24.18.0 直接运行同一 `interactive-cli-mcp` 入口：
  `Error: Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-x64`；
  子进程退出码为 `1`。`node-pty@1.1.0` 已安装，但没有该主机可加载的原生构建。
- 这个子进程在私有 MCP 握手前退出。JaXon 当时丢弃了子进程 stderr，把 SDK
  的 `Connection closed` 当作通用异常返回。没有证据表明桥和 daemon 的版本差异
  导致了故障，也未查明此前哪一次依赖安装漏掉了原生构建。

## 恢复与规避

在**源码 checkout** 中，以运行 daemon 的同一 Node 执行：

```sh
npm rebuild node-pty --foreground-scripts
node -e 'require("node-pty")'
```

若需要显式指定本机 headers，给 `npm rebuild` 加
`--nodedir=<同版本 Node 安装目录>`。本次补建后无需重启 daemon：真实
`session_start` 完成一轮；`ask_jaxon` 完成预设读取；原会话也正常续轮。

源码依赖重装、使用 `npm ci --ignore-scripts` 或切换 Node 后，在启用实例前
做一次上面的原生模块加载检查。发布包由 launcher 在私有运行时安装并校验原生
依赖，源码树的 `npm rebuild` 不适用于那个运行时。

## MCP 报错

- `PTY_NATIVE_MODULE_UNAVAILABLE`：子进程无法加载原生 PTY 模块，先修复当前
  运行时的依赖。
- `PTY_HOST_START_FAILED`：私有 MCP 握手失败，未识别为原生模块加载故障。

这两个报错来自成员 PTY 启动阶段，未进入模型轮次；返回信息不包括原始 stderr。

回归验证：隔离源码实例用 `npm ci --ignore-scripts` 安装后，两条 MCP 调用均
返回 `PTY_NATIVE_MODULE_UNAVAILABLE`，未发送业务模型请求；坏工作目录走
`PTY_HOST_START_FAILED`。补建后，两条调用经真实 PTY 和本地模型端点分别完成
首轮，daemon instance 保持不变。此前的本机恢复另用实际配置的模型证实。
