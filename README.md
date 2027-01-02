# orca-quickstart

让零基础用户把 Orca 配到“开箱即用”的 Agent Skill。包含：

- **CodeBuddy 国际版** → Orca 原生 `codebuddy` 槽位
- **OpenCode CLI** → Orca 原生 `opencode` 槽位（支持直接复用 OpenCode Desktop 内置 CLI）
- **豆包 CLI** → **Orca 1.4.330+ 官方原生自定义 ACP（`doubao`，完整解锁账号内全部 20+ 模型与推理强度）**；旧版 Orca 保留 `opencode2` 借壳兜底
- 统一默认免费主力：**DeepSeek V4.1 Flash + high**（原生豆包 ACP 可在界面自由切换全部模型）
- 不启动 Antigravity、不改 Orca 数据目录、不建软链接；所有写库操作先备份
- 辅助脚本支持 `doctor`（含 `ORCA_USER_DATA_PATH` 自动识别、`dataDirMismatch` 多目录撞车检测、`customAcpAgents` / `portableSettings` / `overrideTargets` / `pwsh`）、`add-custom-acp` / `remove-custom-acp`、`list-models`、`backups`、`--dry-run` 和自定义 `--backup-dir`

## 目录

```text
orca-quickstart/
├── SKILL.md                    # 给 AI Agent 执行的主流程
├── references/
│   ├── cli-setup.md            # 三个 CLI 的安装、登录、配置与验证
│   └── troubleshooting.md      # 槽位不出现、桥接失败、登录、回滚排错
├── scripts/
│   └── orca-setup.mjs          # Node.js 辅助脚本（需 Node >= 22.5）
├── tests/
│   └── orca-setup.test.mjs     # 跨平台冒烟测试（Node 内置 test runner）
└── .github/workflows/ci.yml    # Ubuntu/Windows (Node 22, 24) + macOS (Node 24)
```

## 安装给 Agent 使用

把整个 `orca-quickstart` 文件夹复制到 Agent 的 skills 目录，例如：

- 通用 Agent Skills：`~/.agents/skills/orca-quickstart`（Windows：`C:\Users\<你>\.agents\skills\orca-quickstart`）
- 或导入为 `.zip` 技能包。

也可以直接把整个文件夹交给 AI，让它读取 `SKILL.md` 按步骤执行。

## 给用户的使用方式

对 Agent 说：

> 帮我按 `orca-quickstart` skill 配置 Orca：接 CodeBuddy 国际版、OpenCode CLI 和豆包 CLI，默认 DeepSeek V4.1 Flash + high。

## 平台支持

| 平台 | 状态 |
| --- | --- |
| Windows + PowerShell 7 | 已测试（真机 + GitHub Actions Windows runner；脚本层，Node 22/24） |
| macOS | GitHub Actions macOS runner 上通过脚本层冒烟测试（Node 24）；Orca 桌面端未在真机端到端验证 |
| Linux | GitHub Actions Linux runner 上通过脚本层冒烟测试（Node 22/24）；Orca 桌面端未在真机端到端验证 |

三个 CLI 本身是跨平台工具；辅助脚本用 Node.js（≥ 22.5）编写，无第三方依赖。脚本层已通过 GitHub Actions 在 Windows / macOS / Linux 的 runner 上自动测试（macOS runner 并发有限，只跑 Node 24）；Orca 桌面端在不同平台的安装路径、数据目录默认值和 GUI 行为仍可能不同，所以 skill 里保留了逐项检测和“不确定就停下问用户”的分支。欢迎在 macOS / Linux 上跑完 Orca 端到端流程后提交 issue 或 PR 补充实测结果。

## 测试

```powershell
node --check scripts/orca-setup.mjs
node --test tests/orca-setup.test.mjs
```

CI（`.github/workflows/ci.yml`）会在 Ubuntu / Windows（Node 22、24）和 macOS（Node 24）runner 上自动运行上述检查。

## 要求

- Orca 1.4.x（内置 `opencode` / `opencode2` 槽位）
- Node.js ≥ 22.5（推荐 24 LTS）
- Windows / macOS / Linux 均可；Windows 上默认用 PowerShell 7（`pwsh`）

## 安全说明

- CodeBuddy、OpenCode 走 Orca 官方原生槽位；**豆包在 Orca 1.4.330+ 走官方原生「自定义 ACP 智能体（`customAcpAgents`）」**，免借壳且可展示豆包账号下全部模型。
- 旧版 Orca（无自定义 ACP 入口）仍兼容使用 `agentCmdOverrides.opencode2` + 包装脚本；所有修改前自动备份到 `~/.orca-quickstart/backups/`（可用 `--backup-dir` 或 `ORCA_QUICKSTART_BACKUP_DIR` 改到其它盘，默认保留最近 30 份），可用 `remove-custom-acp`、`unbridge` 或 `rollback` 恢复。
- 所有写库/写配置命令都支持 `--dry-run` 预览；`unbridge` 会按桥接清单恢复该槽位桥接前的配置，`rollback` 会先校验备份的 `content_hash`。
- 不主动使用 Antigravity，不切换付费模型，不删除用户配置，不移动 Orca 数据目录，不擅自修改默认智能体。