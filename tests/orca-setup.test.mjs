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
import { DatabaseSync } from 'node:sqlite';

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

function profileDb(env) {
  return path.join(env.data, 'profiles', 'local-default', 'profile-state.db');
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
  return {
    ...process.env,
    HOME: env.home,
    USERPROFILE: env.home,
    LOCALAPPDATA: env.localappdata,
    NODE_NO_WARNINGS: '1',
  };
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
console.log('FAKE_DOUBAO ' + process.argv.slice(2).join(' '));`
  );
}

function runWrapper(wrapperPath, args) {
  if (!IS_WIN) {
    const r = spawnSync(wrapperPath, args, { encoding: 'utf8', timeout: 15000 });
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
  const out = parseJsonOut(
    runScript(env, ['doctor', '--orca-data-dir', env.data, '--orca-cli', orca])
  );
  assert.equal(out.platform, process.platform);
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
  fs.writeFileSync(ocFile, '{\n  // comment\n  "shell": "pwsh"\n}\n', 'utf8');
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

  const proxied = runWrapper(out.wrapperPath, ['hello']);
  assert.equal(proxied.status, 0, proxied.stderr);
  assert.match(proxied.stdout, /acp serve.*--model.*test-model.*--effort.*high/);

  const un = parseJsonOut(
    runScript(env, ['unbridge', '--orca-data-dir', env.data, '--slot', 'opencode2'])
  );
  assert.equal(un.removedOverride, true);
  const after = readSettingsDb(profileDb(env));
  assert.equal(after.settings.agentCmdOverrides.opencode2, undefined);
});