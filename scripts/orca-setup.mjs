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

// node:sqlite still emits ExperimentalWarning on Node 22/24. Suppress only that
// warning during the dynamic import so stderr stays clean for callers/JSON consumers.
let DatabaseSync;
{
  const originalEmitWarning = process.emitWarning;
  process.emitWarning = function (warning, ...args) {
    const text = typeof warning === 'string' ? warning : warning?.message || '';
    const detail = args.map((x) => String(x)).join(' ');
    if (/SQLite is an experimental feature/i.test(`${text} ${detail}`)) return;
    return originalEmitWarning.call(this, warning, ...args);
  };
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } finally {
    process.emitWarning = originalEmitWarning;
  }
}

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const RESERVED_SLOTS = new Set(['codebuddy', 'antigravity']);
const DEFAULT_BACKUP_KEEP = 30;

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

function findPowerShell() {
  if (!IS_WIN) return null;
  const hit = findOnPath(['pwsh.exe', 'pwsh']);
  return hit || 'powershell.exe';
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
    const r = spawnSync(findPowerShell(), ['-NoProfile', '-NonInteractive', '-Command', ps], {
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
  if (process.env.ORCA_USER_DATA_PATH) {
    return path.resolve(expandHome(process.env.ORCA_USER_DATA_PATH));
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

function resolveProfile(opts) {
  const profile = opts.profile || 'local-default';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(profile) || profile.includes('..')) {
    throw new Error(`非法 profile 名: ${profile}`);
  }
  return profile;
}

function resolveSlotName(opts, { warnOnOpenCode = false } = {}) {
  const raw = opts.slot || 'opencode2';
  const slot = String(raw).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slot)) throw new Error(`非法槽位名: ${raw}（只允许字母、数字和连字符）`);
  if (RESERVED_SLOTS.has(slot)) {
    throw new Error(`禁止占用 ${slot} 槽位。默认使用空闲的 opencode2 槽位；如确需换槽请先用 --slot 指定其它空闲槽位。`);
  }
  if (warnOnOpenCode && slot === 'opencode') {
    console.error('警告: opencode 通常是 OpenCode 原生槽位；默认建议用 opencode2，确认它未被 OpenCode 2 使用。');
  }
  return slot;
}

function cloneJson(value) {
  return value == null ? null : JSON.parse(JSON.stringify(value));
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

function resolveBackupDir(opts = {}) {
  const configured = opts['backup-dir'] || process.env.ORCA_QUICKSTART_BACKUP_DIR;
  return configured
    ? path.resolve(expandHome(configured))
    : path.join(os.homedir(), '.orca-quickstart', 'backups');
}

function parseKeepBackups(opts) {
  if (opts['keep-backups'] === undefined) return DEFAULT_BACKUP_KEEP;
  const n = Number(opts['keep-backups']);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error('--keep-backups 需要非负整数（0 表示不自动清理）');
  }
  return n;
}

function pruneBackups(backupDir, keep, currentFile = null) {
  if (keep <= 0) return [];
  let names;
  try {
    names = fs.readdirSync(backupDir);
  } catch {
    return [];
  }
  const backups = names
    .filter((name) => /^profile-state-.*\.db$/i.test(name))
    .map((name) => {
      const file = path.join(backupDir, name);
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(file).mtimeMs;
      } catch {
        /* ignore */
      }
      return { file, mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  const keepFiles = new Set(backups.slice(0, keep).map((b) => b.file));
  if (currentFile) keepFiles.add(path.resolve(currentFile));
  const removed = [];
  for (const { file } of backups) {
    if (keepFiles.has(path.resolve(file))) continue;
    for (const extra of ['', '-wal', '-shm', '-journal', '.bridge.json']) {
      try {
        if (fs.existsSync(file + extra)) fs.unlinkSync(file + extra);
      } catch {
        /* best effort */
      }
    }
    removed.push(file);
  }
  return removed;
}

function makeBackup(dbPath, label, opts = {}) {
  const backupDir = resolveBackupDir(opts);
  const keep = parseKeepBackups(opts);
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
  for (const suffix of ['-shm', '-wal', '-journal']) {
    try {
      const sidecar = out + suffix;
      if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
    } catch {
      /* ignore cleanup failure */
    }
  }
  pruneBackups(backupDir, keep, out);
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

function readSettingsSummary(dataDir, profile = 'local-default') {
  const dbPath = profileDbPath(dataDir, profile);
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
    disabledTuiAgents: Array.isArray(s.disabledTuiAgents) ? s.disabledTuiAgents : [],
    customAcpAgents: Array.isArray(s.customAcpAgents) ? s.customAcpAgents : [],
    agentCmdOverrides: s.agentCmdOverrides ?? {},
    agentLaunchChoices: s.agentLaunchChoices ?? {},
    nativeChatSessionOptions: s.nativeChatSessionOptions ?? {},
  };
}

function readPortableSettings(dataDir) {
  const file = path.join(dataDir, 'settings.json');
  if (!fs.existsSync(file)) return { path: file, exists: false, defaultAgent: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return {
      path: file,
      exists: true,
      defaultAgent: parsed?.['agents.defaultAgent'] ?? null,
      openAs: parsed?.['agents.openAs'] ?? null,
    };
  } catch (e) {
    return { path: file, exists: true, parseError: e.message };
  }
}

function expandEnvHint(raw) {
  let s = String(raw).trim().replace(/^["']|["']$/g, '');
  s = s.replace(/%USERPROFILE%/gi, os.homedir()).replace(/\$HOME\b|\$\{HOME\}/g, os.homedir());
  s = s.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (_, k) => process.env[k] || `%${k}%`);
  s = s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, a, b) => {
    const name = a || b;
    return process.env[name] || `$${name}`;
  });
  return expandHome(s);
}

function detectCodebuddyConfigHint(dbSummary) {
  const expandDir = (raw) => path.resolve(expandEnvHint(raw));
  if (process.env.CODEBUDDY_CONFIG_DIR) {
    return {
      source: 'env:CODEBUDDY_CONFIG_DIR',
      configDir: expandDir(process.env.CODEBUDDY_CONFIG_DIR),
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
    const psMatch = text.match(/^\s*\$env:CODEBUDDY_CONFIG_DIR\s*=\s*["']([^"']+)["']/im);
    const shMatch = text.match(
      /^\s*(?:export\s+)?CODEBUDDY_CONFIG_DIR=("[^"]+"|'[^']+'|[^\s;]+)/m
    );
    const raw = winMatch?.[1] || psMatch?.[1] || shMatch?.[1];
    if (!raw) return null;
    return {
      source: `agentCmdOverrides.codebuddy (${cmdPath})`,
      configDir: expandDir(raw),
    };
  } catch {
    return null;
  }
}

function resolveOverridePath(command) {
  const raw = String(command || '').trim().replace(/^["']|["']$/g, '');
  if (!raw) return { raw, resolved: null };
  if (fs.existsSync(raw)) return { raw, resolved: path.resolve(raw) };
  const expanded = path.resolve(expandHome(expandEnvHint(raw)));
  if (fs.existsSync(expanded)) return { raw, resolved: expanded };
  const hit = findOnPath(IS_WIN ? [raw, `${raw}.cmd`, `${raw}.exe`] : [raw]);
  if (hit) return { raw, resolved: hit };
  return { raw, resolved: null };
}

function inspectOverrideTargets(dbSummary) {
  const overrides = dbSummary?.agentCmdOverrides;
  if (!overrides || typeof overrides !== 'object') return {};
  const out = {};
  for (const [slot, command] of Object.entries(overrides)) {
    if (!command) continue;
    const { raw, resolved } = resolveOverridePath(command);
    if (!resolved) {
      out[slot] = {
        command: raw,
        resolvedPath: null,
        exists: false,
        ok: false,
        version: null,
        semverOk: false,
        error: '文件不存在或命令不在 PATH',
      };
      continue;
    }
    const v = commandVersion(resolved);
    const semverOk = Boolean(v?.ok && v.version && /^\d+\.\d+\.\d+/.test(v.version));
    const item = {
      command: raw,
      resolvedPath: resolved,
      exists: true,
      ok: Boolean(v?.ok),
      version: v?.version ?? null,
      semverOk,
      raw: v?.raw ?? null,
    };
    if (!semverOk) item.error = v?.ok ? '版本输出不是合法 semver' : '执行 --version 失败';
    out[slot] = item;
  }
  return out;
}

function cmdDoctor(opts) {
  const dataDir = resolveOrcaDataDir(opts);
  const profile = resolveProfile(opts);
  const proc = getOrcaProcessInfo();
  const orcaCli = findOrcaCli(opts);
  const dbSummary = readSettingsSummary(dataDir, profile);
  const cliMap = {
    node: process.version,
    orca: orcaCli,
    pwsh: findOnPath(IS_WIN ? ['pwsh.exe', 'pwsh'] : ['pwsh']),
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
  if (!orcaCli) {
    installedError = '未找到 orca CLI；请用 --orca-cli <path> 指定，或确认 Orca 已安装。';
  } else {
    const r = run(orcaCli, ['agent', 'installed', '--json'], { timeout: 15000 });
    const out = `${r.stdout || ''}`;
    const start = out.indexOf('{');
    if (start >= 0) {
      try {
        const parsed = JSON.parse(out.slice(start));
        if (parsed?.ok === false) {
          const err = parsed.error;
          if (typeof err === 'string') installedError = err;
          else if (err && typeof err === 'object') {
            installedError = [err.code, err.message].filter(Boolean).join(': ') || JSON.stringify(err);
          } else installedError = JSON.stringify(parsed);
        } else {
          installedAgents = parsed?.result?.agents ?? parsed?.agents ?? null;
          if (installedAgents == null) installedError = 'orca agent installed 输出缺少 agents 字段';
        }
      } catch (e) {
        installedError = `JSON 解析失败: ${e.message}`;
      }
    } else {
      installedError = `${(r.stderr || out || '无输出').trim().slice(0, 300)} (exit ${r.status})`;
    }
  }

  const runningEffectiveDataDir = proc.running
    ? path.resolve(proc.dataDir || defaultOrcaDataDir())
    : null;
  const dataDirMismatch =
    runningEffectiveDataDir && normalizePath(runningEffectiveDataDir) !== normalizePath(dataDir)
      ? {
          configuredDataDir: dataDir,
          runningDataDir: runningEffectiveDataDir,
          warning:
            '当前运行的 Orca 窗口使用的数据目录与目标配置目录不一致（常见于误点了未带 --user-data-dir 参数的任务栏旧图标）。请退出当前 Orca 并使用带正确数据目录参数的快捷方式重新打开。',
        }
      : null;

  const out = {
    platform: process.platform,
    node: process.version,
    orcaRunning: proc.running,
    orcaProcessDataDir: proc.dataDir || null,
    dataDir,
    dataDirMismatch,
    profile,
    portableSettings: readPortableSettings(dataDir),
    db: dbSummary,
    codebuddyConfigHint: detectCodebuddyConfigHint(dbSummary),
    overrideTargets: inspectOverrideTargets(dbSummary),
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
  const profile = resolveProfile(opts);
  const dbPath = profileDbPath(dataDir, profile);
  assertCanEditDataDir(dataDir, opts);
  const entries = parseAgentSpecs(opts.agents);
  const info = loadSettings(dbPath, true);
  if (opts['dry-run']) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          dryRun: true,
          dataDir,
          profile,
          dbPath,
          backupNeeded: true,
          backupDir: resolveBackupDir(opts),
          defaults: entries,
        },
        null,
        2
      )
    );
    return;
  }
  const backup = makeBackup(dbPath, 'profile-state-before-defaults', opts);
  if (!info.hashOk) console.error('警告: 修改前 settings.content_hash 与 payload 不一致，仍按当前 payload 处理。');
  applyDefaults(info.settings, entries);
  const saved = saveSettings(dbPath, info.settings);
  console.log(
    JSON.stringify(
      {
        ok: true,
        dataDir,
        profile,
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
      // Keep Orca-provided ORCA_* env: this wrapper launches a per-session
      // `acp serve` process, not a shared background service.
      'if /I "%~1"=="--version" goto version',
      'if /I "%~1"=="-v" goto version',
      'if /I "%~1"=="--help" goto help',
      'if /I "%~1"=="-h" goto help',
      'set "DOUBAO_CLI_NO_UPDATE_CHECK=1"',
      `call "${doubaoCommand}" acp serve --model "${model}" --effort "${effort}" %*`,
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
      '" "$@"',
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
  const profile = resolveProfile(opts);
  const dbPath = profileDbPath(dataDir, profile);
  const slot = resolveSlotName(opts, { warnOnOpenCode: true });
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
  const s = info.settings;
  const existing = s.agentCmdOverrides?.[slot];
  if (existing && !opts.replace) {
    throw new Error(
      `槽位 ${slot} 已有 agentCmdOverrides: ${existing}。确认要覆盖请追加 --replace；原数据库会先备份。`
    );
  }

  // Snapshot only this slot's pre-bridge values so `unbridge` can restore them
  // without discarding later changes made to other slots.
  const previous = {
    override: existing ?? null,
    launchChoice: cloneJson(s.agentLaunchChoices?.[slot] ?? null),
    nativeChatSessionOption: cloneJson(s.nativeChatSessionOptions?.[slot] ?? null),
  };
  const backupDir = resolveBackupDir(opts);
  const plan = {
    slot,
    doubaoCommand,
    version: semver,
    model,
    effort,
    wrapperPath,
    backupDir,
    backupNeeded: true,
    existingOverride: existing || null,
    previous,
  };
  if (opts['dry-run']) {
    console.log(JSON.stringify({ ok: true, dryRun: true, profile, dbPath, plan, wrapperContent }, null, 2));
    return;
  }

  const backup = makeBackup(dbPath, `profile-state-before-${slot}-doubao-bridge`, opts);
  const manifestPath = `${backup}.bridge.json`;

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

  if (!info.hashOk) console.error('警告: 修改前 settings.content_hash 与 payload 不一致，仍按当前 payload 处理。');
  s.agentCmdOverrides = s.agentCmdOverrides && typeof s.agentCmdOverrides === 'object' ? { ...s.agentCmdOverrides } : {};
  s.agentCmdOverrides[slot] = quoteForShellIfNeeded(wrapperPath);
  applyDefaults(s, [{ agent: slot, model, effort }]);
  const saved = saveSettings(dbPath, s);
  fs.writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        version: 1,
        slot,
        wrapperPath,
        model,
        effort,
        createdAt: new Date().toISOString(),
        previous,
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        ...plan,
        backup,
        restoreManifest: manifestPath,
        revision: saved.revision,
        next: [
          '重启 Orca（完全退出后重新打开）',
          `运行: orca agent installed --json ，确认出现 ${slot}`,
          '在 Orca 中新建该 agent 的 Chat 测试，或按 SKILL.md 用 orca agent launch 验证',
          `回滚: 关闭 Orca 后运行 node scripts/orca-setup.mjs unbridge --slot ${slot} --orca-data-dir "${dataDir}"（会读取 ${manifestPath} 恢复桥接前配置）`,
        ],
      },
      null,
      2
    )
  );
}

function loadBridgeManifest(opts, slot) {
  const candidates = [];
  const explicitManifest = opts.manifest ? path.resolve(expandHome(opts.manifest)) : null;
  if (explicitManifest) {
    if (!fs.existsSync(explicitManifest)) throw new Error(`找不到桥接清单: ${explicitManifest}`);
    candidates.push(explicitManifest);
  }
  if (opts.backup) {
    const p = path.resolve(expandHome(opts.backup));
    candidates.push(p.endsWith('.bridge.json') ? p : `${p}.bridge.json`);
  }
  const dir = resolveBackupDir(opts);
  if (fs.existsSync(dir)) {
    const fromDir = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith('.bridge.json'))
      .map((name) => path.join(dir, name))
      .map((file) => {
        let mtime = 0;
        try {
          mtime = fs.statSync(file).mtimeMs;
        } catch {
          /* ignore */
        }
        return { file, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime)
      .map((x) => x.file);
    candidates.push(...fromDir);
  }
  const seen = new Set();
  for (const file of candidates) {
    const resolved = path.resolve(file);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    if (!fs.existsSync(resolved)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(resolved, 'utf8'));
      if (
        String(manifest.slot || '').toLowerCase() === slot &&
        manifest.previous &&
        typeof manifest.previous === 'object'
      ) {
        return { ...manifest, _path: resolved };
      }
    } catch (e) {
      if (explicitManifest && resolved === explicitManifest) {
        throw new Error(`桥接清单解析失败: ${resolved}: ${e.message}`);
      }
    }
  }
  return null;
}

function cmdUnbridge(opts) {
  const dataDir = resolveOrcaDataDir(opts);
  const profile = resolveProfile(opts);
  const dbPath = profileDbPath(dataDir, profile);
  const slot = resolveSlotName(opts);
  assertCanEditDataDir(dataDir, opts);
  const info = loadSettings(dbPath, true);
  const s = info.settings;
  const currentOverride = s.agentCmdOverrides?.[slot] ?? null;
  const manifest = loadBridgeManifest(opts, slot);
  const previous = manifest?.previous || null;
  const manifestWrapper = manifest?.wrapperPath ? quoteForShellIfNeeded(manifest.wrapperPath) : null;
  const removedOverride = Boolean(
    currentOverride && (!manifestWrapper || currentOverride === manifestWrapper)
  );
  const plan = {
    slot,
    profile,
    dbPath,
    hadOverride: Boolean(currentOverride),
    removedOverride,
    backupNeeded: true,
    backupDir: resolveBackupDir(opts),
    restoreManifest: manifest?._path || null,
    restoreFromManifest: Boolean(previous),
    previous: previous
      ? {
          override: previous.override ?? null,
          launchChoice: previous.launchChoice ?? null,
          nativeChatSessionOption: previous.nativeChatSessionOption ?? null,
        }
      : null,
  };
  if (opts['dry-run']) {
    console.log(JSON.stringify({ ok: true, dryRun: true, plan }, null, 2));
    return;
  }

  const backup = makeBackup(dbPath, `profile-state-before-unbridge-${slot}`, opts);
  if (s.agentCmdOverrides) {
    if (previous) {
      if (previous.override == null) delete s.agentCmdOverrides[slot];
      else s.agentCmdOverrides[slot] = previous.override;
    } else {
      delete s.agentCmdOverrides[slot];
    }
  }
  if (previous) {
    if (s.agentLaunchChoices) {
      if (previous.launchChoice == null) delete s.agentLaunchChoices[slot];
      else s.agentLaunchChoices[slot] = cloneJson(previous.launchChoice);
    }
    if (s.nativeChatSessionOptions) {
      if (previous.nativeChatSessionOption == null) delete s.nativeChatSessionOptions[slot];
      else s.nativeChatSessionOptions[slot] = cloneJson(previous.nativeChatSessionOption);
    }
  }
  const saved = saveSettings(dbPath, s);
  const out = {
    ok: true,
    profile,
    slot,
    dbPath,
    removedOverride,
    restoredFromManifest: Boolean(previous),
    restoreManifest: manifest?._path || null,
    preservedLaunchChoice: !previous && Boolean(s.agentLaunchChoices?.[slot]),
    preservedNativeChatSessionOption: !previous && Boolean(s.nativeChatSessionOptions?.[slot]),
    backup,
    revision: saved.revision,
  };
  if (!previous) {
    out.warning =
      '未找到桥接清单；只移除了 agentCmdOverrides，保留当前模型选择。需要整库恢复请使用 rollback --backup <桥接前的备份>';
  }
  console.log(JSON.stringify(out, null, 2));
}

function cmdRollback(opts) {
  const dataDir = resolveOrcaDataDir(opts);
  const profile = resolveProfile(opts);
  const dbPath = profileDbPath(dataDir, profile);
  if (!opts.backup) throw new Error('缺少 --backup <备份 db 路径>');
  const backup = path.resolve(expandHome(opts.backup));
  if (!fs.existsSync(backup)) throw new Error(`找不到备份文件: ${backup}`);
  const backupInfo = loadSettings(backup, true);
  if (!backupInfo.hashOk) {
    throw new Error(`备份文件校验失败（content_hash 与 payload 不一致），拒绝回滚: ${backup}`);
  }
  if (opts['dry-run']) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          dryRun: true,
          plan: {
            backup,
            dataDir,
            profile,
            dbPath,
            backupHashOk: backupInfo.hashOk,
            preRollbackBackupNeeded: fs.existsSync(dbPath),
            backupDir: resolveBackupDir(opts),
          },
        },
        null,
        2
      )
    );
    return;
  }
  assertCanEditDataDir(dataDir, opts);
  const preRollbackBackup = fs.existsSync(dbPath)
    ? makeBackup(dbPath, 'profile-state-before-rollback', opts)
    : null;
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = dbPath + suffix;
    if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
  }
  fs.copyFileSync(backup, dbPath);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = dbPath + suffix;
    if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
  }
  const restored = loadSettings(dbPath, true);
  if (!restored.hashOk) throw new Error('回滚后校验失败：settings.content_hash 与 payload 不一致。');
  console.log(
    JSON.stringify(
      {
        ok: true,
        restoredFrom: backup,
        preRollbackBackup,
        dbPath,
        hashOk: restored.hashOk,
        note: '请重新启动 Orca。',
      },
      null,
      2
    )
  );
}

function cmdConfigureCodebuddy(opts) {
  const defaultDir = process.env.CODEBUDDY_CONFIG_DIR
    ? path.resolve(expandEnvHint(process.env.CODEBUDDY_CONFIG_DIR))
    : path.join(os.homedir(), '.codebuddy');
  const file = path.resolve(expandHome(opts.file || path.join(defaultDir, 'settings.json')));
  let warning = null;
  if (!opts.file && !process.env.CODEBUDDY_CONFIG_DIR) {
    try {
      const hint = detectCodebuddyConfigHint(
        readSettingsSummary(resolveOrcaDataDir(opts), resolveProfile(opts))
      );
      if (hint && normalizePath(hint.configDir) !== normalizePath(defaultDir)) {
        warning =
          `检测到 ${hint.source} 设置了 CODEBUDDY_CONFIG_DIR=${hint.configDir}，` +
          `本次写入的是 ${file}。若需修改该隔离目录的配置，请传入 --file "${path.join(hint.configDir, 'settings.json')}"。`;
      }
    } catch {
      /* ignore hint lookup failure */
    }
  }
  const exists = fs.existsSync(file);
  let data = {};
  let backup = null;
  if (exists) {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    data = JSON.parse(raw);
    backup = `${file}.bak-orca-quickstart-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  }
  data.model = opts.model || 'deepseek-v4.1-flash';
  data.reasoningEffort = opts.effort || 'high';
  if (opts.context) data.contextWindow = opts.context;
  const summary = {
    ok: true,
    file,
    backup: null,
    backupNeeded: exists,
    model: data.model,
    reasoningEffort: data.reasoningEffort,
    contextWindow: data.contextWindow ?? null,
  };
  if (warning) summary.warning = warning;
  if (opts['dry-run']) {
    console.log(JSON.stringify({ ...summary, dryRun: true }, null, 2));
    return;
  }
  if (exists) fs.copyFileSync(file, backup);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ ...summary, backup }, null, 2));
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
  return out;
}

// Remove trailing commas only outside string literals. A naive global regex
// corrupts values like "hello, }" or regex-like text inside strings.
function stripTrailingCommas(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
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
    if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += c;
  }
  return out;
}

function parseJsonc(text) {
  try {
    return JSON.parse(text);
  } catch {
    return JSON.parse(stripTrailingCommas(stripJsonComments(text)));
  }
}

function cmdConfigureOpencode(opts) {
  const file = path.resolve(
    expandHome(opts.file || path.join(os.homedir(), '.config', 'opencode', 'opencode.jsonc'))
  );
  const model = opts.model || 'opencode/deepseek-v4.1-flash-free';
  const effort = opts.effort || 'high';
  const exists = fs.existsSync(file);
  let data = { $schema: 'https://opencode.ai/config.json' };
  let backup = null;
  if (exists) {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    data = parseJsonc(raw);
    backup = `${file}.bak-orca-quickstart-${new Date().toISOString().replace(/[:.]/g, '-')}`;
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
  const summary = {
    ok: true,
    file,
    backup: null,
    backupNeeded: exists,
    model: data.model,
    buildModel: data.agents.build.model,
    effort,
    note: '注释不会保留（原文件已备份）。',
  };
  if (opts['dry-run']) {
    console.log(JSON.stringify({ ...summary, dryRun: true }, null, 2));
    return;
  }
  if (exists) fs.copyFileSync(file, backup);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ ...summary, backup }, null, 2));
}

function extractJsonValues(text) {
  const values = [];
  const s = String(text || '');
  let i = 0;
  while (i < s.length) {
    const start = s.indexOf('{', i);
    if (start === -1) break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = start; j < s.length; j++) {
      const c = s[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') {
        inString = true;
        continue;
      }
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end === -1) {
      i = start + 1;
      continue;
    }
    const slice = s.slice(start, end + 1);
    try {
      values.push(JSON.parse(slice));
      i = end + 1;
    } catch {
      i = start + 1;
    }
  }
  return values;
}

function findModelsArray(value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    if (
      value.length &&
      value.every((x) => x && typeof x === 'object' && !Array.isArray(x)) &&
      value.some((x) => x.id != null || x.model != null || x.modelId != null || x.model_id != null || x.name != null)
    ) {
      return value;
    }
    for (const item of value) {
      const hit = findModelsArray(item, seen);
      if (hit) return hit;
    }
    return null;
  }
  if (Array.isArray(value.models)) return value.models;
  for (const key of ['result', 'data', 'payload', 'value', 'content', 'body']) {
    const v = value[key];
    if (typeof v === 'string' && /[[{]/.test(v)) {
      try {
        const hit = findModelsArray(JSON.parse(v), seen);
        if (hit) return hit;
      } catch {
        /* result may be a plain string */
      }
    }
    if (v && typeof v === 'object') {
      const hit = findModelsArray(v, seen);
      if (hit) return hit;
    }
  }
  return null;
}

function parseDoubaoModelsOutput(text) {
  const candidates = [];
  try {
    candidates.push(JSON.parse(String(text || '').trim()));
  } catch {
    /* mixed logs are expected */
  }
  candidates.push(...extractJsonValues(text));
  let modelsArr = null;
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const preferred =
      candidate.type === 'result' || candidate.event === 'result'
        ? [candidate.result, candidate.data, candidate]
        : [candidate];
    for (const scope of preferred) {
      if (typeof scope === 'string' && /[[{]/.test(scope)) {
        try {
          modelsArr = findModelsArray(JSON.parse(scope));
          if (modelsArr) break;
        } catch {
          /* ignore non-JSON result */
        }
      } else if (scope && typeof scope === 'object') {
        modelsArr = findModelsArray(scope);
        if (modelsArr) break;
      }
    }
    if (!modelsArr) modelsArr = findModelsArray(candidate);
    if (modelsArr) break;
  }
  if (!modelsArr) return null;
  return modelsArr.map((m) => {
    if (typeof m === 'string') return { id: m, name: m, efforts: [] };
    const id = m.id ?? m.model ?? m.modelId ?? m.model_id ?? m.value ?? null;
    const name = m.name ?? m.displayName ?? m.label ?? id;
    let efforts =
      m.efforts ??
      m.reasoningEfforts ??
      m.supportedEfforts ??
      m.effortLevels ??
      m.effort_levels ??
      m.supported_efforts;
    if (!Array.isArray(efforts)) {
      if (Array.isArray(m.effort)) efforts = m.effort;
      else if (m.capabilities && typeof m.capabilities === 'object') {
        efforts = m.capabilities.efforts ?? m.capabilities.reasoningEfforts ?? null;
      } else efforts = [];
    }
    if (!Array.isArray(efforts)) efforts = efforts == null ? [] : [efforts];
    const normalizedEfforts = efforts.map((e) =>
      typeof e === 'string' ? e : e?.id ?? e?.name ?? e?.value ?? String(e)
    );
    return { id, name, efforts: normalizedEfforts };
  });
}

function cmdListModels(opts) {
  const doubao = resolveDoubaoCommand(opts);
  const timeout = opts.timeout === undefined ? 30000 : Number(opts.timeout);
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('--timeout 需要正数（毫秒）');
  const r = run(doubao, ['model', 'list', '--json'], { timeout });
  const stdout = r.stdout || '';
  const models = parseDoubaoModelsOutput(stdout) || parseDoubaoModelsOutput(`${stdout}\n${r.stderr || ''}`);
  if (!models) {
    const excerpt = `${stdout}\n${r.stderr || ''}`.trim().slice(0, 300);
    throw new Error(`无法从 doubao model list --json 提取模型列表（exit ${r.status}）: ${excerpt}`);
  }
  console.log(
    JSON.stringify(
      {
        ok: true,
        command: doubao,
        exitStatus: r.status,
        count: models.length,
        models,
      },
      null,
      2
    )
  );
}

function parseBackupTimestamp(name) {
  const m = name.match(/(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z/);
  if (!m) return null;
  return `${m[1]}:${m[2]}:${m[3]}.${m[4]}Z`;
}

function cmdBackups(opts) {
  const backupDir = resolveBackupDir(opts);
  const exists = fs.existsSync(backupDir);
  const names = exists
    ? fs.readdirSync(backupDir).filter((name) => /^profile-state-.*\.db$/i.test(name))
    : [];
  const backups = names
    .map((name) => {
      const file = path.join(backupDir, name);
      let st;
      try {
        st = fs.statSync(file);
      } catch {
        return null;
      }
      const manifestPath = `${file}.bridge.json`;
      let bridge = null;
      if (fs.existsSync(manifestPath)) {
        try {
          const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          bridge = {
            manifestPath,
            slot: m.slot ?? null,
            model: m.model ?? null,
            effort: m.effort ?? null,
          };
        } catch {
          bridge = { manifestPath, parseError: true };
        }
      }
      const modifiedAt = new Date(st.mtimeMs).toISOString();
      return {
        path: file,
        name,
        sizeBytes: st.size,
        createdAt: parseBackupTimestamp(name) || modifiedAt,
        modifiedAt,
        bridge,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  const out = {
    ok: true,
    backupDir,
    exists,
    count: backups.length,
    backups,
    hint: backups[0]
      ? `回滚最新备份: node scripts/orca-setup.mjs rollback --backup "${backups[0].path}"`
      : '暂无数据库备份。运行 set-defaults / bridge-doubao 等写库命令会自动备份。',
  };
  console.log(JSON.stringify(out, null, 2));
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

function parseArgsList(raw, fallback = ['acp', 'serve']) {
  if (raw === undefined || raw === null || raw === '') return [...fallback];
  const s = String(raw).trim();
  if (!s) return [];
  if (s.startsWith('[')) {
    const parsed = JSON.parse(s);
    if (!Array.isArray(parsed) || !parsed.every((x) => typeof x === 'string')) {
      throw new Error('--args 的 JSON 格式必须是字符串数组');
    }
    return parsed;
  }
  return s.includes(',')
    ? s.split(',').map((x) => x.trim()).filter(Boolean)
    : s.split(/\s+/).filter(Boolean);
}

function cmdAddCustomAcp(opts) {
  const dataDir = resolveOrcaDataDir(opts);
  const profile = resolveProfile(opts);
  const dbPath = profileDbPath(dataDir, profile);
  const id = String(opts.id || 'doubao').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
    throw new Error(`非法自定义智能体 ID: ${id}（只允许字母、数字和连字符）`);
  }
  if (['codebuddy', 'antigravity', 'opencode', 'opencode2', 'dsh'].includes(id)) {
    throw new Error(`ID "${id}" 与 Orca 内置槽位冲突，请换用独立 ID（如 doubao）。`);
  }
  const name = String(opts.name || (id === 'doubao' ? 'Doubao' : id)).trim();
  if (!name) throw new Error('--name 不能为空');

  let command = opts.command || opts['doubao-cmd'];
  if (!command && id === 'doubao') {
    command = resolveDoubaoCommand(opts);
  } else if (command) {
    const p = path.resolve(expandHome(command));
    if (fs.existsSync(p)) command = p;
    else {
      const hit = findOnPath([command]);
      if (hit) command = hit;
      else throw new Error(`找不到命令: ${command}`);
    }
  } else {
    throw new Error('缺少 --command <可执行文件路径>');
  }

  const args = parseArgsList(opts.args, ['acp', 'serve']);
  assertCanEditDataDir(dataDir, opts);

  const info = loadSettings(dbPath, true);
  const s = info.settings;
  const list = Array.isArray(s.customAcpAgents) ? cloneJson(s.customAcpAgents) : [];
  const idx = list.findIndex((x) => x && String(x.id || '').toLowerCase() === id);
  if (idx >= 0 && !opts.replace) {
    throw new Error(
      `customAcpAgents 中已存在 ID "${id}"。确认要覆盖请追加 --replace；原数据库会先备份。`
    );
  }

  const entry = { id, name, command, args };
  const plan = {
    dataDir,
    profile,
    dbPath,
    entry,
    replaced: idx >= 0,
    previous: idx >= 0 ? list[idx] : null,
    backupNeeded: true,
    backupDir: resolveBackupDir(opts),
  };
  if (opts['dry-run']) {
    console.log(JSON.stringify({ ok: true, dryRun: true, plan }, null, 2));
    return;
  }

  const backup = makeBackup(dbPath, `profile-state-before-custom-acp-${id}`, opts);
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);
  s.customAcpAgents = list;
  const saved = saveSettings(dbPath, s);
  console.log(
    JSON.stringify(
      {
        ok: true,
        ...plan,
        backup,
        revision: saved.revision,
        note: '原生自定义 ACP 智能体已写入 Orca；重启 Orca 后即可直接拉取该智能体上报的完整模型列表。',
      },
      null,
      2
    )
  );
}

function cmdRemoveCustomAcp(opts) {
  const dataDir = resolveOrcaDataDir(opts);
  const profile = resolveProfile(opts);
  const dbPath = profileDbPath(dataDir, profile);
  const id = String(opts.id || 'doubao').trim().toLowerCase();
  assertCanEditDataDir(dataDir, opts);
  const info = loadSettings(dbPath, true);
  const s = info.settings;
  const list = Array.isArray(s.customAcpAgents) ? cloneJson(s.customAcpAgents) : [];
  const idx = list.findIndex((x) => x && String(x.id || '').toLowerCase() === id);
  const plan = {
    dataDir,
    profile,
    dbPath,
    id,
    found: idx >= 0,
    removed: idx >= 0 ? list[idx] : null,
    backupNeeded: idx >= 0,
    backupDir: resolveBackupDir(opts),
  };
  if (opts['dry-run']) {
    console.log(JSON.stringify({ ok: true, dryRun: true, plan }, null, 2));
    return;
  }
  if (idx < 0) {
    console.log(JSON.stringify({ ok: true, ...plan, backup: null, revision: info.revision }, null, 2));
    return;
  }
  const backup = makeBackup(dbPath, `profile-state-before-remove-custom-acp-${id}`, opts);
  list.splice(idx, 1);
  s.customAcpAgents = list;
  const saved = saveSettings(dbPath, s);
  console.log(JSON.stringify({ ok: true, ...plan, backup, revision: saved.revision }, null, 2));
}

const HELP = `orca-quickstart helper

用法:
  node scripts/orca-setup.mjs doctor [--orca-data-dir <dir>] [--orca-cli <path>] [--profile <name>]
  node scripts/orca-setup.mjs set-defaults --agents "codebuddy=deepseek-v4.1-flash@high,opencode=opencode/deepseek-v4.1-flash-free@high" [--dry-run]
  node scripts/orca-setup.mjs add-custom-acp --id doubao --name Doubao --command <doubao 路径> --args "acp,serve" [--replace] [--dry-run]
  node scripts/orca-setup.mjs remove-custom-acp --id doubao [--dry-run]
  node scripts/orca-setup.mjs bridge-doubao --slot opencode2 --doubao-cmd <doubao 路径> --model <doubao模型ID> --effort high [--replace] [--dry-run] [--wrapper-dir <dir>]
  node scripts/orca-setup.mjs unbridge --slot opencode2 [--dry-run] [--manifest <桥接清单>] [--backup <备份db>]
  node scripts/orca-setup.mjs rollback --backup <备份db路径> [--dry-run]
  node scripts/orca-setup.mjs configure-codebuddy --model deepseek-v4.1-flash --effort high --context max [--dry-run] [--file <path>]
  node scripts/orca-setup.mjs configure-opencode --model opencode/deepseek-v4.1-flash-free --effort high [--dry-run] [--file <path>]
  node scripts/orca-setup.mjs list-models [--doubao-cmd <doubao 路径>] [--timeout <毫秒>]
  node scripts/orca-setup.mjs backups [--backup-dir <dir>]
  node scripts/orca-setup.mjs session-info --session <Orca sessionId> [--orca-data-dir <dir>]

数据库相关命令通用选项:
  --orca-data-dir <dir>   自定义 Orca 数据目录（默认自动识别 ORCA_USER_DATA_PATH / ORCA_USER_DATA_DIR）
  --profile <name>        Orca profile 名，默认 local-default
  --backup-dir <dir>      备份目录，默认 ~/.orca-quickstart/backups/，也可用 ORCA_QUICKSTART_BACKUP_DIR 指定
  --keep-backups <N>      最多保留最近 N 份数据库备份，默认 30；0 表示不自动清理

所有会改 profile-state.db 的命令都要求：先完全退出 Orca。
Orca 1.4.330+ 推荐用 add-custom-acp（或在设置界面「添加智能体 → 自定义智能体」）原生接入豆包 ACP，可完整展示豆包账号下全部模型。
旧版 Orca 仍可用 bridge-doubao 借壳 opencode2；unbridge 会优先按 .bridge.json 清单恢复桥接前配置。
rollback 会先校验备份的 content_hash，校验失败会拒绝恢复。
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
    case 'add-custom-acp':
      cmdAddCustomAcp(opts);
      break;
    case 'remove-custom-acp':
      cmdRemoveCustomAcp(opts);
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
    case 'list-models':
      cmdListModels(opts);
      break;
    case 'backups':
      cmdBackups(opts);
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