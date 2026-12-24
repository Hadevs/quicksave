import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { home } from '../slots.js';
import { must, run } from '../run.js';
import { entitlementsOf, keychainGroups } from './macho.js';

const SOURCE = fileURLToPath(new URL('./keychain.m', import.meta.url));

/** @typedef {{ program: string, groups: string[] }} Helper */
/** @typedef {{ saved: number, skipped: number, added?: number, failed?: number }} Answer skipped: could not be read, failed: could not be added */

/**
 * A small program that sees the keychain with the eyes of the app. Compiled once per app, about a second.
 * Null for an app that was built without entitlements: such an app cannot use the keychain itself.
 * @param {string} executable the program of the app @returns {Promise<Helper | null>}
 */
export async function helperFor(executable) {
  const entitlements = await entitlementsOf(executable);
  const groups = entitlements ? keychainGroups(entitlements) : [];
  if (!entitlements || !groups.length) return null;

  // Not process.arch: a Node for Intel runs on Apple silicon too, and the simulator there does not.
  const cpu = (await run('sysctl', ['-n', 'hw.optional.arm64'])).out.trim() === '1' ? 'arm64' : 'x86_64';
  const id = createHash('sha256').update(await readFile(SOURCE)).update(entitlements).update(cpu).digest('hex').slice(0, 24);
  const folder = join(home(), 'helpers');
  const program = join(folder, id);
  if (!existsSync(program)) {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const rights = `${program}.entitlements`;
    const fresh = `${program}.${process.pid}`;
    await writeFile(rights, entitlements);
    await must('xcrun', [
      '--sdk', 'iphonesimulator', 'clang', SOURCE, '-o', fresh, '-Os', '-fobjc-arc', '-w',
      '-target', `${cpu}-apple-ios15.0-simulator`,
      '-framework', 'Foundation', '-framework', 'Security', '-framework', 'LocalAuthentication',
      `-Wl,-sectcreate,__TEXT,__entitlements,${rights}`,
    ]);
    await must('codesign', ['--force', '--sign', '-', fresh]);
    await rename(fresh, program);
  }
  return { program, groups };
}

/** @param {string} device @param {Helper} helper @param {string[]} words */
const ask = async (device, helper, words) => JSON.parse(await must('xcrun', ['simctl', 'spawn', device, helper.program, ...words]));

/** @param {string} device @param {Helper} helper @param {string} file @returns {Promise<Answer>} */
export const saveKeychain = (device, helper, file) => ask(device, helper, ['save', file]);

/**
 * Replaces the items of the app with the ones in a file, or with none. The ones there were go to `old` first.
 * @param {string} device @param {Helper} helper @param {string | null} file @param {string} old
 * @returns {Promise<Answer>}
 */
export const exchangeKeychain = (device, helper, file, old) => ask(device, helper, file ? ['load', file, helper.groups.join(','), old] : ['clear', old]);

/** @param {string} device @param {Helper} helper @param {string} file @returns {Promise<{ added: number, failed: number }>} */
export const loadKeychain = (device, helper, file) => ask(device, helper, ['load', file, helper.groups.join(',')]);
