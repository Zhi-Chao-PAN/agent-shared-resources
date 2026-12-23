import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin/ars.mjs');
const read = file => fs.existsSync(file) ? fs.readFileSync(file) : null;

test('trial exercises publishing, conflicts and recovery without reading a real home', t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ars-trial-home-')));
  t.after(() => fs.rmSync(home, {recursive: true, force: true}));
  const files = [path.join(home, '.agent-shared-resources/state.json'), path.join(home, '.qoder-cn/settings.json')];
  for (const file of files) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, 'synthetic sentinel; never a real configuration');
  }
  const before = files.map(read);
  // Redirect only this child process's homedir lookup; never inspect the host's
  // receipt or change HOME, client configuration, or the repository manifest.
  const preload = 'data:text/javascript,' + encodeURIComponent("import os from 'node:os';import {syncBuiltinESMExports} from 'node:module';os.homedir=()=>process.env.ARS_TRIAL_TEST_HOME;syncBuiltinESMExports();");
  const result = spawnSync(process.execPath, ['--import', preload, cli, 'trial'], {encoding: 'utf8', env: {...process.env, ARS_TRIAL_TEST_HOME: home}});
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.checks.length, 8);
  assert(report.checks.every(check => check.ok));
  assert.equal(report.sandboxRemoved, true);
  assert.equal(report.realClientFilesChanged, false);
  assert.equal(report.modelOrAccountCalls, false);
  assert(!result.stdout.includes(home));
  assert(!result.stdout.includes(root));
  assert(!result.stdout.includes('user-changed-theme'));
  files.forEach((file, index) => assert.deepEqual(read(file), before[index]));
});

test('trial rejects a home override instead of touching that directory', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ars-untouched-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  fs.writeFileSync(path.join(directory, 'sentinel'), 'unchanged');
  const result = spawnSync(process.execPath, [cli, 'trial', '--home', directory], {encoding: 'utf8'});
  assert.equal(result.status, 1);
  assert.match(result.stderr, /trial accepts no flags/);
  assert.deepEqual(fs.readdirSync(directory), ['sentinel']);
  assert.equal(fs.readFileSync(path.join(directory, 'sentinel'), 'utf8'), 'unchanged');
});
