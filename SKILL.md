---
name: orca-quickstart
description: >-
  帮零基础用户配置 Orca：检查环境、安装并登录 CodeBuddy 国际版、豆包 CLI、OpenCode CLI，
  把三者接入 Orca 的槽位，设置默认模型与推理强度，并做验证与回滚。适用于用户说“帮我配置 Orca /
  Orca 开箱即用 / 把 CodeBuddy 国际版、豆包、OpenCode 接进 Orca / 重装后恢复 Orca 配置 /
  Orca 看不到某个 CLI”等场景。不用于迁移 Orca 数据目录，也不主动启动 Antigravity 或付费模型。
---

# Orca 开箱即用

把 Orca 配好，让新手打开就能用三个免费 CLI：

| CLI | Orca 槽位 | 接入方式 | 默认模型 / 强度 |
| --- | --- | --- | --- |
| CodeBuddy 国际版 | `codebuddy` | **官方原生** | `deepseek-v4.1-flash` / `high` |
| OpenCode CLI | `opencode` | **官方原生** | `opencode/deepseek-v4.1-flash-free` / `high` |
| 豆包 CLI | `opencode2`（借壳） | `agentCmdOverrides` 桥接，**非官方但可回滚** | `DeepSeek V4.1 Flash` 实际模型 ID / `high` |
| Antigravity | `antigravity` | **不要动，不要主动启动**（避免消耗额度） | 保持原样 |

## 红线（必须遵守）

- **官方优先**：CodeBuddy、OpenCode 走 Orca 原生槽位；不要为了“统一入口”乱改原生 agent 命令。
- **豆包没有原生 Orca 槽位**：只能借用空闲的 `opencode2` 槽位做桥接，必须先向用户说明这是非官方兼容方案、可回滚，并得到同意（用户已明确说“全接”时可视为同意，但要在回复里点明）。
- **不占 `codebuddy` 槽位**，不碰 `antigravity`。
- **不改 Orca 数据目录**，不做软链接 / 目录联接，不删用户文件，不改无关软件。
- **不主动安装或切换到付费模型**：模型不可用、免费额度用完或要求登录付费时，停下来告诉用户，不要擅自换付费模型。
- **改 Orca 配置前必须**：完全退出 Orca → 备份 `profile-state.db` → 再写库。Orca 运行时直接改库会被覆盖。
- Windows 优先用 **PowerShell 7（pwsh）**；不要让用户开 PowerShell 5.1。脚本内部探测 Orca 进程时也会优先调用 `pwsh`，找不到才回退到系统自带的 `powershell.exe`。macOS / Linux 用系统自带的 bash/zsh 即可。
- 回复要像给小白带路：一次一步，先说“现在要做什么、为什么”，不要一上来甩一屏命令。

## 平台说明

- 本 skill 的脚本按 Windows / macOS / Linux 编写；**Windows 已在真机验证**，脚本层冒烟测试也会在 GitHub Actions 的 Windows / macOS / Linux runner 上自动运行。macOS / Linux 的 Orca 桌面端 GUI 尚未在真机做端到端验收，涉及 GUI 的步骤仍需按界面实际表现确认。
- 在 macOS / Linux 上，把下文的 `where.exe <命令>` 换成 `which <命令>`，把 Windows 路径（`%APPDATA%`、`Orca.exe`）换成对应平台路径；所有命令都写成单行，可直接复制。
- 三个上游 CLI（CodeBuddy / 豆包 / OpenCode）的登录和模型列表各自可能随版本、账号和平台变化，所以流程里要求用 `--version`、`model list`、`models` 实测，不能只照抄模型 ID。

## 前置条件

- 已安装 Orca（支持 `opencode` / `opencode2` 槽位的版本，例如 1.4.x）。
- Node.js **≥ 22.5**（推荐 24 LTS）。本 skill 的辅助脚本用内置 `node:sqlite`，不装额外 npm 依赖。
- npm 全局 bin 目录已在 PATH 中；改完 PATH 后要**重启终端和 Orca**。

## 标准流程

### 0. 先确认 3 件事

如果用户还没说清楚，先用 1～3 句话确认：

1. 要接入的是不是这三个：**CodeBuddy 国际版、豆包 CLI、OpenCode CLI**？
2. 是否接受**豆包借用 `opencode2` 槽位**（非官方桥接，会先备份，可一条命令回滚）？
3. 之前是否已经在 `opencode2` 上放了别的工具？如果占用，不能直接覆盖，要停下来让用户选一个空闲槽位。

> 用户已明确说“全接 / 按你说的做”时，不要重复追问，直接继续，但在最终回复里说明豆包是借壳方案。

### 1. 体检

在 shell 里运行（把 `<SKILL_DIR>` 换成本 skill 目录）：

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" doctor
```

- 如果 Orca 用了自定义数据目录（例如 `D:\APP\OrcaData\UserData`），必须额外传入：

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" doctor --orca-data-dir "<Orca 数据目录>"
```

- 如果 `orca` 不在 PATH，用 `--orca-cli "<Orca 安装目录>/resources/bin/orca.cmd"`（macOS 在 `Orca.app/Contents/Resources/bin/orca`）。
- 如果用户在用非默认 Orca profile（不是 `local-default`），给 `doctor` 和后续写库命令都加上 `--profile "<profile名>"`。
- 读取输出里的：`dataDir`、`profile`、`db.exists`、`db.hashOk`、`orcaRunning`、`orcaCli`、`installedAgents`、`installedError`、`commands`（含 `pwsh` 是否存在）、`versions`、`codebuddyConfigHint`、`overrideTargets`。
- `overrideTargets` 会按槽位检查 `agentCmdOverrides` 的真实目标文件是否存在、`--version` 能否返回合法 semver；`codebuddyConfigHint` 会提示 `CODEBUDDY_CONFIG_DIR` 或隔离版包装脚本指向的配置目录。
- 如果 `db.hashOk` 为 `false`，先告诉用户配置库校验异常，不要继续写库。
- 如果 `installedError` 非空（例如 Orca 未运行或找不到 orca CLI），按内容提示用户先修复，不要当作“没有安装任何 CLI”。
- 检查 Node 版本是否 ≥ 22.5；不够就先装 Node LTS。

### 2. 安装三个 CLI（官方 npm 包）

细节、登录与排错见 `references/cli-setup.md`。先安装（已装可跳过，不要重复重装）：

```powershell
npm install -g @tencent-ai/codebuddy-code
npm install -g @bytedance/doubao-cli
npm install -g @opencode/cli
```

说明：

- CodeBuddy 包名是 `@tencent-ai/codebuddy-code`。
- 豆包包名是 `@bytedance/doubao-cli`。
- OpenCode 建议装 `@opencode/cli`（会提供 `opencode` 与 `opencode2` 两个命令），这样 Orca 才有两个 OpenCode 相关槽位可用；不要装成只有 `opencode` 的旧包还指望出现 `opencode2`。
- 安装完确认 npm 全局 bin 在 PATH：

```powershell
where.exe codebuddy doubao opencode opencode2
```

macOS / Linux 用 `which codebuddy doubao opencode opencode2`。哪个找不到，就把 npm 全局 bin 加进 PATH。

### 3. 登录并配置三个 CLI

#### CodeBuddy 国际版（原生槽位 `codebuddy`）

1. 让用户在终端运行 `codebuddy`，在 TUI 里选 **Log in via International Site**（国际站，不要国内站），浏览器完成授权。
2. 写配置（会保留已有 `enabledPlugins`、Orca hooks 等字段，并先备份）。如果设置了 `CODEBUDDY_CONFIG_DIR`，或通过包装脚本（如 `codebuddy-intl.cmd`）把国际版配置隔离到了别的目录，脚本会优先用该环境变量对应的 `settings.json`；也可以显式传 `--file "<实际 settings.json 路径>"`：

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" configure-codebuddy --model deepseek-v4.1-flash --effort high --context max
```

3. 验证：

```powershell
codebuddy -p "只回复：CODEBUDDY_OK"
```

预期输出包含 `CODEBUDDY_OK`。如果提示未登录或模型不可用，停下来让用户检查登录站点 / 套餐，不要换成付费模型。

#### OpenCode CLI（原生槽位 `opencode`）

1. 先看免费模型是否在当前列表里：

```powershell
opencode models
```

  在输出里找 `opencode/deepseek-v4.1-flash-free`（或当前可用的 DeepSeek V4.1 Flash 免费模型）。找不到就告诉用户，不要擅自登录付费或换付费模型。
2. 写配置（保留其它配置字段，先备份）：

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" configure-opencode --model opencode/deepseek-v4.1-flash-free --effort high
```

  如果实际模型名不同，把 `--model` 换成 `opencode models` 里真实存在的免费模型。

#### 豆包 CLI

1. 登录（需要用户在浏览器/终端扫码）：

```powershell
doubao login --qr=full
doubao auth status --verify
```

  也可以用 `doubao auth login`。没登录成功就不要继续桥接。
2. 查当前账号的模型 ID（**不要硬编码模型 ID**，它可能是账号相关的）：

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" list-models --doubao-cmd "<doubao 可执行文件路径>"
```

  这个命令会调用 `doubao model list --json` 并提取 `id` / `name` / `efforts`；豆包 CLI 的 stdout 可能混杂 `[cli-chat] {...}` 日志行，不要直接对整个输出做 `JSON.parse`。若手动解析原始输出，只取类型为 `result` 的那条 JSON 对象。
  在返回的 `models` 里找名称/标签里包含 **DeepSeek V4.1 Flash** 的模型，记下它的模型 ID（例如形如 `person-deepseek-v4-1-flash-xxxxxx`）。
  - 如果找不到、有多个候选、或该模型不支持 `high`：停下来让用户选，不要瞎猜。
3. 验证一次单次运行：

```powershell
doubao -p "只回复：DOUBAO_OK" --model "<模型ID>" --effort high
```

预期输出包含 `DOUBAO_OK`。

### 4. 确认槽位可用（尤其 `opencode2`）

先**完全退出 Orca 再重新打开**（托盘图标也要退出），让 Orca 重新读取 PATH 和已装 CLI。然后运行 `doctor`，确认 `installedAgents` 里至少有：

- `codebuddy`
- `opencode`
- `opencode2`

如果 `opencode2` 没出现：

- 确认 `where.exe opencode2`（macOS/Linux `which opencode2`）能找到命令（来自 `@opencode/cli`）。
- 确认 npm 全局 bin 已加入 PATH，再**完全退出并重启 Orca**；Windows 修改 PATH 后可能还需要新开终端，必要时注销/重启系统让新环境生效。
- 如果仍然没有 `opencode2`，**不要偷偷占用 `opencode` 槽位**。停下来向用户说明两条路：
  - A. 先把 `@opencode/cli` 装好并让 `opencode2` 出现在 Orca 里（推荐）；
  - B. 用户明确同意放弃原生 OpenCode 槽位，把豆包桥接到 `opencode`（这会挤掉 OpenCode 的原生入口，仍可回滚）。
- 检查 `doctor` 输出的 `db.agentCmdOverrides` 和 `overrideTargets`：如果 `opencode2` 已被其它工具占用，不要 `--replace` 覆盖，先问用户。
- **已有包装器但缺默认值**：如果某个槽位的 `agentCmdOverrides` 已经指向用户自己的包装脚本，但 `db.agentLaunchChoices` / `db.nativeChatSessionOptions` 里没有该槽位的默认模型/强度，不要覆盖包装器，也不要跑 `bridge-doubao --replace`；只用 `set-defaults --agents "<槽位>=<模型>@<强度>"` 补齐默认值即可。

### 5. 写入默认模型与豆包桥接

> 第 5、6 步的所有写库命令都必须在 **Orca 完全退出**后执行；脚本会检测目标数据目录是否正被 Orca 使用，若在运行会拒绝执行。自定义数据目录的记得加 `--orca-data-dir "<Orca 数据目录>"`。
>
> 写库或写 CLI 配置前想先预览，可给 `set-defaults` / `bridge-doubao` / `unbridge` / `rollback` / `configure-codebuddy` / `configure-opencode` 加 `--dry-run`（不写文件、不写库）。备份目录默认 `~/.orca-quickstart/backups/`，可用 `--backup-dir "<目录>"` 或环境变量 `ORCA_QUICKSTART_BACKUP_DIR` 改到其它盘；默认只保留最近 30 份，`--keep-backups <N>` 可调整（`0` 关闭自动清理）。

#### 5.1 设置 CodeBuddy / OpenCode 默认模型

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" set-defaults --orca-data-dir "<Orca 数据目录>" --agents "codebuddy=deepseek-v4.1-flash@high,opencode=opencode/deepseek-v4.1-flash-free@high"
```

- 若 OpenCode 实际免费模型名不同，把 `opencode=...` 换成真实 ID。
- 如果用户不用自定义数据目录，可去掉 `--orca-data-dir`。

#### 5.2 豆包桥接到 `opencode2`

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" bridge-doubao --orca-data-dir "<Orca 数据目录>" --slot opencode2 --doubao-cmd "<doubao 可执行文件路径>" --model "<豆包 DeepSeek V4.1 Flash 模型ID>" --effort high
```

- `--doubao-cmd` 可以是 `where.exe doubao`（macOS/Linux 用 `which doubao`）找到的 `doubao.cmd` / `doubao`；找不到就传绝对路径。
- 脚本会：备份 `profile-state.db` 到 `~/.orca-quickstart/backups/`（或 `--backup-dir` 指定目录）→ 在用户目录生成 `opencode2` 包装脚本（拦截 `--version`，保留 Orca 注入的环境变量，实际启动 `doubao acp serve --model ... --effort high` 并转发额外参数）→ 写入 `agentCmdOverrides.opencode2` → 同时写入该槽位的默认模型/强度，并在备份旁生成 `.bridge.json` 清单记录桥接前该槽位的配置。
- 这一步是**非官方兼容方案**：Orca 官方没有 `doubao` 槽位；以后升级 Orca 后如果桥接失效，可以用备份回滚或重跑本 skill。
- 记住输出里的 `backup` / `restoreManifest` 路径，后面回滚要用。

### 6. 重启 Orca 并验证

1. 重新打开 Orca。
2. 再跑一次 `doctor`，确认：
   - `installedAgents` 包含 `codebuddy`、`opencode`、`opencode2`；
   - `db.agentCmdOverrides.opencode2` 指向生成的包装脚本；
   - `db.agentLaunchChoices` / `db.nativeChatSessionOptions` 里三个槽位的默认模型和 `effort: high` 正确。
3. 实测三个 agent（优先 CLI，失败再用 GUI）：
   - 先用 `orca worktree list --json` 看有没有已登记的项目文件夹；没有就请用户在 Orca 里添加一个测试文件夹，不要在系统目录乱建。
   - 对每个槽位跑一次（把 `<folder>` 换成已登记项目路径）：

```powershell
orca agent launch --agent codebuddy --worktree "path:<folder>" --surface chat --prompt "只回复：CODEBUDDY_OK" --json
orca agent launch --agent opencode --worktree "path:<folder>" --surface chat --prompt "只回复：OPENCODE_OK" --json
orca agent launch --agent opencode2 --worktree "path:<folder>" --surface chat --prompt "只回复：DOUBAO_OK" --json
```

   - 用 `orca agent read <sessionId> --json --limit 5`（或根据 `--json` 返回的 session id）确认回复包含对应 `_OK`。
   - 如果需要确认实际带入的模型/强度，可用：

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" session-info --orca-data-dir "<Orca 数据目录>" --session "<sessionId>"
```

   - 如果 `orca agent launch` 长时间没有返回（单次建议最多等 60～90 秒）或报错：记录它返回的 session id（如有），用 `orca agent read <sessionId> --json --limit 5` 查看最后输出或错误，不要无限重试；仍失败就改走 GUI 验证。
   - 测试会话如果不需要保留，先请用户在 Orca 界面里确认后删除；本 skill 的脚本不直接删除会话数据库，避免误删用户记录。
   - 如果 CLI 验证走不通（例如 Orca 终端/工作区限制），改让用户在 Orca 界面里分别新建三个 Chat 发“只回复 OK”，看着用户确认；不要假装已经验证通过。

### 7. 交付与回滚

完成后用小白能懂的话告诉用户：

- 现在 Orca 里哪个名字对应哪个 CLI（CodeBuddy = 国际版；OpenCode = OpenCode CLI；`opencode2` 那个入口实际跑豆包）。
- 三个入口默认都是 **DeepSeek V4.1 Flash + high**。
- 豆包是借 `opencode2` 槽位的非官方桥接，但改前有备份、可回滚。
- Antigravity 没有被启动或改动。

回滚豆包桥接（任选其一，先完全退出 Orca）：

```powershell
# 只移除桥接（保留其它配置，并恢复该槽位桥接前的配置）
node "<SKILL_DIR>/scripts/orca-setup.mjs" unbridge --slot opencode2 --orca-data-dir "<Orca 数据目录>"

# 查看备份列表（只读，包含时间、路径和桥接清单信息）
node "<SKILL_DIR>/scripts/orca-setup.mjs" backups

# 或整库恢复到某次备份（会先校验备份的 content_hash）
node "<SKILL_DIR>/scripts/orca-setup.mjs" rollback --backup "<备份db路径>" --orca-data-dir "<Orca 数据目录>"
```

- `unbridge` 会优先读取桥接时在备份旁生成的 `.bridge.json` 清单，恢复该槽位桥接前的 `agentCmdOverrides`、`agentLaunchChoices`、`nativeChatSessionOptions`；如果清单不在默认备份目录（例如桥接时用了 `--backup-dir`），运行 `unbridge` 时也要带上同一个 `--backup-dir`，或用 `--manifest <清单路径>` 指定。找不到清单时只移除 `agentCmdOverrides`，保留当前模型选择，不会清空你的模型配置。
- `unbridge` 不会删除槽位外的其它配置；重复运行是安全的。

## 暂停并询问用户的情况

- 找不到 `opencode2` 槽位，或该槽位已被占用。
- 免费模型列表里没有 DeepSeek V4.1 Flash。
- CodeBuddy 登录到了国内站、或登录后提示模型不可用。
- 豆包模型 ID 有多个候选 / 不支持 `high`。
- 需要改 Orca 数据目录、需要软链接、需要安装付费模型或启动 Antigravity。
- 写库时被脚本提示目标 Orca 正在运行（让用户先完全退出 Orca）。

## 参考

- `references/cli-setup.md`：三个 CLI 的安装、登录、配置文件字段与验证命令。
- `references/troubleshooting.md`：槽位不出现、桥接失败、PATH、登录站点、回滚排查。
- `scripts/orca-setup.mjs`：本 skill 的配置助手（`doctor` / `set-defaults` / `bridge-doubao` / `unbridge` / `rollback` / `backups` / `list-models` / `configure-codebuddy` / `configure-opencode` / `session-info`）。