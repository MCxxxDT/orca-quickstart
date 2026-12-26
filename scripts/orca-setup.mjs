#!/usr/bin/env node
/**
 * orca-quickstart setup helper
 * Requires Node.js >= 22.5 (for node:sqlite). Tested with Node 22/24.
 *
 * This script only changes Orca's profile-state.db after making a backup.
 * It refuses to touch a profile database that is currently in use by Orca.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function parseOptions(argv) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (['help', 'dry-run', 'json', 'replace'].includes(key)) {
        opts[key] = true;
        continue;
      }
      const val = argv[i + 1];
      if (val === undefined || val.startsWith('--')) {
        throw new Error(`参数 --${key} 需要一个值`);
      }
      opts[key] = val;
      i++;
    } else {
      positional.push(a);
    }
  }
  return { opts, positional };
}

function run(command, args = [], options = {}) {
  const timeout = options.timeout ?? 15000;
  if (IS_WIN && /\.(cmd|bat)$/i.test(command)) {
    const quoteArg = (a) => {
      const s = String(a);
      return /[\s"&|<>^()%!]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const line = `"${command}"${args.length ? ' ' + args.map(quoteArg).join(' ') : ''}`;
    // /s + surrounding quotes lets cmd.exe preserve quoted executable paths with spaces.
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      encoding: 'utf8',
      windowsHide: true,
      windowsVerbatimArguments: true,
      timeout,
    });
  }
  return spawnSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
  });
}

function findOnPath(names) {
  for (const name of names) {
    if (IS_WIN) {
      const r = spawnSync('where', [name], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      if (r.status === 0) {
        const hit = (r.stdout || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .find((s) => s && fs.existsSync(s));
        if (hit) return hit;
      }
    } else {
      const r = spawnSync('sh', ['-lc', `command -v ${JSON.stringify(name)}`], {
        encoding: 'utf8',
        timeout: 5000,
      });
      const hit = (r.stdout || '').trim().split(/\r?\n/)[0];
      if (hit && fs.existsSync(hit)) return hit;
    }
  }
  return null;
}

function getOrcaProcessInfo() {
  if (IS_WIN) {
    const ps = [
      "$ps = Get-CimInstance Win32_Process -Filter \"Name='Orca.exe'\" -ErrorAction SilentlyContinue",
      "$p = $ps | Where-Object { $_.CommandLine -match '--user-data-dir=' } | Select-Object -First 1",
      "if (-not $p) { $p = $ps | Where-Object { $_.CommandLine -notmatch '--type=' } | Select-Object -First 1 }",
      "if (-not $p) { $p = $ps | Select-Object -First 1 }",
      "if ($p) { [pscustomobject]@{ CommandLine=$p.CommandLine; ExecutablePath=$p.ExecutablePath } | ConvertTo-Json -Compress }",
    ].join('; ');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    });
    if (r.status === 0 && r.stdout && r.stdout.trim()) {
      try {
        const p = JSON.parse(r.stdout.trim());
        const m = (p.CommandLine || '').match(/--user-data-dir(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s]+))/i);
        return {
          running: true,
          commandLine: p.CommandLine || '',
          executablePath: p.ExecutablePath || '',
          dataDir: m ? m[1] || m[2] || m[3] : null,
        };
      } catch {
        /* ignore parse failure */
      }
    }
    const l = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Orca.exe', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    if ((l.stdout || '').toLowerCase().includes('orca.exe')) {
      return { running: true, commandLine: '', executablePath: '', dataDir: null };
    }
    return { running: false };
  }

  try {
    const r = spawnSync('ps', ['-axo', 'command='], { encoding: 'utf8', timeout: 5000 });
    const candidates = (r.stdout || '')
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean)
      .filter((line) => {
        const exe = line.split(/\s+/)[0].replace(/^"|"$/g, '');
        return (
          /^(Orca|orca)(\.exe)?$/.test(path.basename(exe)) ||
          /Orca\.app\/Contents\/MacOS\/Orca/.test(line)
        );
      });
    const line = candidates.find((x) => /--user-data-dir/.test(x)) || candidates[0];
    if (!line) return { running: false };
    const m = line.match(/--user-data-dir(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s]+))/i);
    return {
      running: true,
      commandLine: line,
      executablePath: '',
      dataDir: m ? m[1] || m[2] || m[3] : null,
    };
  } catch {
    return { running: false };
  }
}

function defaultOrcaDataDir() {
  if (IS_WIN) return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'orca');
  if (IS_MAC) return path.join(os.homedir(), 'Library', 'Application Support', 'orca');
  return path.join(os.homedir(), '.config', 'orca');
}

function resolveOrcaDataDir(opts) {
  if (opts['orca-data-dir']) {
    return path.resolve(expandHome(opts['orca-data-dir']));
  }
  if (process.env.ORCA_USER_DATA_DIR) {
    return path.resolve(expandHome(process.env.ORCA_USER_DATA_DIR));
  }
  const proc = getOrcaProcessInfo();
  if (proc.running && proc.dataDir) return path.resolve(proc.dataDir);
  return defaultOrcaDataDir();
}

function profileDbPath(dataDir, profile = 'local-default') {
  return path.join(dataDir, 'profiles', profile, 'profile-state.db');
}

function normalizePath(p) {
  const resolved = path.resolve(p);
  return IS_WIN ? resolved.toLowerCase() : resolved;
}

function assertCanEditDataDir(dataDir, opts) {
  const proc = getOrcaProcessInfo();
  if (!proc.running) return;
  const target = normalizePath(dataDir);
  const runningDir = proc.dataDir ? normalizePath(proc.dataDir) : normalizePath(defaultOrcaDataDir());
  if (target === runningDir) {
    throw new Error(
      '检测到目标 Orca 正在运行。请先完全退出 Orca（托盘图标也退出），再重新运行本命令；' +
        '运行中直接改 profile-state.db 会被 Orca 覆盖或造成配置不一致。'
    );
  }
  // Editing a different (e.g. test) data dir while another Orca profile runs is allowed.
}

function loadSettings(dbPath, readOnly = true) {
  if (!fs.existsSync(dbPath)) throw new Error(`找不到 Orca profile 数据库: ${dbPath}`);
  let db;
  try {
    db = new DatabaseSync(dbPath, readOnly ? { readOnly: true } : undefined);
  } catch {
    db = new DatabaseSync(dbPath);
  }
  try {
    const row = db
      .prepare("SELECT payload, revision, content_hash FROM profile_state_documents WHERE domain='settings'")
      .get();
    if (!row) throw new Error('profile-state.db 中没有 settings 文档');
    const payload = row.payload;
    const actualHash = crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
    return {
      settings: JSON.parse(payload),
      revision: row.revision,
      storedHash: row.content_hash,
      hashOk: actualHash === row.content_hash,
      rawHash: actualHash,
    };
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

function saveSettings(dbPath, settings) {
  const db = new DatabaseSync(dbPath);
  try {
    const row = db
      .prepare("SELECT revision FROM profile_state_documents WHERE domain='settings'")
      .get();
    if (!row) throw new Error('profile-state.db 中没有 settings 文档');
    const payload = JSON.stringify(settings);
    const hash = crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
    const revision = Number(row.revision) + 1;
    db.prepare(
      "UPDATE profile_state_documents SET payload=?, revision=?, updated_at=?, content_hash=? WHERE domain='settings'"
    ).run(payload, revision, Date.now(), hash);
    try {
      const meta = db.prepare("SELECT value FROM profile_state_meta WHERE key='revision'").get();
      if (meta) {
        db.prepare("UPDATE profile_state_meta SET value=? WHERE key='revision'").run(
          String(Number(meta.value) + 1)
        );
      }
    } catch {
      /* older schema without meta revision */
    }
    return { revision, hash };
  } finally {
    db.close();
  }
}

function makeBackup(dbPath, label) {
  const backupDir = path.join(os.homedir(), '.orca-quickstart', 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = path.join(backupDir, `${label}-${stamp}.db`);
  const db = new DatabaseSync(dbPath);
  try {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      /* not in WAL mode */
    }
  } finally {
    db.close();
  }
  fs.copyFileSync(dbPath, out);
  // Validate copy is a readable SQLite file with the settings row.
  loadSettings(out, true);
  // Opening a WAL-mode copy read-only can leave empty -shm/-wal sidecars; keep the backup a single clean file.
  for (const suffix of ['-shm', '-wal']) {
    try {
      const sidecar = out + suffix;
      if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
    } catch {
      /* ignore cleanup failure */
    }
  }
  return out;
}

function quoteForShellIfNeeded(p) {
  return /[\s"]/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p;
}

function parseAgentSpecs(spec) {
  if (!spec) throw new Error('缺少 --agents，例如 "codebuddy=deepseek-v4.1-flash@high,opencode=opencode/deepseek-v4.1-flash-free@high"');
  return spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const eq = part.indexOf('=');
      if (eq < 1) throw new Error(`无法解析 agent 配置: ${part}`);
      const agent = part.slice(0, eq).trim();
      let rest = part.slice(eq + 1).trim();
      let effort = 'high';
      const at = rest.lastIndexOf('@');
      if (at > 0) {
        effort = rest.slice(at + 1).trim();
        rest = rest.slice(0, at).trim();
      }
      if (!agent || !rest) throw new Error(`无法解析 agent 配置: ${part}`);
      return { agent, model: rest, effort };
    });
}

function applyDefaults(settings, entries) {
  const launch =
    settings.agentLaunchChoices && typeof settings.agentLaunchChoices === 'object'
      ? { ...settings.agentLaunchChoices }
      : {};
  const native =
    settings.nativeChatSessionOptions && typeof settings.nativeChatSessionOptions === 'object'
      ? { ...settings.nativeChatSessionOptions }
      : {};
  for (const { agent, model, effort } of entries) {
    const prevLaunch = launch[agent] && typeof launch[agent] === 'object' ? launch[agent] : {};
    launch[agent] = {
      ...prevLaunch,
      model,
      options: { ...(prevLaunch.options || {}), effort },
    };
    const prevNative = native[agent] && typeof native[agent] === 'object' ? native[agent] : {};
    native[agent] = {
      ...prevNative,
      model,
      valuesByModel: {
        ...(prevNative.valuesByModel || {}),
        [model]: { ...((prevNative.valuesByModel || {})[model] || {}), effort },
      },
    };
  }
  settings.agentLaunchChoices = launch;
  settings.nativeChatSessionOptions = native;
  return settings;
}

function findOrcaCli(opts) {
  const explicit = opts['orca-cli'] || process.env.ORCA_CLI;
  if (explicit) {
    const p = path.resolve(expandHome(explicit));
    if (fs.existsSync(p)) return p;
  }
  const hit = findOnPath(IS_WIN ? ['orca.cmd', 'orca.exe', 'orca'] : ['orca']);
  if (hit) return hit;
  const proc = getOrcaProcessInfo();
  const candidates = [];
  if (proc.executablePath) {
    const dir = path.dirname(proc.executablePath);
    candidates.push(path.join(dir, 'resources', 'bin', 'orca.cmd'));
    candidates.push(path.join(dir, 'resources', 'bin', 'orca'));
    candidates.push(path.join(dir, '..', 'Resources', 'bin', 'orca'));
  }
  if (IS_WIN) {
    candidates.push(path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Orca', 'resources', 'bin', 'orca.cmd'));
    candidates.push('C:\\Program Files\\Orca\\resources\\bin\\orca.cmd');
  } else if (IS_MAC) {
    candidates.push('/Applications/Orca.app/Contents/Resources/bin/orca');
    candidates.push(path.join(os.homedir(), 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca'));
  } else {
    candidates.push('/opt/Orca/resources/bin/orca');
    candidates.push(path.join(os.homedir(), '.local', 'bin', 'orca'));
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

function commandVersion(cmd, args = ['--version']) {
  if (!cmd) return null;
  const r = run(cmd, args, { timeout: 8000 });
  const text = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
  const semver = text.match(/\b\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?\b/);
  return {
    ok: r.status === 0,
    version: semver ? semver[0] : text.split(/\r?\n/)[0].slice(0, 80) || null,
    raw: text.slice(0, 200),
  };
}

function readSettingsSummary(dataDir) {
  const dbPath = profileDbPath(dataDir);
  if (!fs.existsSync(dbPath)) {
    return { dbPath, exists: false };
  }
  const info = loadSettings(dbPath, true);
  const s = info.settings;
  return {
    dbPath,
    exists: true,
    revision: info.revision,
    hashOk: info.hashOk,
    defaultTuiAgent: s.defaultTuiAgent ?? null,
    agentCmdOverrides: s.agentCmdOverrides ?? {},
    agentLaunchChoices: s.agentLaunchChoices ?? {},
    nativeChatSessionOptions: s.nativeChatSessionOptions ?? {},
  };
}

function expandEnvHint(raw) {
  let s = raw.trim().replace(/^["']|["']$/g, '');
  s = s.replace(/%USERPROFILE%/gi, os.homedir()).replace(/\$HOME\b|\$\{HOME\}/g, os.homedir());
  s = s.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (_, k) => process.env[k] || `%${k}%`);
  return expandHome(s);
}

function detectCodebuddyConfigHint(dbSummary) {
  if (process.env.CODEBUDDY_CONFIG_DIR) {
    return {
      source: 'env:CODEBUDDY_CONFIG_DIR',
      configDir: path.resolve(expandEnvHint(process.env.CODEBUDDY_CONFIG_DIR)),
    };
  }
  const override = dbSummary?.agentCmdOverrides?.codebuddy;
  if (!override || typeof override !== 'string') return null;
  const cmdPath = override.trim().replace(/^["']|["']$/g, '');
  if (!fs.existsSync(cmdPath)) return null;
  try {
    const stat = fs.statSync(cmdPath);
    if (!stat.isFile() || stat.size > 65536) return null;
    const text = fs.readFileSync(cmdPath, 'utf8');
    const winMatch = text.match(/^\s*set\s+"?CODEBUDDY_CONFIG_DIR=([^"\r\n]+)"?/im);
    const shMatch = text.match(/^\s*(?:export\s+)?CODEBUDDY_CONFIG_DIR=("[^"]+"|'[^']+'|[^\s;]+)/m);
    const raw = winMatch?.[1] || shMatch?.[1];
    if (!raw) return null;
    return {
      source: `agentCmdOverrides.codebuddy (${cmdPath})`,
      configDir: path.resolve(expandEnvHint(raw)),
    };
  } catch {
    return null;
  }
}

function cmdDoctor(opts) {
  const dataDir = resolveOrcaDataDir(opts);
  const proc = getOrcaProcessInfo();
  const orcaCli = findOrcaCli(opts);
  const dbSummary = readSettingsSummary(dataDir);
  const cliMap = {
    node: process.version,
    orca: orcaCli,
    codebuddy: findOnPath(IS_WIN ? ['codebuddy.cmd', 'codebuddy.exe', 'codebuddy'] : ['codebuddy']),
    doubao: findOnPath(IS_WIN ? ['doubao.cmd', 'doubao.exe', 'doubao'] : ['doubao']),
    opencode: findOnPath(IS_WIN ? ['opencode.cmd', 'opencode.exe', 'opencode'] : ['opencode']),
    opencode2: findOnPath(IS_WIN ? ['opencode2.cmd', 'opencode2.exe', 'opencode2'] : ['opencode2']),
  };
  const versions = {};
  for (const [name, p] of Object.entries(cliMap)) {
    if (!p) {
      versions[name] = null;
      continue;
    }
    if (name === 'node') versions[name] = process.version;
    else if (path.isAbsolute(p)) versions[name] = commandVersion(p);
    else versions[name] = { ok: true, version: p };
  }

  let installedAgents = null;
  let installedError = null;
  if (orcaCli) {
    const r = run(orcaCli, ['agent', 'installed', '--json'], { timeout: 15000 });
    const out = `${r.stdout || ''}`;
    const start = out.indexOf('{');
    if (start >= 0) {
      try {
        const parsed = JSON.parse(out.slice(start));
        const agents = parsed?.result?.agents ?? parsed?.agents;
        if (parsed?.ok === false && parsed?.error) {
          const code = parsed.error.code ? `${parsed.error.code}: ` : '';
          installedError = `${code}${parsed.error.message || '未知错误'}`.slice(0, 300);
        } else if (Array.isArray(agents)) {
          installedAgents = agents;
        } else if (r.status !== 0) {
          installedError = `${(r.stderr || out || '无输出').trim().slice(0, 300)} (exit ${r.status})`;
        } else {
          installedError = '返回 JSON 中缺少 agents 列表';
        }
      } catch (e) {
        installedError = `JSON 解析失败: ${e.message}`;
      }
    } else {
      installedError = `${(r.stderr || out || '无输出').trim().slice(0, 300)} (exit ${r.status})`;
    }
  }

  const out = {
    platform: process.platform,
    node: process.version,
    orcaRunning: proc.running,
    orcaProcessDataDir: proc.dataDir || null,
    dataDir,
    db: dbSummary,
    codebuddyConfigHint: detectCodebuddyConfigHint(dbSummary),
    orcaCli,
    installedAgents,
    installedError,
    commands: cliMap,
    versions,
  };
  console.log(JSON.stringify(out, null, 2));
}

function cmdSetDefaults(opts) {
  const dataDir = resolveOrcaDataDir(opts);
  const profile = opts.profile || 'local-default';
  const dbPath = profileDbPath(dataDir, profile);
  assertCanEditDataDir(dataDir, opts);
  const entries = parseAgentSpecs(opts.agents);
  const backup = makeBackup(dbPath, 'profile-state-before-defaults');
  const info = loadSettings(dbPath, true);
  if (!info.hashOk) console.error('警告: 修改前 settings.content_hash 与 payload 不一致，仍按当前 payload 处理。');
  applyDefaults(info.settings, entries);
  const saved = saveSettings(dbPath, info.settings);
  console.log(
    JSON.stringify(
      {
        ok: true,
        dataDir,
        dbPath,
        backup,
        defaults: entries,
        revision: saved.revision,
        note: '默认模型/强度已写入 Orca；重启 Orca 后生效。',
      },
      null,
      2
    )
  );
}

function makeWrapperContent({ platform, doubaoCommand, model, effort, version }) {
  if (platform === 'win32') {
    return [
      '@echo off',
      'setlocal',
      'if /I "%~1"=="--version" goto version',
      'if /I "%~1"=="-v" goto version',
      'if /I "%~1"=="--help" goto help',
      'if /I "%~1"=="-h" goto help',
      'set "DOUBAO_CLI_NO_UPDATE_CHECK=1"',
      `call "${doubaoCommand}" acp serve --model "${model}" --effort "${effort}"`,
      'set "EC=%ERRORLEVEL%"',
      'endlocal & exit /b %EC%',
      ':version',
      `echo ${version}`,
      'endlocal & exit /b 0',
      ':help',
      `call "${doubaoCommand}" --help`,
      'set "EC=%ERRORLEVEL%"',
      'endlocal & exit /b %EC%',
      '',
    ].join('\r\n');
  }
  const shDoubleQuote = (s) =>
    String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/`/g, '\\`');
  return [
    '#!/bin/sh',
    'if [ "$1" = "--version" ] || [ "$1" = "-v" ]; then',
    '  echo "' + version + '"',
    '  exit 0',
    'fi',
    'if [ "$1" = "--help" ] || [ "$1" = "-h" ]; then',
    '  exec "' + shDoubleQuote(doubaoCommand) + '" --help',
    'fi',
    'export DOUBAO_CLI_NO_UPDATE_CHECK=1',
    'exec "' +
      shDoubleQuote(doubaoCommand) +
      '" acp serve --model "' +
      shDoubleQuote(model) +
      '" --effort "' +
      shDoubleQuote(effort) +
      '"',
    '',
  ].join('\n');
}

function resolveDoubaoCommand(opts) {
  const explicit = opts['doubao-cmd'] || process.env.DOUBAO_CLI;
  if (explicit) {
    const p = path.resolve(expandHome(explicit));
    if (fs.existsSync(p)) return p;
    const found = findOnPath([explicit]);
    if (found) return found;
    throw new Error(`找不到豆包 CLI: ${explicit}`);
  }
  const found = findOnPath(IS_WIN ? ['doubao.cmd', 'doubao.exe', 'doubao'] : ['doubao']);
  if (found) return found;
  const candidates = [];
  if (IS_WIN && process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, 'npm', 'doubao.cmd'));
  if (IS_WIN && process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Doubao', 'doubao.cmd'));
  }
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('PATH 中找不到 doubao。请先安装 @bytedance/doubao-cli，或通过 --doubao-cmd 指定绝对路径。');
}

function cmdBridgeDoubao(opts) {
  const dataDir = resolveOrcaDataDir(opts);
  const profile = opts.profile || 'local-default';
  const dbPath = profileDbPath(dataDir, profile);
  const slot = opts.slot || 'opencode2';
  if (slot === 'codebuddy' || slot === 'antigravity') {
    throw new Error(`禁止占用 ${slot} 槽位。默认使用空闲的 opencode2 槽位；如确需换槽请先用 --slot 指定其它空闲槽位。`);
  }
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(slot)) throw new Error(`非法槽位名: ${slot}`);
  if (slot === 'opencode') {
    console.error('警告: opencode 通常是 OpenCode 原生槽位；默认建议用 opencode2，确认它未被 OpenCode 2 使用。');
  }
  const model = opts.model;
  const effort = opts.effort || 'high';
  if (!model) throw new Error('缺少 --model（请先运行 doubao model list --json 获取当前账号的 DeepSeek V4.1 Flash 模型 ID）');
  assertCanEditDataDir(dataDir, opts);

  const doubaoCommand = resolveDoubaoCommand(opts);
  const ver = commandVersion(doubaoCommand);
  if (!ver.ok) throw new Error(`运行 doubao --version 失败: ${ver.raw}`);
  const semver = ver.version && /^\d+\.\d+\.\d+/.test(ver.version) ? ver.version : null;
  if (!semver) throw new Error(`无法从 doubao --version 解析版本号: ${ver.raw}`);

  const wrapperDir =
    opts['wrapper-dir'] ||
    (IS_WIN
      ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'orca-quickstart', 'bin')
      : path.join(os.homedir(), '.local', 'share', 'orca-quickstart', 'bin'));
  const wrapperPath = path.join(wrapperDir, IS_WIN ? `${slot}.cmd` : `${slot}.sh`);
  const wrapperContent = makeWrapperContent({
    platform: process.platform,
    doubaoCommand,
    model,
    effort,
    version: semver,
  });

  const info = loadSettings(dbPath, true);
  const existing = info.settings.agentCmdOverrides?.[slot];
  if (existing && !opts.replace) {
    throw new Error(
      `槽位 ${slot} 已有 agentCmdOverrides: ${existing}。确认要覆盖请追加 --replace；原数据库会先备份。`
    );
  }

  const plan = {
    slot,
    doubaoCommand,
    version: semver,
    model,
    effort,
    wrapperPath,
    backupNeeded: true,
    existingOverride: existing || null,
  };
  if (opts['dry-run']) {
    console.log(JSON.stringify({ ok: true, dryRun: true, plan, wrapperContent, dbPath }, null, 2));
    return;
  }

  fs.mkdirSync(wrapperDir, { recursive: true });
  if (fs.existsSync(wrapperPath)) {
    const old = fs.readFileSync(wrapperPath, 'utf8');
    if (old !== wrapperContent) {
      const bak = `${wrapperPath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      fs.writeFileSync(bak, old, 'utf8');
      plan.oldWrapperBackup = bak;
    }
  }
  fs.writeFileSync(wrapperPath, wrapperContent, 'utf8');
  if (!IS_WIN) fs.chmodSync(wrapperPath, 0o755);

  const backup = makeBackup(dbPath, `profile-state-before-${slot}-doubao-bridge`);
  if (!info.hashOk) console.error('警告: 修改前 settings.content_hash 与 payload 不一致，仍按当前 payload 处理。');
  const s = info.settings;
  s.agentCmdOverrides = s.agentCmdOverrides && typeof s.agentCmdOverrides === 'object' ? { ...s.agentCmdOverrides } : {};
  s.agentCmdOverrides[slot] = quoteForShellIfNeeded(wrapperPath);
  applyDefaults(s, [{ agent: slot, model, effort }]);
  const saved = saveSettings(dbPath, s);

  console.log(
    JSON.stringify(
      {
        ok: true,
        ...plan,
        backup,
        revision: saved.revision,
        next: [
          '重启 Orca（完全退出后重新打开）',
          `运行: orca agent installed --json ，确认出现 ${slot}`,
          '在 Orca 中新建该 agent 的 Chat 测试，或按 SKILL.md 用 orca agent launch 验证',
          `回滚: 关闭 Orca 后运行 node scripts/orca-setup.mjs rollback --backup "${backup}" --orca-data-dir "${dataDir}"`,
        ],
      },
      null,
      2
    )
  );
}

function cmdUnbridge(opts) {
  const dataDir = resolveOrcaDataDir(opts);
  const profile = opts.profile || 'local-default';
  const dbPath = profileDbPath(dataDir, profile);
  const slot = opts.slot || 'opencode2';
  assertCanEditDataDir(dataDir, opts);
  const backup = makeBackup(dbPath, `profile-state-before-unbridge-${slot}`);
  const info = loadSettings(dbPath, true);
  const s = info.settings;
  const removedOverride = Boolean(s.agentCmdOverrides && s.agentCmdOverrides[slot]);
  if (removedOverride) delete s.agentCmdOverrides[slot];
  if (s.agentLaunchChoices && s.agentLaunchChoices[slot]) delete s.agentLaunchChoices[slot];
  if (s.nativeChatSessionOptions && s.nativeChatSessionOptions[slot]) delete s.nativeChatSessionOptions[slot];
  const saved = saveSettings(dbPath, s);
  console.log(JSON.stringify({ ok: true, slot, removedOverride, backup, revision: saved.revision }, null, 2));
}

function cmdRollback(opts) {
  const dataDir = resolveOrcaDataDir(opts);
  const profile = opts.profile || 'local-default';
  const dbPath = profileDbPath(dataDir, profile);
  if (!opts.backup) throw new Error('缺少 --backup <备份 db 路径>');
  const backup = path.resolve(expandHome(opts.backup));
  if (!fs.existsSync(backup)) throw new Error(`找不到备份文件: ${backup}`);
  assertCanEditDataDir(dataDir, opts);
  if (fs.existsSync(dbPath)) makeBackup(dbPath, 'profile-state-before-rollback');
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = dbPath + suffix;
    if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
  }
  fs.copyFileSync(backup, dbPath);
  loadSettings(dbPath, true);
  console.log(JSON.stringify({ ok: true, restoredFrom: backup, dbPath, note: '请重新启动 Orca。' }, null, 2));
}

function cmdConfigureCodebuddy(opts) {
  const defaultDir = process.env.CODEBUDDY_CONFIG_DIR
    ? expandEnvHint(process.env.CODEBUDDY_CONFIG_DIR)
    : path.join(os.homedir(), '.codebuddy');
  const file = path.resolve(expandHome(opts.file || path.join(defaultDir, 'settings.json')));
  let warning = null;
  if (!opts.file && !process.env.CODEBUDDY_CONFIG_DIR) {
    try {
      const dbSummary = readSettingsSummary(resolveOrcaDataDir(opts));
      const hint = detectCodebuddyConfigHint(dbSummary);
      if (hint && normalizePath(hint.configDir) !== normalizePath(defaultDir)) {
        warning =
          `检测到 ${hint.source} 设置了 CODEBUDDY_CONFIG_DIR=${hint.configDir}，` +
          `本次写入的是 ${file}。若需修改该隔离目录的配置，请传入 --file "${path.join(hint.configDir, 'settings.json')}"。`;
      }
    } catch {
      /* ignore hint lookup failure */
    }
  }
  let data = {};
  let backup = null;
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    data = JSON.parse(raw);
    backup = `${file}.bak-orca-quickstart-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(file, backup);
  }
  data.model = opts.model || 'deepseek-v4.1-flash';
  data.reasoningEffort = opts.effort || 'high';
  if (opts.context) data.contextWindow = opts.context;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
  const result = {
    ok: true,
    file,
    backup,
    model: data.model,
    reasoningEffort: data.reasoningEffort,
    contextWindow: data.contextWindow ?? null,
  };
  if (warning) result.warning = warning;
  console.log(JSON.stringify(result, null, 2));
}

function stripJsonComments(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inString) {
      out += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      continue;
    }
    if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += c;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function parseJsonc(text) {
  try {
    return JSON.parse(text);
  } catch {
    return JSON.parse(stripJsonComments(text));
  }
}

function cmdConfigureOpencode(opts) {
  const file = path.resolve(
    expandHome(opts.file || path.join(os.homedir(), '.config', 'opencode', 'opencode.jsonc'))
  );
  const model = opts.model || 'opencode/deepseek-v4.1-flash-free';
  const effort = opts.effort || 'high';
  let data = { $schema: 'https://opencode.ai/config.json' };
  let backup = null;
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    data = parseJsonc(raw);
    backup = `${file}.bak-orca-quickstart-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(file, backup);
  }
  data.model = model;
  const slash = model.indexOf('/');
  const provider = slash > 0 ? model.slice(0, slash) : null;
  const modelPart = slash > 0 ? model.slice(slash + 1) : model;
  const baseModel = modelPart.split('#')[0];
  data.agents = data.agents && typeof data.agents === 'object' ? data.agents : {};
  data.agents.build = data.agents.build && typeof data.agents.build === 'object' ? data.agents.build : {};
  data.agents.build.model = model.includes('#') ? model : `${model}#${effort}`;
  if (provider === 'opencode') {
    data.providers = data.providers && typeof data.providers === 'object' ? data.providers : {};
    data.providers.opencode = data.providers.opencode && typeof data.providers.opencode === 'object' ? data.providers.opencode : {};
    data.providers.opencode.models =
      data.providers.opencode.models && typeof data.providers.opencode.models === 'object'
        ? data.providers.opencode.models
        : {};
    data.providers.opencode.models[baseModel] =
      data.providers.opencode.models[baseModel] && typeof data.providers.opencode.models[baseModel] === 'object'
        ? data.providers.opencode.models[baseModel]
        : {};
    data.providers.opencode.models[baseModel].settings =
      data.providers.opencode.models[baseModel].settings &&
      typeof data.providers.opencode.models[baseModel].settings === 'object'
        ? data.providers.opencode.models[baseModel].settings
        : {};
    data.providers.opencode.models[baseModel].settings.reasoningEffort = effort;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
  console.log(
    JSON.stringify(
      { ok: true, file, backup, model: data.model, buildModel: data.agents.build.model, effort, note: '注释不会保留（原文件已备份）。' },
      null,
      2
    )
  );
}

function cmdSessionInfo(opts) {
  const dataDir = resolveOrcaDataDir(opts);
  const dbPath = path.join(dataDir, 'agent-session-domain.db');
  if (!opts.session) throw new Error('缺少 --session <sessionId>');
  if (!fs.existsSync(dbPath)) throw new Error(`找不到 agent-session-domain.db: ${dbPath}`);
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    db = new DatabaseSync(dbPath);
  }
  try {
    const row = db
      .prepare('SELECT session_id, record_json FROM agent_session_records WHERE session_id=?')
      .get(opts.session);
    if (!row) throw new Error(`找不到 session: ${opts.session}`);
    const o = JSON.parse(row.record_json);
    console.log(
      JSON.stringify(
        {
          sessionId: row.session_id,
          provider: o.provider ?? null,
          options: o.options ?? null,
          sessionOptions: o.sessionOptions ?? null,
          permissionMode: o.permissionMode ?? null,
        },
        null,
        2
      )
    );
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

const HELP = `orca-quickstart helper

用法:
  node scripts/orca-setup.mjs doctor [--orca-data-dir <dir>] [--orca-cli <path>]
  node scripts/orca-setup.mjs set-defaults --agents "codebuddy=deepseek-v4.1-flash@high,opencode=opencode/deepseek-v4.1-flash-free@high"
  node scripts/orca-setup.mjs bridge-doubao --slot opencode2 --doubao-cmd <doubao 路径> --model <doubao模型ID> --effort high [--replace] [--dry-run]
  node scripts/orca-setup.mjs unbridge --slot opencode2
  node scripts/orca-setup.mjs rollback --backup <备份db路径>
  node scripts/orca-setup.mjs configure-codebuddy --model deepseek-v4.1-flash --effort high --context max
  node scripts/orca-setup.mjs configure-opencode --model opencode/deepseek-v4.1-flash-free --effort high
  node scripts/orca-setup.mjs session-info --session <Orca sessionId>

所有会改 profile-state.db 的命令都要求：先完全退出 Orca。脚本会先备份到 ~/.orca-quickstart/backups/。
自定义 Orca 数据目录时额外传 --orca-data-dir <数据目录>（其下应有 profiles/local-default/profile-state.db）。
`;

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv.shift();
  if (!cmd || ['help', '--help', '-h'].includes(cmd)) {
    console.log(HELP);
    return;
  }
  const { opts } = parseOptions(argv);
  if (opts.help) {
    console.log(HELP);
    return;
  }
  switch (cmd) {
    case 'doctor':
      cmdDoctor(opts);
      break;
    case 'set-defaults':
      cmdSetDefaults(opts);
      break;
    case 'bridge-doubao':
      cmdBridgeDoubao(opts);
      break;
    case 'unbridge':
      cmdUnbridge(opts);
      break;
    case 'rollback':
      cmdRollback(opts);
      break;
    case 'configure-codebuddy':
      cmdConfigureCodebuddy(opts);
      break;
    case 'configure-opencode':
      cmdConfigureOpencode(opts);
      break;
    case 'session-info':
      cmdSessionInfo(opts);
      break;
    default:
      console.error(`未知命令: ${cmd}\n`);
      console.log(HELP);
      process.exitCode = 2;
  }
}

try {
  main();
} catch (e) {
  console.error(`ERROR: ${e.message}`);
  process.exitCode = 1;
}