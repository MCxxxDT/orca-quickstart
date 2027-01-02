# 三个免费 CLI 的安装、登录与配置

> 所有命令都在新开的终端里执行。Windows 用 PowerShell 7（`pwsh`）；macOS / Linux 用 bash/zsh，把 `where.exe` 换成 `which` 即可。改完 PATH 后必须完全退出并重启 Orca。

## 0. 通用前置

- Node.js ≥ 22.5（推荐 24 LTS）：
  ```powershell
  node -v
  npm -v
  ```
- npm 全局 bin 必须在 PATH 里：
  ```powershell
  npm config get prefix
  ```
  - Windows 通常在 `%APPDATA%\npm`（`npm prefix -g` 的目录）；
  - macOS / Linux 通常在 `<prefix>/bin`。
  - 把该目录加入用户 PATH 后，新开终端确认 `where.exe <命令>`（macOS/Linux 用 `which`）能找到。

安装包（官方 npm 包）：

```powershell
npm install -g @tencent-ai/codebuddy-code
npm install -g @bytedance/doubao-cli
npm install -g @opencode/cli
```

> 版本会更新，装完用 `--version` 核对即可；如果 npm 报权限错误，不要把 npm 目录改成 Everyone 可写，按 npm 官方方式调整 prefix 或用系统自带 Node 安装器重装。

---

## 1. CodeBuddy 国际版（Orca 槽位 `codebuddy`，官方原生）

### 安装与登录

```powershell
npm install -g @tencent-ai/codebuddy-code
codebuddy --version
codebuddy
```

在 TUI 里：

1. 选择 **Log in via International Site**（国际站）。
2. 打开它给出的登录链接，在浏览器完成授权。
3. 回到 TUI 看到已登录状态即可退出。

> 同一个配置目录（`~/.codebuddy`）同一时间只保存一个站点的登录态；如果之前登了国内站，登国际站会替换掉。不要同时假设两个站点都登录着。

### 配置默认模型 / 强度 / 上下文

配置文件：`~/.codebuddy/settings.json`（Windows 为 `C:\Users\<你>\.codebuddy\settings.json`）。若通过 `CODEBUDDY_CONFIG_DIR`（例如包装脚本 `codebuddy-intl.cmd`）隔离了国际版配置目录，`configure-codebuddy` 会优先读取该环境变量，也可用 `--file "<实际 settings.json 路径>"` 显式指定；未设置环境变量但发现 `agentCmdOverrides.codebuddy` 包装脚本指向了其它目录时，输出里会给出 `warning` 提示。

不要整文件覆盖！Orca 可能会往这个文件写 hooks，用户也可能启用了插件。用助手合并字段：

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" configure-codebuddy --model deepseek-v4.1-flash --effort high --context max
```

助手会先备份原文件，只改：

```json
{
  "model": "deepseek-v4.1-flash",
  "reasoningEffort": "high",
  "contextWindow": "max"
}
```

并保留其余字段（`enabledPlugins`、`hooks` 等）。

### 验证

```powershell
codebuddy -p "只回复：CODEBUDDY_OK"
```

预期输出包含 `CODEBUDDY_OK`。如果模型不存在或需要额外付费，停下来问用户；不要偷偷换成付费模型。

### Orca 接入

Orca 1.4.x 原生支持 CodeBuddy（`codebuddy` 槽位，启动时使用 `codebuddy --acp`）。只要 `codebuddy` 在 PATH 中、Orca 重启后 `orca agent installed --json` 里能看到 `codebuddy`，就不需要任何 `agentCmdOverrides`。

---

## 2. OpenCode CLI（Orca 槽位 `opencode`，官方原生）

### 选哪个 npm 包

- **已安装 OpenCode Desktop**：Windows 下通常自带 `%LOCALAPPDATA%\Programs\ai.opencode.desktop\resources\opencode-cli.exe`（v2.x），无需再通过 npm 重复安装；在 PATH 中的个人 bin 目录放一个 `opencode.cmd` 调用该 exe 即可让 Orca 识别原生 `opencode` 槽位。
- **未安装桌面端**：推荐安装 `@opencode/cli`（同时提供 `opencode` 和 `opencode2` 两个命令）。若在 Orca 1.4.330+ 上走原生自定义 ACP 接入豆包，则不再强依赖 `opencode2` 槽位。

```powershell
npm install -g @opencode/cli
opencode --version
opencode2 --version
```

### 免费模型

```powershell
opencode models
```

在输出里找 DeepSeek V4.1 Flash 的免费模型，例如：

```text
opencode/deepseek-v4.1-flash-free
```

- 名称和可用性可能随版本变化；**必须以 `opencode models` 当前输出为准**。
- 如果找不到免费模型，不要擅自登录或切到付费模型，先问用户。

### 配置默认模型与 high

配置文件：`~/.config/opencode/opencode.jsonc`（Windows 为 `C:\Users\<你>\.config\opencode\opencode.jsonc`）。

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" configure-opencode --model opencode/deepseek-v4.1-flash-free --effort high
```

如果实际免费模型名不同，把 `--model` 换成 `opencode models` 里的真实 ID。助手会合并以下字段并先备份：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "shell": "pwsh",
  "model": "opencode/deepseek-v4.1-flash-free",
  "agents": {
    "build": {
      "model": "opencode/deepseek-v4.1-flash-free#high"
    }
  },
  "providers": {
    "opencode": {
      "models": {
        "deepseek-v4.1-flash-free": {
          "settings": {
            "reasoningEffort": "high"
          }
        }
      }
    }
  }
}
```

> `opencode.jsonc` 里若原本有注释，脚本写回时会丢失注释（原文件会备份为 `.bak-orca-quickstart-时间戳`）。

### 验证

```powershell
opencode models
```

并让 Orca Chat 实测（见主 SKILL.md 第 6 步）。如果用户之前的配置里有 `shell: "pwsh"`，说明 OpenCode 也会用 PowerShell 7；没有装 pwsh 的话先装或把 `shell` 改成系统现有 shell。

### Orca 接入

Orca 原生支持 `opencode` 槽位，无需 `agentCmdOverrides`。重启 Orca 后确认 `orca agent installed --json` 里出现 `opencode`。

---

## 3. 豆包 CLI（Orca 1.4.330+ 首选原生自定义 ACP，旧版兜底 `opencode2` 借壳）

### 安装与登录

```powershell
npm install -g @bytedance/doubao-cli
doubao --version
doubao login --qr=full
doubao auth status --verify
```

- 登录会显示二维码或链接，需要用户自己在浏览器/手机扫码授权。
- 如果没有登录成功，不要继续配置桥接。

### 查询当前模型 ID

模型 ID 可能是账号相关的，**不要从别人的机器照抄**：

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" list-models --doubao-cmd "<doubao 可执行文件路径>"
# 或直接运行 doubao model list --json
```

豆包 CLI 2.41.1 的 `doubao model list --json` 可能在 stdout 混杂 `[cli-chat] {"level":"info",...}` 日志行；`list-models` 会忽略日志并提取 `id` / `name` / `efforts`。若手动解析原始输出，只取 `{"type":"result",...}` 那条 JSON 对象，不要对整个 stdout 直接 `JSON.parse`。

在返回的模型列表里找名称/标签包含 **DeepSeek V4.1 Flash** 的模型，记录它的模型 ID（例如 `person-deepseek-v4-1-flash-xxxxxx` 形式）。如果输出里不确定是哪一个，或有多个候选，先问用户。

验证：

```powershell
doubao -p "只回复：DOUBAO_OK" --model "<模型ID>" --effort high
```

豆包 CLI 支持的 `--effort`：`none | minimal | low | medium | high | xhigh | max`（以模型实际支持为准）。

### ACP 接入（首选官方原生自定义 ACP，旧版兜底借壳）

豆包 CLI 自带官方标准 ACP v1 服务命令：

```powershell
doubao acp serve
```

#### 方案 A（首选 · Orca 1.4.330+ 原生自定义 ACP，完整解锁账号内全部 20+ 模型）

Orca 1.4.330+ 已内置官方「自定义 ACP 智能体（`customAcpAgents`）」支持：

1. **界面直配（免重启）**：Orca **设置 → 智能体 → 添加智能体 → 自定义智能体 → 聊天界面（ACP）**，填写：
   - 名称：`Doubao`；ID：`doubao`
   - 命令：`<doubao.cmd 或 doubao 绝对路径>`（如 Windows 自定义隔离目录包装脚本 `D:\APP\Agent\bin\doubao.cmd`）
   - 参数：`acp serve`（**不要附加 `--model` 锁死单模型**，否则无法自由切换账号内的其他模型）
   - 点 **测试连接** 确认返回 `doubao v2.x.x`，再点 **添加智能体**。
2. **脚本写入（先完全退出 Orca，自动备份）**：
   ```powershell
   node "<SKILL_DIR>/scripts/orca-setup.mjs" add-custom-acp --orca-data-dir "<Orca 数据目录>" --id doubao --name Doubao --command "<doubao 路径>" --args "acp,serve"
   ```
3. **验证与多模型解锁**：通过 `orca agent launch --agent doubao --worktree "path:<folder>" --surface chat --prompt "只回复：DOUBAO_OK" --json` 跑通首次会话后，Orca 聊天界面右下角选择器会自动列出豆包账号上报的全部模型（如 DeepSeek V4.1 Flash / V4 Pro、Qwen 4 Max、GLM 5.4、Kimi K3.1 Pro、MiniMax M4、豆包 2.2 Turbo 等）与推理强度滑块。

#### 方案 B（兼容兜底 · 旧版 Orca 无自定义 ACP 入口时借壳 `opencode2`）

旧版 Orca 1.4.x 若尚无「添加智能体 → 自定义智能体」入口，可继续使用 `opencode2` 可回滚兼容桥接：

1. 在 `~/.orca-quickstart` 或 `%LOCALAPPDATA%\orca-quickstart\bin`（可用 `--wrapper-dir` 覆盖）生成一个 `opencode2.cmd` / `opencode2.sh` 包装脚本：
   - `--version` / `-v` 返回豆包 CLI 的版本号（必须是纯 semver，如 `2.41.1`），用于通过 Orca 的版本探测；
   - 保留 Orca 注入的 `ORCA_*` 环境变量（这里直接启动每个会话独立的 `acp serve`，不是共享常驻服务；如果将来改用共享 `--service-start` 服务，再单独评估隔离问题）；
   - 其余参数（`"$@"` / `%*`）直接转发给 `doubao acp serve --model "<模型ID>" --effort high`。
2. 在 Orca `settings.agentCmdOverrides.opencode2` 里指向该包装脚本。
3. 同时把 `opencode2` 槽位的默认模型/强度写成豆包的模型 ID 与 `high`。

用助手一步完成：

```powershell
node "<SKILL_DIR>/scripts/orca-setup.mjs" bridge-doubao --orca-data-dir "<Orca 数据目录>" --slot opencode2 --doubao-cmd "<doubao.cmd 或 doubao 的绝对路径>" --model "<模型ID>" --effort high
```

前置：**先完全退出 Orca**；并且已经通过 `doctor` 确认 `opencode2` 槽位存在且没有被别的工具占用。

> 注意：这属于非官方兼容方案，Orca 更新后可能变化；所有修改前都会备份到 `~/.orca-quickstart/backups/`（可用 `--backup-dir` 或 `ORCA_QUICKSTART_BACKUP_DIR` 改到其它盘，默认保留最近 30 份），可随时 `unbridge` 或 `rollback`。桥接时会在备份旁生成 `.bridge.json` 清单，`unbridge` 会据此恢复桥接前该槽位的配置。

---

## 4. 配置位置速查

| 项目 | 位置 |
| --- | --- |
| CodeBuddy 配置 | `~/.codebuddy/settings.json` |
| OpenCode 配置 | `~/.config/opencode/opencode.jsonc` |
| 豆包登录态 | 由豆包 CLI 自己管理（`doubao auth status --verify` 查询） |
| Orca profile 库 | `<Orca 数据目录>/profiles/local-default/profile-state.db` |
| Orca 默认数据目录（未自定义时） | Windows `%APPDATA%\orca`；macOS `~/Library/Application Support/orca`；Linux `~/.config/orca` |
| 本 skill 的备份与包装脚本 | `~/.orca-quickstart/backups/`、`%LOCALAPPDATA%\orca-quickstart\bin`（或 `~/.local/share/orca-quickstart/bin`） |

## 5. 安全边界

- 不主动启动 `antigravity`（默认槽位保持原样，避免消耗额度）。
- 不把 Orca 数据目录迁到其它盘，不创建软链接 / 目录联接。
- 不删除 `.codebuddy`、`.config/opencode` 或 Orca 数据目录。
- 任何模型不可用 / 要付费时先停下来确认。