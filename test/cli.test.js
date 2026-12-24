import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ago, size } from '../src/cli.js';
import { must, run } from '../src/run.js';

const folder = mkdtempSync(join(tmpdir(), 'quicksave-'));
after(() => rmSync(folder, { recursive: true, force: true }));
const program = fileURLToPath(new URL('../bin/quicksave.js', import.meta.url));

/** With an empty PATH and home there is no simulator and no phone, on any computer. */
function quicksave(...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [program, ...args], {
    encoding: 'utf8',
    cwd: folder,
    env: { PATH: '/usr/bin:/bin', HOME: folder, QUICKSAVE_HOME: join(folder, 'home'), DEVELOPER_DIR: folder },
  });
  return { status, stdout, stderr };
}

function slot(id, name, more = {}) {
  const place = join(folder, 'home/ios', id, name);
  mkdirSync(place, { recursive: true });
  writeFileSync(join(place, 'slot.json'), JSON.stringify({ format: 1, name, platform: 'ios', app: { id, name: 'Shop', version: '1.0', build: '1' }, device: { name: 'iPhone', os: '' }, savedAt: new Date().toISOString(), contents: { files: 3, bytes: 2_100_000, keychain: { saved: 1, skipped: 0 } }, ...more }));
}

test('help, version and mistakes', () => {
  assert.match(quicksave('--help').stdout, /quicksave save \[name\]/);
  assert.equal(quicksave().stdout, quicksave('-h').stdout);
  assert.match(quicksave('--version').stdout, /^\d+\.\d+\.\d+\n$/);
  assert.deepEqual(quicksave('sav'), { status: 1, stdout: '', stderr: 'quicksave: There is no "sav". See quicksave --help\n' });
  assert.match(quicksave('save', 'gold', 'member').stderr, /quicksave save "gold member"/);
  assert.match(quicksave('save', '../x').stderr, /cannot be the name/);
  assert.match(quicksave('save', '--app', "x'y").stderr, /is not an app id/);
  assert.match(quicksave('save', '--colour').stderr, /--colour/);
  assert.match(quicksave('export').stderr, /Which slot/);
});

test('no device is running', () => {
  assert.match(quicksave('save').stderr, /running\. Start one/);
});

test('list, export and remove work without a device', () => {
  assert.match(quicksave('list').stdout, /No slots yet/);
  assert.match(quicksave('load', 'gold').stderr, /There is no slot "gold"\. Save one first/);
  slot('com.example.shop', 'gold member');
  slot('com.example.shop', 'empty', { contents: { files: 1, bytes: 10, keychain: null } });
  const list = quicksave('list').stdout;
  assert.match(list, /Shop {2}ios com\.example\.shop/);
  assert.match(list, /gold member {2}just now {4}3 files, 2\.1 MB, 1 keychain item\n?/);
  assert.equal(JSON.parse(quicksave('list', '--json').stdout).length, 2);
  assert.match(quicksave('load', 'silver').stderr, /There is: /);

  const first = quicksave('export', 'gold member');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /the login too/);
  assert.match(quicksave('export', 'gold member').stderr, /already there/);
  assert.equal(quicksave('export', 'gold member', '--force', '--no-keychain').status, 0);

  slot('com.example.other', 'empty');
  assert.match(quicksave('remove', 'empty').stderr, /several slots "empty".*\n.*--app com\.example\.\w+ --device ios/);
  assert.equal(quicksave('remove', 'empty', '--app', 'com.example.other').status, 0);
  assert.equal(JSON.parse(quicksave('list', '--json').stdout).length, 2);
});

test('sizes and times for people', () => {
  assert.deepEqual([10, 77_400, 2_140_000, 3_000_000_000].map(size), ['10 B', '77 KB', '2.1 MB', '3.0 GB']);
  const now = Date.parse('2026-06-10T12:00:00Z');
  assert.deepEqual(['2026-06-10T11:59:40Z', '2026-06-10T11:15:00Z', '2026-06-10T02:00:00Z', '2026-06-09T10:00:00Z', '2026-05-01T10:00:00Z'].map((date) => ago(date, now)), ['just now', '45 min ago', '10 h ago', 'yesterday', '2026-05-01']);
});

test('programs: output, errors, files, and one that hangs', async () => {
  const node = (code, options) => run(process.execPath, ['-e', code], options);
  assert.deepEqual(await node('console.log("out"); console.error("err"); process.exitCode = 3'), { code: 3, out: 'out\n', err: 'err\n' });
  const [from, to] = [join(folder, 'from'), join(folder, 'to')];
  writeFileSync(from, Buffer.from([0, 13, 10, 255]));
  await node('process.stdin.pipe(process.stdout)', { from, to });
  assert.equal((await node(`process.stdout.write(require("fs").readFileSync(${JSON.stringify(to)}).toString("hex"))`)).out, '000d0aff');
  await assert.rejects(run('no-such-program-here', []), /is not installed/);
  await assert.rejects(node('setInterval(() => {}, 1000)', { timeout: 300 }), /did not finish in time/);
  await assert.rejects(must(process.execPath, ['-e', 'console.error("because"); process.exit(1)']), /because/);
});
