import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { projectIds } from '../src/project.js';
import { choose, options } from '../src/target.js';

const root = mkdtempSync(join(tmpdir(), 'quicksave-'));
after(() => rmSync(root, { recursive: true, force: true }));

const app = (id, running = false, device = 'A') => ({ platform: /** @type {const} */ ('ios'), device: { platform: /** @type {const} */ ('ios'), id: device, name: device, os: '' }, app: { id, name: id, version: '', build: '' }, running });
const ids = (targets) => targets.map((target) => `${target.app.id}@${target.device.id}`);

test('which app is meant', () => {
  const [shop, shopRuns, mail, mailRuns] = [app('shop'), app('shop', true), app('mail'), app('mail', true)];
  assert.deepEqual(ids(choose([shop, mailRuns], 'shop', [])), ['shop@A'], 'what was typed');
  assert.deepEqual(ids(choose([shop, mailRuns], undefined, ['shop'])), ['shop@A'], 'the project in this folder');
  assert.deepEqual(ids(choose([app('shop.dev'), app('shop', true)], undefined, ['shop', 'shop.dev'])), ['shop@A'], 'of several from the project, the running one');
  assert.deepEqual(ids(choose([shop, mailRuns], undefined, ['other'])), ['mail@A'], 'the running one');
  assert.deepEqual(ids(choose([shop], undefined, [])), ['shop@A'], 'the only one');
  assert.deepEqual(ids(choose([shop, mail], undefined, [])), [], 'nothing says which');
  assert.deepEqual(ids(choose([shopRuns, mailRuns], undefined, [])), ['shop@A', 'mail@A'], 'a person has to choose');
  assert.deepEqual(ids(choose([shop], 'mail', ['shop'])), [], 'never another one than the one typed');
  assert.deepEqual(ids(choose([app('shop', false, 'A'), app('shop', false, 'B')], undefined, [])), ['shop@A', 'shop@B'], 'one app on two devices');
});

test('a slot of that name decides only when nothing else does', () => {
  const hasSlot = (target) => target.app.id === 'mail';
  assert.deepEqual(ids(choose([app('shop', true), app('mail', true)], undefined, [], hasSlot)), ['mail@A'], 'both run');
  assert.deepEqual(ids(choose([app('shop'), app('mail')], undefined, [], hasSlot)), ['mail@A'], 'none runs');
  assert.deepEqual(ids(choose([app('shop', true), app('mail')], undefined, [], hasSlot)), ['shop@A'], 'the one on the screen is not exchanged for another');
  assert.deepEqual(ids(choose([app('shop'), app('mail', true)], undefined, ['shop'], hasSlot)), ['shop@A'], 'and neither is the project');
});

test('what to type for one of several devices', () => {
  const twin = (id, os) => ({ ...app('shop'), device: { platform: /** @type {const} */ ('ios'), id, name: 'iPhone 16', os } });
  assert.equal(options([app('shop'), { ...app('shop'), device: { ...app('x').device, id: 'B', name: 'iPad mini' } }]), '  --app shop --device A\n  --app shop --device "iPad mini"');
  assert.match(options([twin('AAAA', 'iOS 18.0'), twin('BBBB', 'iOS 27.0')]), /--device AAAA {2}\(iPhone 16, iOS 18\.0\)\n.*--device BBBB/);
});

test('app ids of a project', () => {
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  assert.deepEqual(projectIds(root), []);
  write('ios/Shop.xcodeproj/project.pbxproj', 'PRODUCT_BUNDLE_IDENTIFIER = com.example.shop;\nPRODUCT_BUNDLE_IDENTIFIER = "com.example.shop.dev";\nPRODUCT_BUNDLE_IDENTIFIER = "$(BASE).widget";');
  write('android/app/build.gradle', 'defaultConfig {\n  applicationId "com.example.shop.android"\n}');
  write('app/build.gradle.kts', 'applicationId = "com.example.kts"');
  write('app.json', '{"expo":{"ios":{"bundleIdentifier":"com.example.expo"}}}');
  assert.deepEqual(projectIds(root).sort(), ['com.example.expo', 'com.example.kts', 'com.example.shop', 'com.example.shop.android', 'com.example.shop.dev']);
  assert.deepEqual(projectIds(join(root, 'nowhere')), []);
});
