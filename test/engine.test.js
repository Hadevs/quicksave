// Save, load and undo with a make-believe device, where everything can go wrong on demand.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { load, save, undo } from '../src/engine.js';
import { Lost } from '../src/problem.js';
import { folderOf, readSlot, undoName } from '../src/slots.js';
import { backends } from '../src/target.js';

const root = mkdtempSync(join(tmpdir(), 'quicksave-'));
const home = join(root, 'home');
process.env.QUICKSAVE_HOME = home;
after(() => rmSync(root, { recursive: true, force: true }));

/** @type {Record<string, string>} */ const state = {};
let exchanging = async () => {};
const device = {
  devices: async () => [],
  apps: async () => [],
  stop: async () => {},
  launch: async () => {},
  capture: async (target, folder) => {
    mkdirSync(join(folder, 'data'));
    writeFileSync(join(folder, 'data/state'), state[target.device.id]);
    return { contents: { files: 1, bytes: 1, keychain: null }, notes: [] };
  },
  exchange: async (target, from, before) => {
    const { contents } = await device.capture(target, before);
    state[target.device.id] = 'half';
    await exchanging();
    state[target.device.id] = from ? readFileSync(join(from, 'data/state'), 'utf8') : 'new';
    return { had: contents, notes: ['a note'] };
  },
};
backends.ios = /** @type {any} */ (device);

const on = (id) => ({ platform: /** @type {const} */ ('ios'), device: { platform: /** @type {const} */ ('ios'), id, name: `iPhone ${id}`, os: '' }, app: { id: 'com.example.shop', name: 'Shop', version: '1', build: '1' }, running: true });
const options = { caches: true, keychain: true, launch: true };
const slotOf = (target, name) => ({ slot: /** @type {any} */ (readSlot(folderOf(target, name))), folder: folderOf(target, name) });
const leftovers = () => ['work', 'locks'].flatMap((name) => (existsSync(join(home, name)) ? readdirSync(join(home, name)) : []));

beforeEach(() => {
  rmSync(home, { recursive: true, force: true });
  state.A = 'A';
  state.B = 'B';
  exchanging = async () => {};
});

test('every device has its own undo', async () => {
  await save(on('A'), 'gold', options);
  for (const id of ['A', 'B']) {
    state[id] = `old ${id}`;
    assert.deepEqual(await load(on(id), slotOf(on(id), 'gold'), options), ['a note']);
  }
  assert.deepEqual(state, { A: 'A', B: 'A' });
  await undo(on('A'), options);
  await undo(on('B'), options);
  assert.deepEqual(state, { A: 'old A', B: 'old B' });
  await undo(on('A'), options);
  assert.deepEqual(state, { A: 'A', B: 'old B' });
  await assert.rejects(undo(on('C'), options), /nothing to take back/);
  assert.deepEqual(leftovers(), []);
});

test('two at once: the second one waits outside', async () => {
  let go = () => {};
  exchanging = () => new Promise((done) => (go = () => done(undefined)));
  const first = load(on('A'), null, options);
  while (state.A !== 'half') await new Promise((done) => setTimeout(done, 5));
  await assert.rejects(load(on('A'), null, options), /Another quicksave is at work/);
  await assert.rejects(save(on('A'), 'x', options), /Another quicksave is at work/);
  await save(on('B'), 'other-device', options);
  go();
  await first;
  exchanging = async () => {};
  await undo(on('A'), options);
  assert.equal(state.A, 'A');
});

test('the lock of a quicksave that was killed is no lock', async () => {
  mkdirSync(join(home, 'locks'), { recursive: true });
  writeFileSync(join(home, 'locks/ios-com.example.shop-A'), '999999999');
  await load(on('A'), null, options);
  assert.equal(state.A, 'new');
  writeFileSync(join(home, 'locks/ios-com.example.shop-A'), '');
  await load(on('A'), null, options);
  assert.deepEqual(leftovers(), []);
});

test('a load that fails keeps the undo there was', async () => {
  await load(on('A'), null, options);
  exchanging = async () => {
    throw new Error('no more space');
  };
  await assert.rejects(load(on('A'), null, options), /no more space/);
  assert.equal(readFileSync(join(folderOf(on('A'), undoName({ id: 'A' })), 'data/state'), 'utf8'), 'A');
  assert.deepEqual(leftovers(), []);
});

test('the only copy of a state is never thrown away', async () => {
  const copyIn = (message) => readFileSync(join(/is in (.*)$/.exec(message)?.[1] ?? '', 'data/state'), 'utf8');
  exchanging = async () => {
    throw new Lost('it could not be put back');
  };
  const failed = await load(on('A'), null, options).catch((error) => error);
  assert.equal(copyIn(failed.message), 'A');

  // The new state is in the app, but the undo slot cannot be written.
  exchanging = async () => {
    mkdirSync(join(home, 'ios'), { recursive: true });
    writeFileSync(join(home, 'ios/com.example.shop'), 'a file in the way');
  };
  state.A = 'precious';
  const unsaved = await load(on('A'), null, options).catch((error) => error);
  assert.match(unsaved.message, /could not be kept for undo/);
  assert.equal(copyIn(unsaved.message), 'precious');
});

test('a slot without its data empties nothing', async () => {
  const { slot } = await save(on('A'), 'gold', options);
  rmSync(join(folderOf(on('A'), 'gold'), 'data'), { recursive: true });
  await assert.rejects(load(on('A'), { slot, folder: folderOf(on('A'), 'gold') }, options), /is damaged/);
  assert.equal(state.A, 'A');
});

/** Runs a piece of code in another process, sends it a signal when it says "now", and gives back what it printed. */
async function interrupted(code, signal) {
  const start = `import { onInterrupt, finish, watchSignals } from ${JSON.stringify(new URL('../src/interrupt.js', import.meta.url).href)};
    import { inWorkFolder } from ${JSON.stringify(new URL('../src/slots.js', import.meta.url).href)};
    import { run } from ${JSON.stringify(new URL('../src/run.js', import.meta.url).href)};
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms)); watchSignals();\n`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', start + code], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
    if (/now/.test(String(chunk))) child.kill(signal);
  });
  const status = await new Promise((done) => child.on('close', done));
  return { status, lines: out.trim().split('\n') };
}

test('an interrupted save cleans up, also when the terminal is closed', async () => {
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
    const { status, lines } = await interrupted(`await inWorkFolder(async () => {
      onInterrupt(() => console.log('resumed'));
      const child = run('sleep', ['30']);
      console.log('now');
      await child.catch(() => {});
      await sleep(30_000);
    });`, signal);
    assert.deepEqual({ status, lines }, { status: 130, lines: ['now', 'resumed'] }, signal);
  }
  assert.deepEqual(leftovers(), []);
});

test('a load is finished before quicksave ends', async () => {
  const { status, lines } = await interrupted(`await finish(async () => {
    console.log('now');
    const { code } = await run('sleep', ['0.5']);
    console.log('finished ' + code);
  });`, 'SIGINT');
  assert.deepEqual({ status, lines }, { status: 0, lines: ['now', 'finished 0'] });
});
