// Cross-platform smoke tests for scripts/orca-setup.mjs.
// Runs on real Windows / macOS / Linux GitHub Actions runners (Node >= 22.5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, '..', 'scripts', 'orca-setup.mjs');
const IS_WIN = process.platform === 'win32';

function setup(t, settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-quickstart-test-'));
  const env = {
    root,
    home: path.join(root, 'home'),
    localappdata: path.join(root, 'localappdata'),
    data: path.join(root, 'orca-data'),
    bin: path.join(root, 'bin'),
  };
  fs.mkdirSync(env.home, { recursive: true });
  fs.mkdirSync(env.localappdata, { recursive: true });
  fs.mkdirSync(env.bin, { recursive: true });
  fs.mkdirSync(path.join(env.data, 'profiles', 'local-default'), { recursive: true });
  const baseSettings = {
    defaultTuiAgent: 'antigravity',
    agentCmdOverrides: {},
    agentLaunchChoices: {},
    nativeChatSessionOptions: {},
    ...settings,
  };
  writeSettingsDb(profileDb(env), baseSettings);
  t.after(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      /* best effort on Windows file locks */
    }
  });
  return env;
}

function profileDb(env, profile = 'local-default') {
  return path.join(env.data, 'profiles', profile, 'profile-state.db');
}

function addProfile(env, profile, settings) {
  fs.mkdirSync(path.join(env.data, 'profiles', profile), { recursive: true });
  writeSettingsDb(profileDb(env, profile), {
    defaultTuiAgent: 'antigravity',
    agentCmdOverrides: {},
    agentLaunchChoices: {},
    nativeChatSessionOptions: {},
    ...settings,
  });
}

function writeSettingsDb(dbPath, settings) {
  const payload = JSON.stringify(settings);
  const hash = crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS profile_state_meta (
      key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS profile_state_documents (
      domain TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL,
      domain_version INTEGER NOT NULL, revision INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, content_hash TEXT NOT NULL
    );
  `);
  db.prepare(
    `INSERT INTO profile_state_documents (domain, payload, domain_version, revision, updated_at, content_hash)
     VALUES ('settings', ?, 1, 1, ?, ?)
     ON CONFLICT(domain) DO UPDATE SET payload=excluded.payload, content_hash=excluded.content_hash`
  ).run(payload, Date.now(), hash);
  db.prepare(
    `INSERT INTO profile_state_meta (key, value) VALUES ('revision', '1')
     ON CONFLICT(key) DO UPDATE SET value=excluded.value`
  ).run();
  db.close();
}

function readSettingsDb(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db
      .prepare("SELECT payload, revision, content_hash FROM profile_state_documents WHERE domain='settings'")
      .get();
    const settings = JSON.parse(row.payload);
    const hash = crypto.createHash('sha256').update(row.payload, 'utf8').digest('hex');
    return { settings, revision: row.revision, hashOk: hash === row.content_hash };
  } finally {
    db.close();
  }
}

function childEnv(env) {
  const out = {
    ...process.env,
    HOME: env.home,
    USERPROFILE: env.home,
    LOCALAPPDATA: env.localappdata,
  };
  for (const key of [
    'CODEBUDDY_CONFIG_DIR',
    'ORCA_QUICKSTART_BACKUP_DIR',
    'ORCA_CLI',
    'ORCA_USER_DATA_PATH',
    'ORCA_USER_DATA_DIR',
    'DOUBAO_CLI',
  ]) {
    delete out[key];
  }
  return out;
}

function runScript(env, args, extra = {}) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: childEnv(env),
    timeout: 60000,
    windowsHide: true,
    ...extra,
  });
  if (r.error) throw r.error;
  return r;
}

function parseJsonOut(r) {
  assert.equal(
    r.status,
    0,
    `command failed (exit ${r.status})\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`
  );
  const start = r.stdout.indexOf('{');
  assert.notEqual(start, -1, `no JSON in stdout:\n${r.stdout}`);
  return JSON.parse(r.stdout.slice(start));
}

function writeFakeTool(env, name, jsBody) {
  const jsPath = path.join(env.root, `${name}.mjs`);
  fs.writeFileSync(jsPath, jsBody, 'utf8');
  if (IS_WIN) {
    const cmdPath = path.join(env.root, `${name}.cmd`);
    fs.writeFileSync(
      cmdPath,
      `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`,
      'ascii'
    );
    return cmdPath;
  }
  const shPath = path.join(env.root, name);
  fs.writeFileSync(
    shPath,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(jsPath)} "$@"\n`,
    'utf8'
  );
  fs.chmodSync(shPath, 0o755);
  return shPath;
}

function fakeOrca(env) {
  return writeFakeTool(
    env,
    'fake-orca',
    `if (process.argv.includes('--version')) { console.log('1.4.999'); process.exit(0); }
if (process.argv.includes('installed')) {
  console.log(JSON.stringify({ ok: true, result: { agents: [
    { id: 'codebuddy', name: 'CodeBuddy', default: false },
    { id: 'opencode', name: 'OpenCode', default: false },
    { id: 'opencode2', name: 'OpenCode 2', default: false }
  ] } }));
  process.exit(0);
}
console.log('1.4.999');`
  );
}

function fakeDoubao(env) {
  return writeFakeTool(
    env,
    'fake-doubao',
    `if (process.argv.includes('--version')) { console.log('2.41.1'); process.exit(0); }
if (process.env.ORCA_TEST_CHILD) console.log('ORCA_ENV_LEAK');
console.log('FAKE_DOUBAO ' + process.argv.slice(2).join(' '));`
  );
}

function writeCodebuddyWrapper(env) {
  const file = path.join(env.root, IS_WIN ? 'codebuddy-intl.cmd' : 'codebuddy-intl');
  if (IS_WIN) {
    fs.writeFileSync(
      file,
      '@echo off\r\nset "CODEBUDDY_CONFIG_DIR=%USERPROFILE%\\.codebuddy-intl"\r\necho 1.0.0\r\n',
      'ascii'
    );
  } else {
    fs.writeFileSync(
      file,
      '#!/bin/sh\nCODEBUDDY_CONFIG_DIR="$HOME/.codebuddy-intl"\necho 1.0.0\n',
      'utf8'
    );
    fs.chmodSync(file, 0o755);
  }
  return file;
}

function runWrapper(wrapperPath, args, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  if (!IS_WIN) {
    const r = spawnSync(wrapperPath, args, { encoding: 'utf8', timeout: 15000, env });
    if (r.error) throw r.error;
    return r;
  }
  const quotedArgs = args.map((a) => `"${a}"`).join(' ');
  const line = `"${wrapperPath}"${quotedArgs ? ' ' + quotedArgs : ''}`;
  const r = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    windowsVerbatimArguments: true,
    env,
  });
  if (r.error) throw r.error;
  return r;
}

test('--help exits 0 and prints usage', (t) => {
  const env = setup(t);
  const r = runScript(env, ['--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /orca-quickstart helper/);
});

test('doctor reads profile DB and detects agents through the Orca CLI', (t) => {
  const env = setup(t);
  const orca = fakeOrca(env);
  const r = runScript(env, ['doctor', '--orca-data-dir', env.data, '--orca-cli', orca]);
  assert.doesNotMatch(r.stderr, /ExperimentalWarning/);
  const out = parseJsonOut(r);
  assert.equal(out.platform, process.platform);
  assert.equal(out.profile, 'local-default');
  assert.equal(out.db.exists, true);
  assert.equal(out.db.hashOk, true);
  assert.equal(out.db.defaultTuiAgent, 'antigravity');
  assert.ok(Array.isArray(out.installedAgents));
  assert.deepEqual(
    out.installedAgents.map((a) => a.id).sort(),
    ['codebuddy', 'opencode', 'opencode2']
  );
  assert.equal(out.versions.orca.version, '1.4.999');
});

test('doctor --profile reads the requested profile and surfaces CLI errors', (t) => {
  const env = setup(t);
  addProfile(env, 'work', { defaultTuiAgent: 'codebuddy', agentLaunchChoices: { codebuddy: { model: 'work-model' } } });
  const orca = fakeOrca(env);
  const out = parseJsonOut(
    runScript(env, ['doctor', '--orca-data-dir', env.data, '--orca-cli', orca, '--profile', 'work'])
  );
  assert.equal(out.profile, 'work');
  assert.equal(out.db.dbPath, profileDb(env, 'work'));
  assert.equal(out.db.defaultTuiAgent, 'codebuddy');
  assert.equal(out.db.agentLaunchChoices.codebuddy.model, 'work-model');

  const broken = writeFakeTool(env, 'broken-orca', `console.error('BOOM_ORCA'); process.exit(2);`);
  const brokenOut = parseJsonOut(
    runScript(env, ['doctor', '--orca-data-dir', env.data, '--orca-cli', broken])
  );
  assert.equal(brokenOut.installedAgents, null);
  assert.match(brokenOut.installedError, /BOOM_ORCA/);
});

test('set-defaults writes defaults, keeps hash valid, and rollback restores the backup', (t) => {
  const env = setup(t);
  const before = readSettingsDb(profileDb(env));
  const out = parseJsonOut(
    runScript(env, [
      'set-defaults',
      '--orca-data-dir',
      env.data,
      '--agents',
      'codebuddy=deepseek-v4.1-flash@high,opencode=opencode/deepseek-v4.1-flash-free@high',
    ])
  );
  assert.equal(out.ok, true);
  assert.ok(fs.existsSync(out.backup), 'backup should exist');
  const db = readSettingsDb(profileDb(env));
  assert.equal(db.hashOk, true);
  assert.equal(db.settings.agentLaunchChoices.codebuddy.model, 'deepseek-v4.1-flash');
  assert.equal(db.settings.agentLaunchChoices.codebuddy.options.effort, 'high');
  assert.equal(
    db.settings.nativeChatSessionOptions.opencode.valuesByModel[
      'opencode/deepseek-v4.1-flash-free'
    ].effort,
    'high'
  );
  assert.equal(db.revision, before.revision + 1);

  const rb = parseJsonOut(
    runScript(env, [
      'rollback',
      '--backup',
      out.backup,
      '--orca-data-dir',
      env.data,
    ])
  );
  assert.equal(rb.ok, true);
  const restored = readSettingsDb(profileDb(env));
  assert.equal(restored.hashOk, true);
  assert.deepEqual(restored.settings.agentLaunchChoices, {});
});

test('configure-codebuddy and configure-opencode merge settings and keep backups', (t) => {
  const env = setup(t);
  const cbFile = path.join(env.root, 'codebuddy', 'settings.json');
  fs.mkdirSync(path.dirname(cbFile), { recursive: true });
  fs.writeFileSync(cbFile, JSON.stringify({ enabledPlugins: ['keep-me'], model: 'old' }), 'utf8');

  const cb = parseJsonOut(
    runScript(env, [
      'configure-codebuddy',
      '--file',
      cbFile,
      '--model',
      'deepseek-v4.1-flash',
      '--effort',
      'high',
      '--context',
      'max',
    ])
  );
  assert.equal(cb.ok, true);
  assert.ok(cb.backup && fs.existsSync(cb.backup));
  const cbData = JSON.parse(fs.readFileSync(cbFile, 'utf8'));
  assert.deepEqual(cbData.enabledPlugins, ['keep-me']);
  assert.equal(cbData.model, 'deepseek-v4.1-flash');
  assert.equal(cbData.reasoningEffort, 'high');
  assert.equal(cbData.contextWindow, 'max');

  const ocFile = path.join(env.root, 'opencode', 'opencode.jsonc');
  fs.mkdirSync(path.dirname(ocFile), { recursive: true });
  fs.writeFileSync(
    ocFile,
    [
      '{',
      '  // line comment',
      '  "shell": "pwsh",',
      '  "note": "hello, } and a, ] keep me",',
      '  "escaped": "quote \\" , } still string",',
      '  "arr": [1, 2,],',
      '  "nested": { "a": 1, /* block comment */ },',
      '}',
      '',
    ].join('\n'),
    'utf8'
  );
  const oc = parseJsonOut(
    runScript(env, [
      'configure-opencode',
      '--file',
      ocFile,
      '--model',
      'opencode/deepseek-v4.1-flash-free',
      '--effort',
      'high',
    ])
  );
  assert.equal(oc.ok, true);
  assert.ok(oc.backup && fs.existsSync(oc.backup));
  const ocData = JSON.parse(fs.readFileSync(ocFile, 'utf8'));
  assert.equal(ocData.shell, 'pwsh');
  assert.equal(ocData.note, 'hello, } and a, ] keep me');
  assert.equal(ocData.escaped, 'quote " , } still string');
  assert.deepEqual(ocData.arr, [1, 2]);
  assert.deepEqual(ocData.nested, { a: 1 });
  assert.equal(ocData.model, 'opencode/deepseek-v4.1-flash-free');
  assert.equal(ocData.agents.build.model, 'opencode/deepseek-v4.1-flash-free#high');
  assert.equal(
    ocData.providers.opencode.models['deepseek-v4.1-flash-free'].settings.reasoningEffort,
    'high'
  );
});

test('bridge-doubao generates a working wrapper on this OS and unbridge removes it', (t) => {
  const env = setup(t);
  const doubao = fakeDoubao(env);
  const args = [
    'bridge-doubao',
    '--orca-data-dir',
    env.data,
    '--slot',
    'opencode2',
    '--doubao-cmd',
    doubao,
    '--model',
    'test-model',
    '--effort',
    'high',
    '--wrapper-dir',
    env.bin,
  ];

  const dry = parseJsonOut(runScript(env, [...args, '--dry-run']));
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.plan.version, '2.41.1');
  assert.equal(dry.plan.slot, 'opencode2');
  assert.equal(
    path.basename(dry.plan.wrapperPath),
    IS_WIN ? 'opencode2.cmd' : 'opencode2.sh'
  );
  assert.match(dry.wrapperContent, /acp serve/);

  const out = parseJsonOut(runScript(env, args));
  assert.equal(out.ok, true);
  assert.ok(fs.existsSync(out.wrapperPath));
  const db = readSettingsDb(profileDb(env));
  assert.equal(db.hashOk, true);
  assert.ok(db.settings.agentCmdOverrides.opencode2);
  assert.equal(db.settings.agentLaunchChoices.opencode2.model, 'test-model');
  assert.equal(db.settings.agentLaunchChoices.opencode2.options.effort, 'high');

  const ver = runWrapper(out.wrapperPath, ['--version']);
  assert.equal(ver.status, 0, ver.stderr);
  assert.equal(ver.stdout.trim(), '2.41.1');

  const proxied = runWrapper(out.wrapperPath, ['hello'], { ORCA_TEST_CHILD: 'leak' });
  assert.equal(proxied.status, 0, proxied.stderr);
  assert.match(proxied.stdout, /acp serve.*--model.*test-model.*--effort.*high/);
  assert.match(proxied.stdout, /hello/);
  // acp serve is a per-session process, so Orca-provided env must be preserved.
  assert.match(proxied.stdout, /ORCA_ENV_LEAK/);

  const un = parseJsonOut(
    runScript(env, ['unbridge', '--orca-data-dir', env.data, '--slot', 'opencode2'])
  );
  assert.equal(un.removedOverride, true);
  const after = readSettingsDb(profileDb(env));
  assert.equal(after.settings.agentCmdOverrides.opencode2, undefined);
  assert.equal(after.settings.agentLaunchChoices.opencode2, undefined);
});

test('dry-run previews set-defaults and configure commands without writing', (t) => {
  const env = setup(t);
  const before = readSettingsDb(profileDb(env));
  const backupsDir = path.join(env.root, 'backups');

  const sd = parseJsonOut(
    runScript(env, [
      'set-defaults',
      '--orca-data-dir',
      env.data,
      '--agents',
      'codebuddy=dry-model@high',
      '--backup-dir',
      backupsDir,
      '--dry-run',
    ])
  );
  assert.equal(sd.dryRun, true);
  assert.equal(fs.existsSync(backupsDir), false);
  const afterSd = readSettingsDb(profileDb(env));
  assert.equal(afterSd.revision, before.revision);
  assert.deepEqual(afterSd.settings.agentLaunchChoices, {});

  const cbFile = path.join(env.root, 'codebuddy', 'settings.json');
  fs.mkdirSync(path.dirname(cbFile), { recursive: true });
  const cbRaw = JSON.stringify({ enabledPlugins: ['keep-me'], model: 'old' });
  fs.writeFileSync(cbFile, cbRaw, 'utf8');
  const cb = parseJsonOut(
    runScript(env, [
      'configure-codebuddy',
      '--file',
      cbFile,
      '--model',
      'dry-cb-model',
      '--effort',
      'high',
      '--dry-run',
    ])
  );
  assert.equal(cb.dryRun, true);
  assert.equal(cb.backupNeeded, true);
  assert.equal(fs.readFileSync(cbFile, 'utf8'), cbRaw);
  assert.equal(fs.readdirSync(path.dirname(cbFile)).filter((n) => n.includes('.bak-orca-quickstart-')).length, 0);

  const ocFile = path.join(env.root, 'opencode', 'missing', 'opencode.jsonc');
  const oc = parseJsonOut(
    runScript(env, ['configure-opencode', '--file', ocFile, '--dry-run'])
  );
  assert.equal(oc.dryRun, true);
  assert.equal(oc.backupNeeded, false);
  assert.equal(fs.existsSync(ocFile), false);
});

test('slot names are case-insensitive and reserved slots are always blocked', (t) => {
  const env = setup(t);
  const doubao = fakeDoubao(env);
  const base = [
    'bridge-doubao',
    '--orca-data-dir',
    env.data,
    '--doubao-cmd',
    doubao,
    '--model',
    'test-model',
    '--effort',
    'high',
    '--dry-run',
  ];

  const reserved = runScript(env, [...base, '--slot', 'CodeBuddy']);
  assert.notEqual(reserved.status, 0);
  assert.match(reserved.stderr, /禁止占用 codebuddy/);
  const reserved2 = runScript(env, [...base, '--slot', 'ANTIGRAVITY']);
  assert.notEqual(reserved2.status, 0);
  assert.match(reserved2.stderr, /禁止占用 antigravity/);

  const normalized = parseJsonOut(runScript(env, [...base, '--slot', 'OpenCode2']));
  assert.equal(normalized.plan.slot, 'opencode2');
  assert.equal(path.basename(normalized.plan.wrapperPath), IS_WIN ? 'opencode2.cmd' : 'opencode2.sh');

  const un = runScript(env, ['unbridge', '--orca-data-dir', env.data, '--slot', 'CodeBuddy']);
  assert.notEqual(un.status, 0);
  assert.match(un.stderr, /禁止占用 codebuddy/);
});

test('unbridge restores pre-bridge override and choices from the bridge manifest', (t) => {
  const oldOverride = path.join('C:', 'old', 'opencode2-wrapper.cmd');
  const oldLaunch = {
    model: 'old-model',
    options: { effort: 'low' },
    customField: 'keep-me',
  };
  const oldNative = {
    model: 'old-model',
    valuesByModel: { 'old-model': { effort: 'low' } },
    customField: 'keep-me',
  };
  const env = setup(t, {
    agentCmdOverrides: { opencode2: oldOverride },
    agentLaunchChoices: { opencode2: oldLaunch, codebuddy: { model: 'keep-cb' } },
    nativeChatSessionOptions: { opencode2: oldNative, codebuddy: { model: 'keep-cb-native' } },
  });
  const doubao = fakeDoubao(env);
  const backupsDir = path.join(env.root, 'backups');
  const bridged = parseJsonOut(
    runScript(env, [
      'bridge-doubao',
      '--orca-data-dir',
      env.data,
      '--slot',
      'opencode2',
      '--doubao-cmd',
      doubao,
      '--model',
      'test-model',
      '--effort',
      'high',
      '--wrapper-dir',
      env.bin,
      '--backup-dir',
      backupsDir,
      '--replace',
    ])
  );
  assert.ok(fs.existsSync(bridged.restoreManifest));
  assert.ok(bridged.backup.startsWith(backupsDir));
  const during = readSettingsDb(profileDb(env));
  assert.equal(during.settings.agentLaunchChoices.opencode2.model, 'test-model');

  const un = parseJsonOut(
    runScript(env, [
      'unbridge',
      '--orca-data-dir',
      env.data,
      '--slot',
      'OpenCode2',
      '--backup-dir',
      backupsDir,
    ])
  );
  assert.equal(un.removedOverride, true);
  assert.equal(un.restoredFromManifest, true);
  assert.equal(un.restoreManifest, bridged.restoreManifest);
  const restored = readSettingsDb(profileDb(env));
  assert.equal(restored.hashOk, true);
  assert.equal(restored.settings.agentCmdOverrides.opencode2, oldOverride);
  assert.deepEqual(restored.settings.agentLaunchChoices.opencode2, oldLaunch);
  assert.deepEqual(restored.settings.nativeChatSessionOptions.opencode2, oldNative);
  assert.deepEqual(restored.settings.agentLaunchChoices.codebuddy, { model: 'keep-cb' });
  assert.deepEqual(restored.settings.nativeChatSessionOptions.codebuddy, { model: 'keep-cb-native' });

  const second = parseJsonOut(
    runScript(env, [
      'unbridge',
      '--orca-data-dir',
      env.data,
      '--slot',
      'opencode2',
      '--backup-dir',
      backupsDir,
    ])
  );
  assert.equal(second.removedOverride, false);
  assert.equal(second.restoredFromManifest, true);
});

test('unbridge without a manifest removes only the override and keeps current choices', (t) => {
  const env = setup(t);
  const doubao = fakeDoubao(env);
  const backupsDir = path.join(env.root, 'backups');
  const bridged = parseJsonOut(
    runScript(env, [
      'bridge-doubao',
      '--orca-data-dir',
      env.data,
      '--slot',
      'opencode2',
      '--doubao-cmd',
      doubao,
      '--model',
      'test-model',
      '--effort',
      'high',
      '--wrapper-dir',
      env.bin,
      '--backup-dir',
      backupsDir,
    ])
  );
  fs.unlinkSync(bridged.restoreManifest);
  const un = parseJsonOut(
    runScript(env, [
      'unbridge',
      '--orca-data-dir',
      env.data,
      '--slot',
      'opencode2',
      '--backup-dir',
      backupsDir,
    ])
  );
  assert.equal(un.removedOverride, true);
  assert.equal(un.restoredFromManifest, false);
  assert.match(un.warning, /未找到桥接清单/);
  const after = readSettingsDb(profileDb(env));
  assert.equal(after.settings.agentCmdOverrides.opencode2, undefined);
  assert.equal(after.settings.agentLaunchChoices.opencode2.model, 'test-model');
  assert.equal(after.settings.nativeChatSessionOptions.opencode2.model, 'test-model');
});

test('backup-dir and keep-backups limit backup accumulation', (t) => {
  const env = setup(t);
  const backupsDir = path.join(env.root, 'backups');
  const outs = [];
  for (const model of ['m1', 'm2', 'm3']) {
    outs.push(
      parseJsonOut(
        runScript(env, [
          'set-defaults',
          '--orca-data-dir',
          env.data,
          '--agents',
          `codebuddy=${model}@high`,
          '--backup-dir',
          backupsDir,
          '--keep-backups',
          '2',
        ])
      )
    );
  }
  assert.ok(outs[2].backup.startsWith(backupsDir));
  assert.ok(fs.existsSync(outs[2].backup));
  const dbFiles = fs.readdirSync(backupsDir).filter((name) => name.endsWith('.db'));
  assert.equal(dbFiles.length, 2);
  assert.ok(dbFiles.includes(path.basename(outs[2].backup)));
});

test('rollback validates backup hash, cleans -journal, and supports --dry-run', (t) => {
  const env = setup(t);
  const backupsDir = path.join(env.root, 'backups');
  const initial = parseJsonOut(
    runScript(env, [
      'set-defaults',
      '--orca-data-dir',
      env.data,
      '--agents',
      'codebuddy=m1@high',
      '--backup-dir',
      backupsDir,
    ])
  );
  const dbPath = profileDb(env);
  assert.equal(readSettingsDb(dbPath).settings.agentLaunchChoices.codebuddy.model, 'm1');
  const dbBytesBefore = fs.readFileSync(dbPath);
  const journal = dbPath + '-journal';
  fs.writeFileSync(journal, 'stale-journal', 'utf8');

  const corrupt = path.join(env.root, 'corrupt.db');
  fs.copyFileSync(initial.backup, corrupt);
  const rawDb = new DatabaseSync(corrupt);
  rawDb.prepare("UPDATE profile_state_documents SET content_hash='deadbeef' WHERE domain='settings'").run();
  rawDb.close();
  const bad = runScript(env, [
    'rollback',
    '--backup',
    corrupt,
    '--orca-data-dir',
    env.data,
    '--backup-dir',
    backupsDir,
  ]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /校验失败/);
  assert.ok(fs.existsSync(journal), 'rejected rollback must not touch the live DB/journal');
  assert.ok(fs.readFileSync(dbPath).equals(dbBytesBefore));

  const dry = parseJsonOut(
    runScript(env, [
      'rollback',
      '--backup',
      initial.backup,
      '--orca-data-dir',
      env.data,
      '--backup-dir',
      backupsDir,
      '--dry-run',
    ])
  );
  assert.equal(dry.dryRun, true);
  assert.equal(dry.plan.backupHashOk, true);
  assert.ok(fs.existsSync(journal));
  assert.ok(fs.readFileSync(dbPath).equals(dbBytesBefore));

  const good = parseJsonOut(
    runScript(env, [
      'rollback',
      '--backup',
      initial.backup,
      '--orca-data-dir',
      env.data,
      '--backup-dir',
      backupsDir,
    ])
  );
  assert.equal(good.ok, true);
  assert.equal(good.hashOk, true);
  assert.ok(good.preRollbackBackup && fs.existsSync(good.preRollbackBackup));
  assert.equal(fs.existsSync(journal), false);
  const restored = readSettingsDb(dbPath);
  assert.equal(restored.hashOk, true);
  assert.deepEqual(restored.settings.agentLaunchChoices, {});
});

test('doctor exposes codebuddyConfigHint, overrideTargets, and pwsh', (t) => {
  const env = setup(t);
  const cbWrapper = writeCodebuddyWrapper(env);
  const oc2Wrapper = writeFakeTool(env, 'fake-opencode2', `console.log('2.41.1');`);
  const missing = path.join(env.root, 'no-such-tool.cmd');
  writeSettingsDb(profileDb(env), {
    defaultTuiAgent: 'antigravity',
    agentCmdOverrides: { codebuddy: cbWrapper, opencode2: oc2Wrapper, ghost: missing },
    agentLaunchChoices: {},
    nativeChatSessionOptions: {},
  });
  const out = parseJsonOut(
    runScript(env, ['doctor', '--orca-data-dir', env.data, '--orca-cli', fakeOrca(env)])
  );
  assert.equal(out.codebuddyConfigHint.configDir, path.join(env.home, '.codebuddy-intl'));
  assert.match(out.codebuddyConfigHint.source, /agentCmdOverrides\.codebuddy/);
  assert.equal(out.overrideTargets.codebuddy.exists, true);
  assert.equal(out.overrideTargets.codebuddy.semverOk, true);
  assert.equal(out.overrideTargets.opencode2.exists, true);
  assert.equal(out.overrideTargets.opencode2.ok, true);
  assert.equal(out.overrideTargets.opencode2.version, '2.41.1');
  assert.equal(out.overrideTargets.opencode2.semverOk, true);
  assert.equal(out.overrideTargets.ghost.exists, false);
  assert.equal(out.overrideTargets.ghost.ok, false);
  assert.ok(Object.hasOwn(out.commands, 'pwsh'));
  assert.ok(Object.hasOwn(out.versions, 'pwsh'));
});

test('configure-codebuddy honors CODEBUDDY_CONFIG_DIR and warns about isolated wrappers', (t) => {
  const env = setup(t);
  const cbWrapper = writeCodebuddyWrapper(env);
  writeSettingsDb(profileDb(env), {
    defaultTuiAgent: 'antigravity',
    agentCmdOverrides: { codebuddy: cbWrapper },
    agentLaunchChoices: {},
    nativeChatSessionOptions: {},
  });
  const defaultTarget = path.join(env.home, '.codebuddy', 'settings.json');
  const dry = parseJsonOut(
    runScript(env, ['configure-codebuddy', '--orca-data-dir', env.data, '--dry-run'])
  );
  assert.equal(dry.dryRun, true);
  assert.equal(dry.file, defaultTarget);
  assert.match(dry.warning, /CODEBUDDY_CONFIG_DIR/);
  assert.equal(fs.existsSync(defaultTarget), false);

  const isolatedDir = path.join(env.home, '.codebuddy-intl');
  const wrote = parseJsonOut(
    runScript(
      env,
      ['configure-codebuddy', '--orca-data-dir', env.data, '--model', 'isolated-model', '--effort', 'high'],
      { env: { ...childEnv(env), CODEBUDDY_CONFIG_DIR: isolatedDir } }
    )
  );
  assert.equal(wrote.file, path.join(isolatedDir, 'settings.json'));
  assert.equal(wrote.warning, undefined);
  assert.equal(JSON.parse(fs.readFileSync(wrote.file, 'utf8')).model, 'isolated-model');
  assert.equal(fs.existsSync(defaultTarget), false);
});

test('list-models extracts models from mixed log output and nested result strings', (t) => {
  const env = setup(t);
  const mixed = writeFakeTool(
    env,
    'fake-doubao-models',
    `
console.log('[cli-chat] {"level":"info","message":"loading models"}');
console.log(JSON.stringify({ type: 'result', result: { models: [
  { id: 'person-deepseek-v4-1-flash-abc', name: 'DeepSeek V4.1 Flash', efforts: ['high', 'max'] },
  { model: 'plain-model', displayName: 'Plain', reasoningEfforts: ['low', 'high'] }
] } }));
`
  );
  const out = parseJsonOut(runScript(env, ['list-models', '--doubao-cmd', mixed]));
  assert.equal(out.count, 2);
  assert.deepEqual(out.models[0], {
    id: 'person-deepseek-v4-1-flash-abc',
    name: 'DeepSeek V4.1 Flash',
    efforts: ['high', 'max'],
  });
  assert.deepEqual(out.models[1], {
    id: 'plain-model',
    name: 'Plain',
    efforts: ['low', 'high'],
  });

  const nestedString = writeFakeTool(
    env,
    'fake-doubao-models2',
    `
const inner = JSON.stringify({ models: [{ id: 'nested-id', name: 'Nested', supported_efforts: ['high'] }] });
console.log(JSON.stringify({ type: 'result', result: inner }));
`
  );
  const out2 = parseJsonOut(runScript(env, ['list-models', '--doubao-cmd', nestedString]));
  assert.equal(out2.count, 1);
  assert.deepEqual(out2.models[0], { id: 'nested-id', name: 'Nested', efforts: ['high'] });

  const bad = writeFakeTool(env, 'fake-doubao-bad', `console.log('not json at all');`);
  const badRun = runScript(env, ['list-models', '--doubao-cmd', bad]);
  assert.notEqual(badRun.status, 0);
  assert.match(badRun.stderr, /无法从 doubao model list/);
});

test('backups lists timestamped backups and bridge metadata', (t) => {
  const env = setup(t);
  const backupsDir = path.join(env.root, 'backups');
  const empty = parseJsonOut(runScript(env, ['backups', '--backup-dir', backupsDir]));
  assert.equal(empty.count, 0);
  assert.equal(empty.exists, false);

  runScript(env, [
    'set-defaults',
    '--orca-data-dir',
    env.data,
    '--agents',
    'codebuddy=m@high',
    '--backup-dir',
    backupsDir,
  ]);
  const bridged = parseJsonOut(
    runScript(env, [
      'bridge-doubao',
      '--orca-data-dir',
      env.data,
      '--slot',
      'opencode2',
      '--doubao-cmd',
      fakeDoubao(env),
      '--model',
      'test-model',
      '--effort',
      'high',
      '--wrapper-dir',
      env.bin,
      '--backup-dir',
      backupsDir,
    ])
  );
  const list = parseJsonOut(runScript(env, ['backups', '--backup-dir', backupsDir]));
  assert.equal(list.count, 2);
  assert.equal(list.backupDir, path.resolve(backupsDir));
  assert.match(list.hint, /rollback --backup/);
  const bridgeEntry = list.backups.find((b) => b.path === bridged.backup);
  assert.ok(bridgeEntry, 'bridge backup should be listed');
  assert.equal(bridgeEntry.bridge.slot, 'opencode2');
  assert.equal(bridgeEntry.bridge.model, 'test-model');
  assert.match(bridgeEntry.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('doctor honors ORCA_USER_DATA_PATH and exposes customAcpAgents & portableSettings', (t) => {
  const env = setup(t, {
    customAcpAgents: [{ id: 'doubao', name: 'Doubao', command: 'doubao', args: ['acp', 'serve'] }],
    disabledTuiAgents: ['antigravity', 'dsh'],
  });
  fs.writeFileSync(
    path.join(env.data, 'settings.json'),
    JSON.stringify({ 'agents.defaultAgent': 'codebuddy', 'agents.openAs': 'chat' }),
    'utf8'
  );
  const out = parseJsonOut(
    runScript(env, ['doctor', '--orca-cli', fakeOrca(env)], {
      env: { ...childEnv(env), ORCA_USER_DATA_PATH: env.data },
    })
  );
  assert.equal(out.dataDir, path.resolve(env.data));
  assert.equal(out.db.hashOk, true);
  assert.equal(out.db.customAcpAgents.length, 1);
  assert.equal(out.db.customAcpAgents[0].id, 'doubao');
  assert.deepEqual(out.db.disabledTuiAgents, ['antigravity', 'dsh']);
  assert.equal(out.portableSettings.defaultAgent, 'codebuddy');
});

test('add-custom-acp and remove-custom-acp support dry-run, replace guard, and backup', (t) => {
  const env = setup(t);
  const doubao = fakeDoubao(env);
  const backupsDir = path.join(env.root, 'backups');

  const dry = parseJsonOut(
    runScript(env, [
      'add-custom-acp',
      '--orca-data-dir',
      env.data,
      '--id',
      'doubao',
      '--name',
      'Doubao',
      '--command',
      doubao,
      '--args',
      'acp,serve',
      '--dry-run',
      '--backup-dir',
      backupsDir,
    ])
  );
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.plan.entry.args, ['acp', 'serve']);
  assert.equal(readSettingsDb(profileDb(env)).settings.customAcpAgents, undefined);

  const added = parseJsonOut(
    runScript(env, [
      'add-custom-acp',
      '--orca-data-dir',
      env.data,
      '--id',
      'doubao',
      '--name',
      'Doubao',
      '--command',
      doubao,
      '--args',
      'acp,serve',
      '--backup-dir',
      backupsDir,
    ])
  );
  assert.equal(added.ok, true);
  assert.ok(fs.existsSync(added.backup));
  const afterAdd = readSettingsDb(profileDb(env));
  assert.equal(afterAdd.hashOk, true);
  assert.equal(afterAdd.settings.customAcpAgents.length, 1);
  assert.equal(afterAdd.settings.customAcpAgents[0].id, 'doubao');

  const dup = runScript(env, [
    'add-custom-acp',
    '--orca-data-dir',
    env.data,
    '--id',
    'doubao',
    '--command',
    doubao,
    '--backup-dir',
    backupsDir,
  ]);
  assert.notEqual(dup.status, 0);
  assert.match(dup.stderr, /已存在/);

  const replaced = parseJsonOut(
    runScript(env, [
      'add-custom-acp',
      '--orca-data-dir',
      env.data,
      '--id',
      'doubao',
      '--name',
      '豆包',
      '--command',
      doubao,
      '--args',
      'acp serve',
      '--replace',
      '--backup-dir',
      backupsDir,
    ])
  );
  assert.equal(replaced.replaced, true);
  assert.equal(readSettingsDb(profileDb(env)).settings.customAcpAgents[0].name, '豆包');

  const removed = parseJsonOut(
    runScript(env, [
      'remove-custom-acp',
      '--orca-data-dir',
      env.data,
      '--id',
      'doubao',
      '--backup-dir',
      backupsDir,
    ])
  );
  assert.equal(removed.found, true);
  assert.ok(fs.existsSync(removed.backup));
  const afterRemove = readSettingsDb(profileDb(env));
  assert.equal(afterRemove.hashOk, true);
  assert.deepEqual(afterRemove.settings.customAcpAgents, []);
});