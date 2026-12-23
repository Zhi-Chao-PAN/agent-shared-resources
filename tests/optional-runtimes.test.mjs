import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const catalog = read('catalog/mcp.json');
const pins = read('runtimes/package.json').dependencies;

test('the optional runtime pins, lockfile, catalog and installation table agree', () => {
  const lock = read('runtimes/package-lock.json').packages;
  const instructions = fs.readFileSync(path.join(root, 'docs/mcp.md'), 'utf8');
  assert.deepEqual(lock[''].dependencies, pins);
  for (const [name, version] of Object.entries(pins)) {
    const dep = lock['node_modules/' + name];
    assert.equal(dep.version, version);
    assert.match(dep.integrity, /^sha512-/);
    assert.ok(instructions.includes(name + ' ' + version), name);
  }
  assert.equal(catalog['shared-context7'].version, pins['@upstash/context7-mcp']);
  assert.equal(catalog['shared-playwright'].version, pins['@playwright/mcp']);
});

// Exercise the actual stdio launcher without installing or contacting a provider.
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ars-runtime-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const put = (file, data) => {
    const dest = path.join(dir, file);
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.writeFileSync(dest, typeof data === 'string' ? data : JSON.stringify(data));
  };
  for (const file of ['catalog/mcp.json', 'runtimes/package.json', 'bin/run-mcp.mjs']) {
    put(file, fs.readFileSync(path.join(root, file), 'utf8'));
  }
  const pkg = '@upstash/context7-mcp';
  const install = (changes = {}) => put('runtimes/node_modules/' + pkg + '/package.json', {
    name: pkg, version: pins[pkg], bin: {'context7-mcp': 'cli.cjs'}, ...changes,
  });
  put('runtimes/node_modules/' + pkg + '/cli.cjs', 'console.log("local probe")');
  install();
  const run = () => spawnSync(process.execPath, ['bin/run-mcp.mjs', 'context7'], {
    cwd: dir, encoding: 'utf8', timeout: 15000, env: {...process.env, HOME: dir, USERPROFILE: dir},
  });
  return {put, install, run, dir};
}

test('the pinned stdio entry launches, a different package or version does not', t => {
  const {install, run} = setup(t);
  const ok = run();
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), 'local probe');
  for (const change of [{name: 'different'}, {version: '0.0.0'}]) {
    install(change);
    const failed = run();
    assert.equal(failed.status, 1);
    assert.equal(failed.stdout, '');
    assert.match(failed.stderr, /Pinned runtime/);
  }
});

test('a stale catalog cannot authorize a different package version', t => {
  const {put, install, run} = setup(t);
  const version = '0.0.0';
  install({version});
  put('catalog/mcp.json', {'shared-context7': {service: 'context7', version}});
  const failed = run();
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /Pinned runtime/);
});

test('invalid local JSON never leaks configuration excerpts to stderr', t => {
  const {put, run} = setup(t);
  put('agent-resources.local.json', 'synthetic-private-setting=1');
  const failed = run();
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '');
  assert.doesNotMatch(failed.stderr, /synthetic-private/);
  assert.match(failed.stderr, /Invalid JSON/);
});

test('the resolved CLI target must stay in the package directory', t => {
  const {put, install, run} = setup(t);
  put('runtimes/node_modules/moved.cjs', 'console.log("unexpected entry")');
  install({bin: '../../moved.cjs'});
  const failed = run();
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /Invalid runtime entry/);
});

test('a linked subdirectory cannot redirect the executable outside its package', t => {
  const {dir, put, install, run} = setup(t);
  put('elsewhere/cli.cjs', 'console.log("unexpected entry")');
  const alias = path.join(dir, 'runtimes/node_modules/@upstash/context7-mcp/bin');
  fs.symlinkSync(path.join(dir, 'elsewhere'), alias, process.platform === 'win32' ? 'junction' : 'dir');
  install({bin: 'bin/cli.cjs'});
  const failed = run();
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /Invalid runtime entry/);
});
