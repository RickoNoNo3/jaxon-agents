# X2 Windows 定向诊断（不替代严格门禁）

固定 CI #46148480267 的同一个包，commit `878b3502c099353794b306c47e7c01f84b3e3bb2`，构建 `25d4657d6a977ce54a6f5024d92ee2d8639056b0027f5b393a15defdec846c17`，包 SHA-256 `e2086177112a859a8fe75d1542dc5634522cf8cd68760c73ce60411f0b74bb00`（报告还输出 SHA-512）。不要使用 #46149567559 wrapper 重打出来的包或 `9ff20f8` 新候选。将 `probe-x2-diagnostic.mjs` 和原 `xp-windows.ps1` 放在同一隔离脚本目录。保持 Windows Node22/24 同首轮的预取、Node headers 设置，以及原 Windows 门禁；另设诊断步骤/作业。无需源码/XP7 升级夹具，不接入发布门。

```powershell
$cliArgs = @("--tgz=$Candidate", '--sha256=e2086177112a859a8fe75d1542dc5634522cf8cd68760c73ce60411f0b74bb00', '--prefetch=yes', '--strict=yes')
if ($NodeRoot -and (Test-Path (Join-Path $NodeRoot 'include/node/node.h'))) { $cliArgs += "--nodedir=$NodeRoot" }
$lines = & node $DiagnosticProbe @cliArgs
$resultCode = $LASTEXITCODE
$lines | Write-Output
$lines | ForEach-Object {
    if ($_ -match '^XP_(?:PROBE|DIAGNOSTIC)_RESULT=(.+)$') { Copy-Item -LiteralPath $Matches[1] -Destination $PrivateReportDir }
}
exit $resultCode
```

`$PrivateReportDir` 是 CI 预先创建的私有报告目录，`$NodeRoot` 来自与原作业相同的 runner Node。诊断执行原 XP1 冷 relay 及 XP7 复制 Node pin 的原始用例、原时限及全部断言；其他验收项不执行，不计通过。最后单独用全新根执行 CLI `status`，如果成功，再从同一根尝试已预热的真实 relay。该对照不预热正式 XP1，也不将任何失败改记通过。诊断报告标记 `diagnosticOnly: true`，不能导入严格矩阵判定。

`diagnostic.json` 定时采集私有 `current/daemon/boots/staging` 的安全摘要、stdin 写入时点和出口、stdout 字节数、安装/daemon/npm debug 日志末尾的**固定类别**和长度。类别覆盖离线缓存缺失、依赖、权限、管道认证、预检、锁、超时等；无匹配即 `unclassified`。不输出原日志行、npm 命令参数、环境值、临时令牌、管道 HMAC 或模型内容。只上传 `result.json` 和 `diagnostic.json`；不要上传整个隔离 HOME、任何原日志、`ipc-token` 或 `auth.json`。报告仅协助区分安装、启动、IPC 和 relay 阶段，不在 Windows runner 实跑前归因。
