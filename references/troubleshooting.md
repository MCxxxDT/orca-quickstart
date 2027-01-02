# 排错手册

## 1. `orca agent installed --json` 里看不到某个 CLI

先看三件事：

1. 命令本身在终端里能不能跑：`where.exe codebuddy doubao opencode opencode2`（macOS/Linux 用 `which`）。
2. npm 全局 bin 是否在 PATH：`npm config get prefix`，把对应的 bin 目录加进用户 PATH。
3. 改 PATH 后是否**完全退出并重启 Orca**；Windows 上旧进程不会自动获得新 PATH，必要时新开终端或注销/重启一次。

常见情况：

- **没有 `opencode2`**：通常是没装 `@opencode/cli`（只装了旧包 `opencode-ai`，它只有 `opencode`）。安装 `@opencode/cli` 后重启 Orca。
- **只有 `opencode`、没有 `opencode2`，但用户坚持要接豆包**：不要偷偷覆盖 `opencode`。先说明这是“放弃原生 OpenCode 入口”的取舍，让用户明确同意后再用 `--slot opencode`，并保留备份可回滚。
- **`codebuddy` 看不到**：确认 `codebuddy --version` 可运行；CodeBuddy 包名是 `@tencent-ai/codebuddy-code`。
- **改了配置文件但 Orca 列表没变化**：Orca 的 agent 列表看的是已安装 CLI，不是模型配置；先解决命令发现和重启。

## 2. 修改配置时脚本提示“目标 Orca 正在运行”

脚本拒绝写 `profile-state.db`，是因为运行中的 Orca 会覆盖外部修改或造成不一致。

处理：

1. 退出 Orca 主窗口；
2. 在系统托盘右键 Orca 图标 → 退出（Windows 也可任务管理器确认没有 `Orca.exe`）；
3. 重新运行命令；
4. 修改完成后重新打开 Orca。

如果用户把 Orca 数据目录改到了别的盘（例如 `D:\APP\OrcaData\UserData`），必须传 `--orca-data-dir "<该目录>"`。运行中的 Orca 命令行通常带 `--user-data-dir=...`，可以从进程命令行或快捷方式“目标”参数看到。不要误改默认的 `%APPDATA%\orca`。

## 3. 不知道 Orca 数据目录 / `profile-state.db` 在哪

在终端运行 `doctor`：

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" doctor
```

- 输出里的 `dataDir` 是脚本当前使用的数据目录（自动优先读取 `--orca-data-dir`、`ORCA_USER_DATA_PATH`、`ORCA_USER_DATA_DIR`）；
- **若 `dataDirMismatch` 非空**（典型症状：命令行报 `runtime_unavailable` 或打开的 Orca 里一片空白/看不到配好的豆包，因为用户点到了任务栏旧固定图标，启动了不带 `--user-data-dir` 的默认 C 盘空配置）：
  1. 彻底退出当前空壳 Orca（含托盘图标）；
  2. 从带 `--user-data-dir=...` 参数的开始菜单快捷方式重新打开；
  3. 取消固定旧任务栏图标，把新打开的正确窗口重新固定到任务栏。
- 输出里的 `portableSettings` 反映新版 Orca（1.4.330+）保存在 `<数据目录>/settings.json` 中的可迁移偏好（如 `agents.defaultAgent`）。新版 Orca 启动时会把 `settings.json` 同步回 `profile-state.db`，因此改默认智能体请在 Orca 设置界面操作或同步更新 `settings.json`，不要只改数据库里的 `defaultTuiAgent`。
- 输出里的 `profile` 是当前读取的 profile（默认 `local-default`）；如果用户用的是其它 profile，给 `doctor` 和写库命令都加上 `--profile "<名称>"`；
- `orcaProcessDataDir` 是正在运行的 Orca 进程带的数据目录；
- `db.dbPath` 是实际会读写的 `profile-state.db`；
- `overrideTargets` 会检查 `agentCmdOverrides` 实际指向的包装脚本是否存在、`--version` 是否返回合法 semver；`ok: false` 时按 `error` 修复；
- `codebuddyConfigHint` 提示 `CODEBUDDY_CONFIG_DIR` 或隔离版包装脚本对应的配置目录；`commands.pwsh` / `versions.pwsh` 表示本机是否装了 PowerShell 7；
- 确认二者一致再写库；不一致时给 `doctor` 和写库命令都加上 `--orca-data-dir "<正确目录>"`。

如果 Orca 已退出且用了自定义目录，默认回退路径可能不是用户实际在用的目录；先问用户或从快捷方式参数里确认。

## 4. 豆包桥接后 Orca 里启动失败 / 一直转圈

按顺序检查：

1. **包装脚本的 `--version`**：
   ```powershell
   & "<wrapper路径>" --version
   ```
   应输出纯 semver，例如 `2.41.1`。如果输出了 `doubao 2.41.1` 或报错，Orca 的版本探测会失败，需要重新运行 `bridge-doubao` 生成包装脚本。
2. **豆包登录态**：
   ```powershell
   doubao auth status --verify
   ```
3. **模型 ID**：
   ```powershell
   doubao model list --json
   ```
   确认桥接时写入的模型 ID 当前仍存在、且支持 `--effort high`。
4. **直接验证 ACP 是否响应**：`doubao acp serve --model "<模型ID>" --effort high` 是官方 ACP 入口；包装脚本就是把它包了一层。
5. **看 `doctor` 的 `agentCmdOverrides`**：确认 `opencode2` 指向的是包装脚本，而不是上次残留的旧路径。
6. **看 Orca 日志**（`<Orca 数据目录>/logs/` 或应用日志目录）；把关键报错摘出来，不要贴登录 token。
7. **仍不行就回滚**：
   ```powershell
   node "<SKILL_DIR>/scripts/orca-setup.mjs" unbridge --slot opencode2 --orca-data-dir "<Orca 数据目录>"
   ```
   或按 `bridge-doubao` 输出里的 `backup` 路径整库恢复。

## 5. 豆包桥接会不会影响 CodeBuddy 槽位？

不会。本 skill 的默认桥接只动 `opencode2`：

- `codebuddy` 槽位不写 `agentCmdOverrides`，保持官方原生；
- `opencode` 槽位保持 OpenCode 原生；
- 只有 `opencode2` 写 `agentCmdOverrides`（非官方兼容），并在 `agentLaunchChoices` / `nativeChatSessionOptions` 写默认模型。

## 6. CodeBuddy 登录问题

- 登录时选错成国内站：在 `codebuddy` TUI 里登出，再选 **Log in via International Site** 重新登录。
- 看到“登录成功”但 CLI 仍提示未登录：确认浏览器登录的站点与 TUI 选择的一致，且登录流程已经回到 CLI 完成；重新运行 `codebuddy -p "只回复：CODEBUDDY_OK"`。
- 配置里的模型不可用 / 要付费：停下来告诉用户，不要私自切付费模型。
- 修改 `~/.codebuddy/settings.json` 时，不要丢掉 `enabledPlugins`、`hooks`；用 `configure-codebuddy` 合并，原文件会先备份。

## 7. OpenCode 问题

- 免费模型找不到：先运行 `opencode models` 看当前实际 ID；名称可能随版本变化（例如 `opencode/deepseek-v4.1-flash-free`）。如果免费列表里没有，问用户是否接受其它免费模型或稍后再试，不要擅自用付费模型。
- `shell: "pwsh"` 报找不到 shell：安装 PowerShell 7，或把 `opencode.jsonc` 的 `shell` 改成系统可用 shell。
- `configure-opencode` 后原文件注释消失：这是 JSONC 合并的正常结果，原文件已备份为 `.bak-orca-quickstart-*`；如需保留注释，可手动把新字段合回原文件。

## 8. Orca 终端相关

- 如果 `orca terminal create` 报 `CreatePseudoConsole failed`，这是 Orca 终端宿主在当前环境的问题，与三个 CLI 的接入无关；验证时改用 Orca 界面 Chat 或 `orca agent launch` 的结构化 Chat，不要反复重试终端创建。
- 验证 agent 前需要 Orca 里有已登记的工作区文件夹；先让用户在 Orca 里添加一个普通测试文件夹（如 `Documents\OrcaTest`），不要在系统目录创建。

## 9. 如何确认真的接好了

`doctor` 或 `orca agent installed --json` 能看到 `codebuddy`、`opencode`、`opencode2`，并且三个槽位各发一次“只回复 OK”都收到对应回复，才算完成。只看配置文件写入成功不算验证通过。

## 10. 回滚、备份与 dry-run

先完全退出 Orca，然后任选：

- 只撤豆包桥接：`unbridge --slot opencode2`
- 整库恢复：`rollback --backup "<备份db路径>"`

说明：

- 查看已有备份：`node "<SKILL_DIR>/scripts/orca-setup.mjs" backups`（可选 `--backup-dir "<目录>"`）；输出包含每份备份的 `createdAt`、`path`、大小和 `.bridge.json` 清单信息，并给出回滚最新备份的提示。
- 备份默认在 `~/.orca-quickstart/backups/`，可以用 `--backup-dir "<目录>"` 或环境变量 `ORCA_QUICKSTART_BACKUP_DIR` 改到其它盘（例如 D 盘）；默认只保留最近 30 份，`--keep-backups <N>` 可调整，`0` 表示不自动清理。
- `unbridge` 会读取桥接时写下的 `<备份>.bridge.json` 清单，恢复该槽位桥接前的 `agentCmdOverrides`、`agentLaunchChoices`、`nativeChatSessionOptions`。如果桥接时用了自定义 `--backup-dir`，`unbridge` 也要传同一个 `--backup-dir`，或用 `--manifest <清单路径>` 指定。没有清单时只移除 `agentCmdOverrides` 并保留当前模型选择，不会删掉你的模型配置。
- `rollback` 会先校验备份的 `content_hash`，不一致会拒绝恢复；回滚前会先备份当前库，并清理目标库残留的 `-wal` / `-shm` / `-journal` 文件。
- 任何写库/写配置命令都可以先加 `--dry-run` 看计划，不会真正改文件或数据库。
- 恢复后重新打开 Orca 检查 `doctor` 和 `agent installed`。

## 11. 豆包模型列表输出混杂日志

`doubao model list --json` 的 stdout 可能同时包含 `[cli-chat] {"level":"info",...}` 日志行和真正的 `{"type":"result",...}` 结果行。优先运行：

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" list-models --doubao-cmd "<doubao 可执行文件路径>"
```

它会忽略日志行并统一输出 `id` / `name` / `efforts`。若手动解析原始输出，只取类型为 `result` 的 JSON 对象，再读取其中的模型列表，不要对整个 stdout 直接 `JSON.parse`。

## 12. 豆包在 Orca 里只显示 1 个模型，或想从旧版 `opencode`/`opencode2` 借壳升级到原生多模型

- **原因**：旧版 `opencode` / `opencode2` 借壳方案在包装脚本里固定了单个 `--model`，且 Orca 按 OpenCode 协议探测模型列表时豆包不会返回清单，因此弹窗里只显示 1 个默认模型。
- **升级步骤（Orca 1.4.330+）**：
  1. 按主流程用原生自定义 ACP 接入 `doubao`（参数只填 `acp serve`，不锁死 `--model`）；
  2. 跑通一次 `orca agent launch --agent doubao` 实测，确认聊天窗右下角能切换全部模型；
  3. 在 Orca **设置 → 智能体** 里对旧的 `OpenCode` / `OpenCode 2` 借壳点 **重置**（或退出 Orca 后执行 `unbridge --slot opencode` / `unbridge --slot opencode2`），并按需关掉多余 `OpenCode 2`、`Antigravity`、`DeepSeek Harness` 的「可用性」开关。

## 13. 豆包原生自定义 ACP（`doubao`）在 Orca 里怎么设成默认？外部总控如何遥控？

- Orca 1.4.330 的「默认智能体」下拉栏暂仅列出内置槽位，可先将内置默认设为免费的 `CodeBuddy` 或 `OpenCode`，手动聊天时一键切到 `Doubao` 标签；
- 外部总控（如 Antigravity）通过 `orca agent launch --agent doubao` 直接派单，完全不依赖 Orca 内的 `antigravity` 槽位（可安全关闭 Orca 内 `Antigravity` 的可用性开关防手滑）。
- 注意 `orca agent launch --agent doubao --json` 返回的会话 ID 位于 `result.sessionId`（内置槽位位于 `result.outcome.sessionId`）。