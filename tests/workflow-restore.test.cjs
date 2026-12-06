const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const windows = process.platform === 'win32';
const script = path.resolve(__dirname, '../setup-workflow.ps1');
const modelName = 'isnet-general-use.onnx';
const pins = [
  { id: 'b', name: 'Developer tool', development: true },
  { id: 'a', name: 'Community tool', command: 'Run', iconUrl: 'https://fixture.invalid/icon?signature=private' },
];

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'MyFigma migration '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const clone = path.join(root, 'new clone');
  fs.mkdirSync(clone);
  fs.copyFileSync(script, path.join(clone, 'setup-workflow.ps1'));
  const wrapper = path.join(clone, 'test-wrapper.ps1');
  fs.writeFileSync(wrapper, [
    '$global:LASTEXITCODE = 0',
    'function Get-Process { if ($env:FAKE_FIGMA_RUNNING -eq "yes") { "figma" } }',
    '& "$PSScriptRoot/setup-workflow.ps1" @args',
    'if (-not $?) { exit 1 }',
    'exit $LASTEXITCODE',
  ].join('\n'));
  const backup = path.join(root, 'private backup');
  function machine(name) {
    const profile = path.join(root, name);
    return {
      profile,
      store: path.join(profile, 'figma-plugin-dock', 'store.json'),
      model: path.join(profile, '.u2net', modelName),
    };
  }
  function put(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  function run(machine, args, { input, figmaOpen = false } = {}) {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', wrapper, ...args], {
      env: { ...process.env, USERPROFILE: machine.profile, LOCALAPPDATA: machine.profile,
        MYFIGMA_MATTING_MODEL: '', FAKE_FIGMA_RUNNING: figmaOpen ? 'yes' : 'no' },
      input, encoding: 'utf8', timeout: 20_000,
    });
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout + result.stderr };
  }
  const old = machine('old profile');
  const target = machine('new profile');
  put(old.store, JSON.stringify({ version: 1, pinned: pins, catalog: { plugins: [{ id: 'private-cache' }] },
    hidden: false, exclusive: true, token: 'must-not-be-copied' }));
  put(old.model, 'sample model bytes');
  return { clone, backup, old, target, put, run };
}

function assertStatus(result, status) {
  assert.equal(result.status, status, result.output);
}

const restore = (backup) => ['Restore', '-BackupPath', backup, '-DataOnly'];
const exportBackup = (backup) => ['Export', '-BackupPath', backup];
const readStore = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('private backup and restore preserve pin order while dropping cached URLs and unrelated state', { skip: !windows }, (t) => {
  const { clone, backup, old, target, run } = fixture(t);
  assertStatus(run(old, exportBackup(path.join(clone, 'do not export here'))), 1);
  assertStatus(run(old, exportBackup(backup)), 0);
  assertStatus(run(old, exportBackup(backup)), 1);
  assert.deepEqual(fs.readdirSync(backup).sort(), ['backup.json', modelName, 'store.json'].sort());
  assertStatus(run(target, restore(backup)), 0);
  assertStatus(run(target, restore(backup)), 0);
  const actual = readStore(target.store);
  assert.deepEqual(actual.pinned.map(({ id }) => id), ['b', 'a']);
  assert.equal(actual.pinned[0].development, true);
  assert.equal(actual.pinned[1].command, 'Run');
  assert.ok(actual.pinned.every(({ iconUrl }) => iconUrl === ''));
  assert.deepEqual(actual.catalog.plugins, []);
  assert.equal(actual.token, undefined);
  assert.equal(fs.readFileSync(target.model, 'utf8'), 'sample model bytes');
});

test('corrupt backup never restores either file', { skip: !windows }, (t) => {
  const { backup, old, target, run, put } = fixture(t);
  assertStatus(run(old, exportBackup(backup)), 0);
  put(path.join(backup, modelName), 'tampered');
  assertStatus(run(target, restore(backup)), 1);
  assert.ok(!fs.existsSync(target.store));
  assert.ok(!fs.existsSync(target.model));
});

test('open Figma only blocks the Dock; replacing a different layout requires consent and saves original', { skip: !windows }, (t) => {
  const { backup, old, target, run, put } = fixture(t);
  assertStatus(run(old, exportBackup(backup)), 0);
  put(target.store, 'original layout');
  assertStatus(run(target, restore(backup), { figmaOpen: true }), 1);
  assert.equal(fs.readFileSync(target.store, 'utf8'), 'original layout');
  assert.equal(fs.readFileSync(target.model, 'utf8'), 'sample model bytes');
  assertStatus(run(target, restore(backup), { input: 'n\r\n' }), 1);
  assert.equal(fs.readFileSync(target.store, 'utf8'), 'original layout');
  assertStatus(run(target, restore(backup), { input: 'y\r\n' }), 0);
  assert.deepEqual(readStore(target.store).pinned.map(({ id }) => id), ['b', 'a']);
  const directory = path.dirname(target.store);
  const backupName = fs.readdirSync(directory).find((name) => name.endsWith('.bak'));
  assert.ok(backupName);
  assert.equal(fs.readFileSync(path.join(directory, backupName), 'utf8'), 'original layout');
});

test('declining dependency install still restores data and leaves runtime directory untouched', { skip: !windows }, (t) => {
  const { clone, backup, old, target, run } = fixture(t);
  assertStatus(run(old, exportBackup(backup)), 0);
  assertStatus(run(target, ['Restore', '-BackupPath', backup], { input: 'n\r\n' }), 1);
  assert.ok(fs.existsSync(target.store));
  assert.ok(fs.existsSync(target.model));
  assert.ok(!fs.existsSync(path.join(clone, '.myfigma-local')));
});
