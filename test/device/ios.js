// The whole way on a real simulator, with the example app. Run it with: npm run test:ios
// It makes a simulator of its own and deletes it afterwards. QUICKSAVE_TEST_DEVICE names one to use instead.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const APP = 'dev.quicksave.corner';
const folder = mkdtempSync(join(tmpdir(), 'quicksave-'));
const given = process.env.QUICKSAVE_TEST_DEVICE;
let device = given ?? '';

const simctl = (...args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', timeout: 400_000 });
const quicksave = (...args) => spawnSync(process.execPath, [join(root, 'bin/quicksave.js'), ...args], { encoding: 'utf8', timeout: 300_000, cwd: folder, env: { ...process.env, QUICKSAVE_HOME: join(folder, 'home') } });

/** Runs quicksave on the test device. */
function run(...args) {
  const { status, stdout, stderr } = quicksave(...args, '--device', device);
  assert.equal(status, 0, stderr);
  return stdout;
}

/** Starts an app until it did what it should. A busy simulator loses the output, or an app that was just installed. */
function launch(id, args, options, done) {
  for (let tries = 0; ; tries++) {
    const { stdout, stderr } = spawnSync('xcrun', ['simctl', 'launch', '--terminate-running-process', ...options, device, id, ...args], { encoding: 'utf8', timeout: 100_000 });
    const result = done(stdout);
    if (result) return result;
    if (tries === 9) throw new Error(`${id} does not start: ${stderr || stdout}`);
    spawnSync('sleep', ['3']);
  }
}

/** What the app itself sees. */
const state = () => JSON.parse(launch(APP, ['--report'], ['--console'], (out) => /STATE (.*)/.exec(out)?.[1]));

/** Waits until the app says that it has written everything. */
function play() {
  const name = `/tmp/played-${process.pid}.txt`; // a path inside the simulator
  const file = join(homedir(), 'Library/Developer/CoreSimulator/Devices', device, 'data', name);
  launch(APP, ['--play', 'member', '--rare'], [`--stdout=${name}`], () => {
    for (let i = 0; i < 60; i++) {
      if (existsSync(file) && readFileSync(file, 'utf8').includes('PLAYED')) return true;
      spawnSync('sleep', ['0.5']);
    }
    return false;
  });
}

const appProcess = () => new RegExp(`^\\s*(\\d+) .*/Devices/${device}/data/Containers/Bundle/.*Corner`, 'm').exec(execFileSync('ps', ['-Axww', '-o', 'pid=,args='], { encoding: 'utf8' }))?.[1];

const NEW = { beans: 0, cart: [], name: '', onboarded: false, rare: ['-25300', '-25300', 'no key', '-25300', 'open'], token: '' };
const MEMBER = {
  beans: 240,
  cart: ['Flat white', 'Cardamom bun', 'House beans, 250 g'],
  name: 'Nora',
  onboarded: true,
  rare: ['web', 'sync', 'signs', 'face', 'guarded'],
  token: 'test-session-7f3a',
};

before(() => {
  execFileSync(join(root, 'example/ios/build.sh'), { stdio: 'ignore' });
  if (!given) {
    device = simctl('create', 'quicksave-test', process.env.QUICKSAVE_TEST_MODEL ?? 'iPhone 16').trim();
    simctl('boot', device);
    simctl('bootstatus', device);
  }
  spawnSync('xcrun', ['simctl', 'uninstall', device, 'dev.quicksave.sister']); // left by a test that failed
  simctl('install', device, join(root, 'example/ios/build/Corner.app'));
});

after(() => {
  if (!given && device) {
    spawnSync('xcrun', ['simctl', 'shutdown', device]);
    spawnSync('xcrun', ['simctl', 'delete', device]);
  }
  rmSync(folder, { recursive: true, force: true });
});

test('a running app is saved and goes on running', () => {
  run('reset', '--no-launch');
  assert.deepEqual(state(), NEW);
  play();
  const pid = appProcess();
  assert.ok(pid);
  const slot = JSON.parse(run('save', 'member', '--json'));
  assert.equal(slot.app.version, '1.4');
  assert.deepEqual(slot.contents.keychain, { saved: 5, skipped: 0 });
  assert.equal(appProcess(), pid);
  assert.deepEqual(state(), MEMBER);
});

test('reset gives a new app, load brings everything back', () => {
  run('reset', '--no-launch');
  assert.deepEqual(state(), NEW);
  run('load', 'member', '--no-launch');
  assert.deepEqual(state(), MEMBER);
});

test('undo takes back a load, and then itself', () => {
  run('reset', '--no-launch');
  run('undo', '--no-launch');
  assert.deepEqual(state(), MEMBER);
  run('undo', '--no-launch');
  assert.deepEqual(state(), NEW);
});

test('a slot travels as a file', () => {
  const file = join(folder, 'member.quicksave');
  assert.equal(quicksave('export', 'member', '-o', file).status, 0);
  assert.ok(statSync(file).size < 200_000);
  run('reset', '--no-launch');
  run('load', file, '--no-launch');
  assert.deepEqual(state(), MEMBER);
});

test('without the keychain the login stays at home', () => {
  const file = join(folder, 'no-login.quicksave');
  assert.equal(quicksave('export', 'member', '--no-keychain', '-o', file).status, 0);
  run('reset', '--no-launch');
  run('load', file, '--no-launch');
  assert.deepEqual(state(), { ...NEW, beans: 240, cart: MEMBER.cart, name: 'Nora', onboarded: true });
});

test('a load that fails leaves the app as it was', () => {
  run('load', 'member', '--no-launch');
  run('save', 'broken');
  writeFileSync(join(folder, 'home/ios', APP, 'broken/keychain.plist'), 'not a list');
  const { status, stderr } = quicksave('load', 'broken', '--device', device);
  assert.equal(status, 1);
  assert.match(stderr, /cannot read/);
  assert.deepEqual(state(), MEMBER);
});

test('an app with the same app group is stopped, and named', () => {
  const sister = join(folder, 'Sister.app');
  cpSync(join(root, 'example/ios/build/Corner.app'), sister, { recursive: true });
  for (const [key, value] of [['CFBundleIdentifier', 'dev.quicksave.sister'], ['CFBundleName', 'Sister']]) execFileSync('plutil', ['-replace', key, '-string', value, join(sister, 'Info.plist')]);
  execFileSync('codesign', ['--force', '--sign', '-', sister], { stdio: 'ignore' });
  simctl('install', device, sister);
  launch('dev.quicksave.sister', [], [], (out) => /: \d+/.test(out));
  assert.match(run('load', 'member', '--app', APP, '--no-launch'), /Sister shares data with this app/);
  assert.doesNotMatch(execFileSync('ps', ['-Axww', '-o', 'args='], { encoding: 'utf8' }), new RegExp(`/Devices/${device}/data/Containers/Bundle/.*Corner`));
  simctl('uninstall', device, 'dev.quicksave.sister');
  assert.deepEqual(state(), MEMBER);
});

test('load starts the app', () => {
  run('load', 'member');
  for (let i = 0; i < 50 && !appProcess(); i++) spawnSync('sleep', ['0.1']);
  assert.ok(appProcess());
});
