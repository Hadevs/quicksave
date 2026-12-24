import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { allSlots, checkId, checkName, exportSlot, folderOf, inWorkFolder, keep, readSlot, remove, undoName, unpack } from '../src/slots.js';

const folder = mkdtempSync(join(tmpdir(), 'quicksave-'));
process.env.QUICKSAVE_HOME = join(folder, 'home');
after(() => rmSync(folder, { recursive: true, force: true }));

const about = (name, id = 'com.example.shop') => ({
  name,
  platform: /** @type {const} */ ('ios'),
  app: { id, name: 'Shop', version: '1.0', build: '1' },
  device: { name: 'iPhone', os: 'iOS 27.0' },
  contents: { files: 1, bytes: 5, keychain: { saved: 1, skipped: 0 } },
});

const save = (name, text, id) => inWorkFolder(async (work) => {
  mkdirSync(join(work, 'data/Documents'), { recursive: true });
  writeFileSync(join(work, 'data/Documents/note.txt'), text);
  writeFileSync(join(work, 'keychain.plist'), 'secret');
  return keep(work, about(name, id));
});

const note = (slot) => readFileSync(join(folderOf(slot, slot.name), 'data/Documents/note.txt'), 'utf8');

test('names of slots and apps cannot lead out of the folder', () => {
  for (const good of ['quick', 'gold member', 'v1.2_final-3', 'корзина', '空のカート']) assert.equal(checkName(good), good);
  for (const bad of ['', '..', '.hidden', 'a/b', 'a\\b', '~undo', '-x', 'x'.repeat(65), 'a\nb']) assert.throws(() => checkName(bad), /cannot be the name/, bad);
  for (const bad of ['', '..', 'a/b', "x'; rm", 'a..b', '-r']) assert.throws(() => checkId(bad), /is not an app id/, bad);
});

test('a slot is replaced as a whole', async () => {
  const slot = await save('member', 'one');
  assert.equal(note(slot), 'one');
  await save('member', 'two');
  assert.equal(note(slot), 'two');
  assert.deepEqual(readdirSync(join(folder, 'home/work')), []);
  assert.equal(statSync(join(folder, 'home/ios')).mode & 0o077, 0, 'only the owner may look inside');
});

test('the list has the newest first and hides the undo slots', async () => {
  await save('older', 'x', 'com.example.list');
  await new Promise((done) => setTimeout(done, 5));
  await save('newer', 'x', 'com.example.list');
  await save(undoName({ id: '127.0.0.1:5555' }), 'x', 'com.example.list');
  assert.deepEqual(allSlots({ app: 'com.example.list' }).map((slot) => slot.name), ['newer', 'older']);
  await remove(allSlots({ app: 'com.example.list' })[0]);
  assert.deepEqual(allSlots({ app: 'com.example.list' }).map((slot) => slot.name), ['older']);
});

test('export and open again', async () => {
  const slot = await save('trip', 'hello');
  const file = join(folder, 'trip.quicksave');
  await exportSlot(slot, file, { keychain: true });
  assert.equal(statSync(file).mode & 0o077, 0, 'the file holds a login');
  await inWorkFolder(async (work) => {
    assert.deepEqual(await unpack(file, work), slot);
    assert.equal(readFileSync(join(work, 'data/Documents/note.txt'), 'utf8'), 'hello');
    assert.equal(readFileSync(join(work, 'keychain.plist'), 'utf8'), 'secret');
  });
});

test('an export without the keychain does not have it', async () => {
  const slot = await save('trip', 'hello');
  const file = join(folder, 'bare.quicksave');
  await exportSlot(slot, file, { keychain: false });
  await inWorkFolder(async (work) => {
    assert.equal((await unpack(file, work)).contents.keychain, null);
    assert.equal(existsSync(join(work, 'keychain.plist')), false);
  });
  assert.equal(existsSync(join(folderOf(slot, 'trip'), 'keychain.plist')), true, 'the slot itself keeps it');
});

/** Packs a folder the way somebody else could do it. */
function evil(name, make, about_ = about('evil')) {
  const place = join(folder, name);
  mkdirSync(join(place, 'in/data/Documents'), { recursive: true });
  writeFileSync(join(place, 'out.txt'), 'mine');
  writeFileSync(join(place, 'in/slot.json'), JSON.stringify({ format: 1, ...about_, savedAt: new Date().toISOString() }));
  const more = make?.(join(place, 'in'), place) ?? [];
  const file = join(folder, `${name}.quicksave`);
  execFileSync('tar', ['-czPf', file, '-C', join(place, 'in'), 'slot.json', 'data', ...more], { stdio: 'ignore' });
  return file;
}
const open = (file, check = () => {}) => inWorkFolder(async (work) => check(await unpack(file, work), work));

test('files that are not slots are refused', async () => {
  const text = join(folder, 'text.quicksave');
  writeFileSync(text, 'hello');
  await assert.rejects(open(text), /is not a quicksave file/);
  await open(evil('good'), (slot) => assert.equal(slot.name, 'evil'));
  await assert.rejects(open(evil('up', () => ['../out.txt'])), /outside/);
  await assert.rejects(open(evil('root', (_, place) => [join(place, 'out.txt')])), /outside/);
  await assert.rejects(open(evil('id', undefined, about('evil', '../../x'))), /is not an app id/);
  await assert.rejects(open(evil('name', undefined, about('\u001b[2Jhello'))), /cannot be the name/);
  await assert.rejects(open(evil('undo', undefined, about('~undo-A'))), /is not a quicksave file/);
  await assert.rejects(open(evil('new', undefined, { ...about('evil'), format: 99 })), /newer quicksave/);
  await assert.rejects(open(evil('hollow', (inside) => void rmSync(join(inside, 'data/Documents'), { recursive: true }), { ...about('evil'), platform: 'android' })), /data are missing/);
  await assert.rejects(open(evil('hard', (inside) => {
    writeFileSync(join(inside, 'data/first'), 'x');
    linkSync(join(inside, 'data/first'), join(inside, 'data/second'));
  })), /is not a quicksave file/);
});

test('names from a file cannot play with the terminal', async () => {
  const shown = about('evil');
  shown.app.name = 'Shop\u001b[31m\u0007';
  await open(evil('colour', undefined, shown), (slot) => assert.equal(slot.app.name, 'Shop[31m'));
});

test('links in a file stay only when they stay inside', async () => {
  const file = evil('links', (inside) => {
    mkdirSync(join(inside, 'data/Documents/deep/er'), { recursive: true });
    mkdirSync(join(inside, 'groups'));
    writeFileSync(join(inside, 'data/Documents/real.txt'), 'x');
    symlinkSync('real.txt', join(inside, 'data/Documents/fine'));
    symlinkSync('../Documents/real.txt', join(inside, 'data/Documents/also-fine'));
    symlinkSync('/etc', join(inside, 'data/Documents/absolute'));
    symlinkSync('../../../../..', join(inside, 'data/Documents/up'));
    symlinkSync('../../slot.json', join(inside, 'data/Documents/other-part'));
    symlinkSync('deep/er/../../../../..', join(inside, 'data/Documents/winding'));
    symlinkSync('..', join(inside, 'groups/group.example'));
    return ['groups'];
  });
  await open(file, (_, work) => {
    const there = (path) => Boolean(lstatSync(join(work, path), { throwIfNoEntry: false }));
    for (const path of ['fine', 'also-fine', 'real.txt', 'deep/er']) assert.ok(there(`data/Documents/${path}`), path);
    for (const path of ['absolute', 'up', 'other-part', 'winding']) assert.ok(!there(`data/Documents/${path}`), path);
    assert.ok(!there('groups/group.example'));
  });
});

test('a folder that is no slot is not in the list', async () => {
  mkdirSync(join(folder, 'home/ios/com.example.odd/half'), { recursive: true });
  writeFileSync(join(folder, 'home/ios/com.example.odd/half/slot.json'), '{');
  assert.equal(readSlot(join(folder, 'home/ios/com.example.odd/half')), null);
  assert.deepEqual(allSlots({ app: 'com.example.odd' }), []);
});
