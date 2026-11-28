# X2 固定候选：Windows XP1–XP9 验收探针

本文件和三个同目录探针是测试交接，**不是发布产物**。X1 的 `probe.mjs` 与 `build-xp7.sh` 不改。X2 测试包固定为 Linux CI #46148480267 的 `npm-candidate`，提交 `878b3502c099353794b306c47e7c01f84b3e3bb2`，构建 `25d4657d6a977ce54a6f5024d92ee2d8639056b0027f5b393a15defdec846c17`，SHA-256 `e2086177112a859a8fe75d1542dc5634522cf8cd68760c73ce60411f0b74bb00`，SHA-512 `872b38e501ed9d5e1682c307f08e95efd6c5fbcc67642a1ffd042107c51b08ed35a0e764e343e16b195a13389275e7a4f65788b5791db70eaebfb8b368bf461b`。入口会强制核对 SHA-256、包内 commit、tracked clean 和 dist 哈希。不要用包装提交（或新打出来同版本的包）替代它。

## CI 接入

1. Linux 夹具作业：用固定候选提交的只读 checkout 和一个独立、空的私有目录运行 `XP_PREFETCH=yes bash build-xp7-x2.sh "$CANDIDATE_SOURCE" "$EMPTY_PRIVATE_DIR"`，上传 `$EMPTY_PRIVATE_DIR/artifacts`（`SHA256SUMS` 和三个 `0.3.1` 合成目标）。`next` 是正常 T1，`early` 在已授权候选进入时退出，`hang` 在监听后等待真实 watchdog；只在夹具克隆进行改动。此三个包仅为测试，不能发布。也可传第三个参数指向预取好的 npm 缓存，默认离线。
2. Windows x64/Node 22.19+ 与 Node 24 分别下载固定候选和同一组夹具。为 XP8/XP9 准备**固定提交**的单独只读 checkout。把 `probe-x2.mjs` 和 `xp-windows.ps1` 放在同一目录。Windows 需要 NTFS、本机 Windows PowerShell（非第三方模块）、npm 随 Node 安装、Git、`tar.exe`、`taskkill.exe`；实际验证 ConPTY 与 `FileShare.None`。保持 checkout `persist-credentials: false`、最小读权限。只在测试隔离根安装（候选的 `os` 未改，测试使用 `--force`）。
3. CI 步骤可用 PowerShell（以下变量均为已下载的绝对文件名；三个摘要由 Linux 作业的 `SHA256SUMS` 提供并先校验）：

```powershell
node $Probe "--tgz=$Candidate" `
  '--sha256=e2086177112a859a8fe75d1542dc5634522cf8cd68760c73ce60411f0b74bb00' `
  "--source=$CandidateSource" '--prefetch=yes' '--strict=yes' `
  "--next-tgz=$NextTgz" "--next-sha256=$NextSha" `
  "--early-tgz=$EarlyTgz" "--early-sha256=$EarlySha" `
  "--hang-tgz=$HangTgz" "--hang-sha256=$HangSha"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

保存 stdout 并从 `XP_PROBE_RESULT=` 定位 `result.json`，即使失败也应上传。可指定 `--temp-parent=<私有 NTFS 短路径>`，默认系统临时路径；探针拒绝 `.git` 祖先，并保护写入根 DACL。所有 HOME/USERPROFILE/LOCALAPPDATA/APPDATA/TEMP/TMP/npm 缓存指向台架；保存 SystemRoot/ComSpec 等 Windows 运行所需环境，不继承凭据。固定候选、源 checkout 只读。正式运行使用离线 npm；`--prefetch=yes` 仅预取锁定依赖，关闭 install scripts 和更新通知，或传 `--cache=<含 _cacache 的只读目录>`。模型、控制台和探针连接仅访问回环或台架自己的管道；脚本不修改防火墙。不可上传整个测试 HOME 或任何 `ipc-token`，建议只上传 `result.json` 和 stdout。

Windows 全部 XP1–XP9 都有真实断言，不再 `REPORT_ONLY`；`FAIL` 以及 `NOT_RUN` 都使 Windows 退出非零。CI 门禁不应传 `--only`；该参数只供人工定向诊断。首次 Windows 实跑前，不把 Linux 冒烟或静态检查计作 Windows PASS。Linux/macOS 可用同一 `probe-x2.mjs` 回归固定 X2 包，继续断言 POSIX mode、Unix socket、SIGKILL 和旧的 T1 准备窗口；macOS 的 XP9 是 N/A。

## 判据

| XP | Windows 必须通过的判据 |
|---|---|
| XP1 | 离线全局实装，首次 relay 自举，核对 `tools/list` 25 个名称；只生成 JaXon；运行版本 ID 匹配 `win32-x64`、当前 ABI 与构建段，报告实际 PTY headers 来源及 Node 版本。 |
| XP2 | 两个并发真实 relay 获得同一服务；只有一次 boot/入库日志、一个版本、无暂存残留；持有 store 锁时第二次得 `LOCK_BUSY`，释放后可重获；以 PID+起时和命令路径确认只向台架 daemon 运行 `taskkill /F`（不使用 `/T`），原锁随之释放，下一客户端启动新 PID，版本不变。 |
| XP3 | 管道名精确匹配台架根的 `\\.\pipe\jaxon-<sha256>`；以独立 Windows ACL 读取核对 token 的 protected DACL/owner、唯一有效 Allow SID、无继承 Allow；真实管道拒绝缺 token 和错误 token；挑战响应的 HMAC 与独立计算一致，然后认证控制请求成功。另以**内存 socket 替身**检查产品客户端只先写无 token 的挑战、错误 proof 无法取得认证头、正确 proof 才返回认证头。无外部管道冒充，不输出 token/proof；正规 CLI/relay/Resource 端到端也要通过。 |
| XP4 | 先实测 Windows 文件符号链接（失败按阻塞，不降级）；正常会话产生真正的 Pi、interactive-cli-mcp 登记，记录 PID/起时与 `processIdentity` 一致；daemon 崩溃重启后两进程被清除；本轮无操作子进程的错起时登记仍不能终止该进程。 |
| XP5 | 独立 DACL 探针确认给 `Everyone` 写权限的夹具后、启动器拒绝并无落盘；已装版本根当前 SID 有写入拒绝、标记文件只读；GC 保留活租约并回收陈旧项；独立 .NET 进程用真实 `FileShare.None` 持锁，GC 调用不失败且对象保留，释放后同版本可删除。 |
| XP6 | 真实 ConPTY/Pi 用 loopback mock 完成一轮，再 `steer` 打断保持忙碌的轮次，核对 `aborted`、旧历史保留、新回复正常。 |
| XP7 | 实装封存目录写入失败；测试树封存拒写，解封恢复，符号链接和目标 DACL 无变化；正常 T1 要先受忙轮和 hold 阻止，再以原 relay 的 `tools/list_changed`、新 release/PID/daemon instance 匹配通过；早退与挂起均实测失败账本、清理 pending、恢复原版和同一 relay；移走**台架复制品**的 pinned Node 后拒绝冷启，current/PID 不变。 |
| XP8 | 固定 commit 的清洁 Git 归档执行 `node scripts/init.mjs`，再用纯台架构建戳变化触发源码热刷新，验证新进程/旧进程退出、同一 relay 回到新实例。 |
| XP9 | Windows 和 Linux 扫描固定提交归档：干净扫描通过、私有归档加 `/proc/` 测试引用后按文件行号失败。在 Windows 运行是附加的静态守卫，不等于 §18.5 的 Linux 全量 P0。 |

## 覆盖限制

- 支持命名管道 ACL 的检查以当前 SID、实际连接和令牌文件 DACL 为界。不会提权或创建第二个用户模拟管理员/Tcb；这不是恶意本地管理员隔离测试。
- CI 无法确定性迫使真实 PID 复用；按计划用错误起时登记替代。Windows 文件符号链接需要 Developer Mode 或相应权限，探针发现不具备时报失败，不能算 XP4/6/7 通过。
- Windows pin 测试要在停止私有 daemon 后移走 exe（映像可被锁定），不声称已经覆盖 Windows 活进程被移走 pin、跨 ABI/修复或 N11 的固定精确错误码。需要可搬迁的同版本 Node；必要时给 `--disposable-node`，脚本仍只移动它的副本。
- Linux 完整 §13 P0、真实 Windows runner 的首次结果、Windows 普通无 `--force` 安装与发布门不由本次脚本交付替代。禁止用探针退出 0 自动决定修改 `os` 或发布。
