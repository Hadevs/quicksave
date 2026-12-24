// The whole way on a real emulator or phone, with the example app. Run it with: npm run test:android
// One device has to be connected. QUICKSAVE_TEST_DEVICE names it when there are several.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const APP = 'dev.quicksave.corner';
const folder = mkdtempSync(join(tmpdir(), 'quicksave-'));
const sdk = process.env.ANDROID_HOME ? join(process.env.ANDROID_HOME, 'platform-tools/adb') : 'adb';
const device = process.env.QUICKSAVE_TEST_DEVICE ?? /^(\S+)\s+device$/m.exec(execFileSync(sdk, ['devices'], { encoding: 'utf8' }))?.[1] ?? '';

const adb = (...args) => execFileSync(sdk, ['-s', device, ...args], { encoding: 'utf8', timeout: 120_000 });
const quicksave = (...args) => spawnSync(process.execPath, [join(root, 'bin/quicksave.js'), ...args], { encoding: 'utf8', cwd: folder, env: { ...process.env, QUICKSAVE_HOME: join(folder, 'home') } });

/** Runs quicksave with the example app. */
function run(...args) {
  const { status, stdout, stderr } = quicksave(...args, '--app', APP);
  assert.equal(status, 0, stderr);
  return stdout;
}

let reports = 0;
/** What the app itself sees. */
function state() {
  const mark = `r${process.pid}-${++reports}`;
  adb('shell', `am force-stop ${APP}; am start -n ${APP}/.Main --es report ${mark}`);
  for (let i = 0; i < 100; i++) {
    const line = new RegExp(`STATE ${mark} (.*)`).exec(adb('logcat', '-d', '-s', 'Corner'));
    if (line) return JSON.parse(line[1]);
    spawnSync('sleep', ['0.2']);
  }
  assert.fail(adb('logcat', '-d', '-s', 'Corner', 'AndroidRuntime'));
}

const appProcess = () => spawnSync(sdk, ['-s', device, 'shell', `pidof ${APP}`], { encoding: 'utf8' }).stdout.trim();

const NEW = { onboarded: false, name: '', beans: '', menu: '', token: '', cart: [] };
const MEMBER = { onboarded: true, name: 'Nora', beans: '240', menu: 'AAoNGv8K', token: 'test-session-7f3a', cart: ['Flat white', 'Cardamom bun', 'House beans, 250 g'] };

before(() => {
  spawnSync(sdk, ['-s', device, 'uninstall', APP]);
  adb('install', '-r', join(root, 'example/android/build/Corner.apk'));
});

after(() => {
  spawnSync(sdk, ['-s', device, 'uninstall', APP]);
  rmSync(folder, { recursive: true, force: true });
});

test('a running app is saved and goes on running', () => {
  assert.deepEqual(state(), NEW);
  adb('shell', `am force-stop ${APP}; am start -W -n ${APP}/.Main --es play member`);
  spawnSync('sleep', ['2']);
  const pid = appProcess();
  assert.notEqual(pid, '');
  // Without --app: it is the app on the screen.
  const { status, stdout, stderr } = quicksave('save', 'member', '--json');
  assert.equal(status, 0, stderr);
  const slot = JSON.parse(stdout);
  assert.equal(slot.app.id, APP);
  assert.equal(slot.app.version, '1.4');
  assert.ok(slot.contents.files >= 4, stdout);
  assert.equal(appProcess(), pid);
  assert.match(adb('shell', `run-as ${APP} cat /proc/${pid}/stat`), /\) [SR] /);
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
  run('reset', '--no-launch');
  assert.equal(quicksave('load', file, '--no-launch').status, 0);
  assert.deepEqual(state(), MEMBER);
});

test('without the caches they are gone, and the rest is there', () => {
  run('save', 'small', '--no-caches');
  run('reset', '--no-launch');
  run('load', 'small', '--no-launch');
  assert.deepEqual(state(), { ...MEMBER, menu: '' });
});

test('load starts the app', () => {
  adb('shell', 'input keyevent KEYCODE_HOME');
  run('load', 'member');
  spawnSync('sleep', ['2']);
  assert.notEqual(appProcess(), '');
  assert.match(adb('shell', 'dumpsys activity activities | grep ResumedActivity'), /dev\.quicksave\.corner\/\.Main/);
});

