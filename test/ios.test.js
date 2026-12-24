import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { entitlementsOf, keychainGroups } from '../src/ios/macho.js';
import { parsePlist } from '../src/ios/plist.js';

const folder = mkdtempSync(join(tmpdir(), 'quicksave-'));
after(() => rmSync(folder, { recursive: true, force: true }));

test('the list of apps, the way simctl prints it', () => {
  const apps = parsePlist(`{
    "com.example.shop" =     {
        ApplicationType = User;
        CFBundleDisplayName = "Shop \\"Nord\\" \\U0444";
        DataContainer = "file:///Users/me/My%20Data/";
        GroupContainers =         {
            "group.example" = "file:///Users/me/group/";
        };
        SBAppTags =         (
            hidden,
            "two words"
        );
        Empty =         (
        );
        Hash = <0a1b 2c>;
        CFBundleVersion = "1.0-beta";
    };
}`);
  const app = apps['com.example.shop'];
  assert.equal(app.CFBundleDisplayName, 'Shop "Nord" ф');
  assert.equal(app.GroupContainers['group.example'], 'file:///Users/me/group/');
  assert.deepEqual(app.SBAppTags, ['hidden', 'two words']);
  assert.deepEqual(app.Empty, []);
  assert.deepEqual([...app.Hash], [0x0a, 0x1b, 0x2c]);
  assert.equal(app.CFBundleVersion, '1.0-beta');
});

test('a broken list is an error, not an endless loop', () => {
  assert.throws(() => parsePlist('{ a = "never closed'), SyntaxError);
  assert.throws(() => parsePlist('{ a = 1; '), SyntaxError);
  assert.throws(() => parsePlist('( 1, 2'), SyntaxError);
  assert.throws(() => parsePlist(''), SyntaxError);
});

const RIGHTS = `<plist><dict>
  <key>application-identifier</key><string>TEAM.com.example.shop</string>
  <key>keychain-access-groups</key><array><string>TEAM.com.example.shop</string><string>TEAM.shared</string></array>
  <key>com.apple.security.application-groups</key>
  <array>
    <string>group.example</string>
  </array>
</dict></plist>`;

/** A program with one segment and the given sections, small but in the real format. */
function program(sections) {
  const commands = Buffer.alloc(72 + sections.length * 80);
  commands.writeUInt32LE(0x19, 0);
  commands.writeUInt32LE(commands.length, 4);
  commands.write('__TEXT', 8);
  commands.writeUInt32LE(sections.length, 64);
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(1, 16);
  header.writeUInt32LE(commands.length, 20);
  let end = header.length + commands.length;
  sections.forEach(([name, text], i) => {
    const at = 72 + i * 80;
    commands.write(name, at);
    commands.write('__TEXT', at + 16);
    commands.writeBigUInt64LE(BigInt(Buffer.byteLength(text)), at + 40);
    commands.writeUInt32LE(end, at + 48);
    end += Buffer.byteLength(text);
  });
  return Buffer.concat([header, commands, ...sections.map(([, text]) => Buffer.from(text))]);
}

test('entitlements out of a program', async () => {
  const path = join(folder, 'thin');
  writeFileSync(path, program([['__text', 'code'], ['__entitlements', RIGHTS]]));
  assert.equal(await entitlementsOf(path), RIGHTS);
});

test('entitlements out of a program for two processors', async () => {
  const thin = program([['__entitlements', RIGHTS]]);
  const fat = Buffer.alloc(4096);
  fat.writeUInt32BE(0xcafebabe, 0);
  fat.writeUInt32BE(2, 4);
  fat.writeUInt32BE(4096, 16);
  const path = join(folder, 'fat');
  writeFileSync(path, Buffer.concat([fat, thin]));
  assert.equal(await entitlementsOf(path), RIGHTS);
});

test('no entitlements, and files that are no programs', async () => {
  for (const [name, bytes] of [['bare', program([['__text', 'code']])], ['script', Buffer.from('#!/bin/sh\necho')], ['empty', Buffer.alloc(0)]]) {
    writeFileSync(join(folder, name), bytes);
    assert.equal(await entitlementsOf(join(folder, name)), null, name);
  }
});

test('the keychain groups of an app', () => {
  assert.deepEqual(keychainGroups(RIGHTS), ['TEAM.com.example.shop', 'TEAM.shared', 'group.example']);
  assert.deepEqual(keychainGroups('<plist><dict><key>get-task-allow</key><true/></dict></plist>'), []);
});
