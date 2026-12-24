import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { cp, mkdir, mkdtemp, open, readFile, readdir, readlink, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { onInterrupt } from './interrupt.js';
import { must, run } from './run.js';
import { Problem } from './problem.js';

/**
 * @typedef {object} Slot
 * @property {number} format
 * @property {string} name
 * @property {'ios' | 'android'} platform
 * @property {import('./target.js').App} app
 * @property {{ name: string, os: string }} device
 * @property {string} savedAt
 * @property {import('./target.js').Contents} contents
 */

const FORMAT = 1;
const DAY = 24 * 60 * 60 * 1000;

/** @param {string} text */
const asFileName = (text) => text.replace(/[^\w.-]/g, '_');

/** The slot with the state before the last load, one for each device. The sign cannot be typed as a name of a slot. @param {{ id: string }} device */
export const undoName = (device) => `~undo-${asFileName(device.id)}`;

/** Where all slots are. */
export const home = () => process.env.QUICKSAVE_HOME || join(homedir(), '.quicksave');

/** @param {string} name */
export function checkName(name) {
  if (!/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]{0,63}$/u.test(name)) throw new Problem(`"${name}" cannot be the name of a slot. Use letters, digits, spaces, and . _ -`);
  return name;
}

/** An app id becomes a folder name and a part of a command on the phone, so it has to be a real one. @param {string} id */
export function checkId(id) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || id.includes('..')) throw new Problem(`"${id}" is not an app id. It looks like com.example.app`);
  return id;
}

/** @param {{ platform: string, app: { id: string } }} owner @param {string} name */
export const folderOf = (owner, name) => join(home(), owner.platform, checkId(owner.app.id), name);

/**
 * An empty folder on the same disk as the slots, so that it can become one in a single step.
 * It is gone when the work is done, or interrupted. @template T @param {(folder: string) => Promise<T>} work
 */
export async function inWorkFolder(work) {
  await mkdir(join(home(), 'work'), { recursive: true, mode: 0o700 });
  const folder = await mkdtemp(join(home(), 'work', 'slot-'));
  const forget = onInterrupt(() => rmSync(folder, { recursive: true, force: true }));
  try {
    return await work(folder);
  } finally {
    if (!staying.has(folder)) await rm(folder, { recursive: true, force: true });
    forget();
  }
}

/** Takes a work folder out of the way, so that it stays. Makes no new folder: the disk may be full. @param {string} folder @returns {Promise<string>} where it is now */
export async function rescue(folder) {
  const place = join(home(), `rescued-${basename(folder)}`);
  try {
    await rename(folder, place);
    return place;
  } catch {
    staying.add(folder);
    return folder;
  }
}
/** @type {Set<string>} */ const staying = new Set();

/**
 * One quicksave at a time for an app on a device: two would mix their states.
 * @template T @param {import('./target.js').Target} target @param {() => Promise<T>} work
 */
export async function locked(target, work) {
  const file = join(home(), 'locks', asFileName(`${target.platform}-${target.app.id}-${target.device.id}`));
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  for (let tries = 0; ; tries++) {
    try {
      const lock = await open(file, 'wx', 0o600);
      await lock.writeFile(String(process.pid));
      await lock.close();
      break;
    } catch (error) {
      if (/** @type {any} */ (error).code !== 'EEXIST') throw error;
      const owner = Number(await readFile(file, 'utf8').catch(() => ''));
      if (tries > 2 || isAlive(owner)) throw new Problem(`Another quicksave is at work with ${target.app.name} on ${target.device.name}. Try again when it is done.`);
      if (owner) await rm(file, { force: true }); // it was killed
      else await new Promise((done) => setTimeout(done, 100)); // it is just writing its number
      if (!owner && tries === 2) await rm(file, { force: true });
    }
  }
  const forget = onInterrupt(() => rmSync(file, { force: true }));
  try {
    return await work();
  } finally {
    await rm(file, { force: true });
    forget();
  }
}

/** @param {number} pid */
function isAlive(pid) {
  if (!pid) return false;
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return /** @type {any} */ (error).code === 'EPERM';
  }
}

/**
 * A finished folder becomes the slot. Until this moment the old slot of that name is untouched.
 * @param {string} folder @param {Omit<Slot, 'format' | 'savedAt'>} about @returns {Promise<Slot>}
 */
export async function keep(folder, about) {
  /** @type {Slot} */ const slot = { format: FORMAT, ...about, savedAt: new Date().toISOString() };
  await writeFile(join(folder, 'slot.json'), JSON.stringify(slot, null, 2) + '\n');
  await place(folder, folderOf(slot, slot.name));
  return slot;
}

/** @param {string} folder @param {string} target */
async function place(folder, target) {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const old = `${folder}-old`;
  if (existsSync(target)) await rename(target, old);
  try {
    await rename(folder, target);
  } catch (error) {
    if (existsSync(old)) await rename(old, target);
    throw error;
  }
  await rm(old, { recursive: true, force: true });
}

/** Undo slots hold logins, also of simulators that are long gone. @param {{ platform: string, app: { id: string } }} owner */
export async function forgetOldUndos(owner) {
  const folder = dirname(folderOf(owner, 'x'));
  for (const name of await readdir(folder)) {
    if (!name.startsWith('~undo-')) continue;
    const slot = readSlot(join(folder, name));
    if (!slot || Date.now() - Date.parse(slot.savedAt) > 30 * DAY) await rm(join(folder, name), { recursive: true, force: true });
  }
}

/** @param {string} folder @returns {Slot | null} null when there is no slot */
export function readSlot(folder) {
  /** @type {any} */ let slot;
  try {
    slot = JSON.parse(readFileSync(join(folder, 'slot.json'), 'utf8'));
  } catch {
    return null;
  }
  if (!slot || typeof slot !== 'object' || !slot.app || !slot.contents) return null;
  if (slot.format !== FORMAT) throw new Problem(`"${slot.name}" was saved by a newer quicksave. Update this one.`);
  if (slot.platform !== 'ios' && slot.platform !== 'android') return null;
  checkId(String(slot.app.id));
  if (!/^~undo-[\w.-]+$/.test(slot.name)) checkName(String(slot.name));
  // These come from a file somebody sent, and go to the terminal.
  for (const part of [slot.app, slot.device ?? {}]) for (const key of Object.keys(part)) part[key] = String(part[key]).replace(/\p{C}/gu, '').slice(0, 200);
  return slot;
}

/** Whether the data that belong to the slot are really there. A load without them would only empty the app. @param {Slot} slot @param {string} folder */
export function checkComplete(slot, folder) {
  if (slot.platform === 'ios' ? existsSync(join(folder, 'data')) : !slot.contents.files || existsSync(join(folder, 'data.tar'))) return;
  throw new Problem(`"${slot.name}" is damaged: its data are missing`);
}

/** All slots with a name, the newest first. @param {{ app?: string, platform?: string }} [only] @returns {Slot[]} */
export function allSlots(only = {}) {
  const folders = (/** @type {string} */ path) => (existsSync(path) ? readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name) : []);
  const slots = [];
  for (const platform of ['ios', 'android'].filter((one) => !only.platform || one === only.platform))
    for (const id of folders(join(home(), platform)))
      for (const name of folders(join(home(), platform, id))) {
        if ((only.app && id !== only.app) || name.startsWith('~')) continue;
        const slot = readSlot(join(home(), platform, id, name));
        if (slot) slots.push(slot);
      }
  return slots.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** @param {Slot} slot */
export const remove = (slot) => rm(folderOf(slot, slot.name), { recursive: true, force: true });

/** One file to send to somebody, and only for the owner to read until then. @param {Slot} slot @param {string} file @param {{ keychain: boolean }} options */
export async function exportSlot(slot, file, options) {
  await inWorkFolder(async (folder) => {
    await cp(folderOf(slot, slot.name), folder, { recursive: true, verbatimSymlinks: true });
    if (!options.keychain) {
      await rm(join(folder, 'keychain.plist'), { force: true });
      await writeFile(join(folder, 'slot.json'), JSON.stringify({ ...slot, contents: { ...slot.contents, keychain: null } }, null, 2) + '\n');
    }
    // Without the variable, tar on a Mac adds files of its own for Finder.
    const { code, err } = await run('tar', ['-czf', '-', '-C', folder, '.'], { to: file, env: { COPYFILE_DISABLE: '1' }, timeout: 600_000 });
    if (code !== 0) throw new Problem(`Could not write ${file}: ${err.trim()}`);
  });
  return statSync(file).size;
}

/** Unpacks a file somebody sent into an empty folder. It may come from anybody, so nothing in it is trusted. @param {string} file @param {string} folder @returns {Promise<Slot>} */
export async function unpack(file, folder) {
  const bad = new Problem(`${basename(file)} is not a quicksave file`);
  const [list, details] = await Promise.all([run('tar', ['-tzf', file], { timeout: 600_000 }), run('tar', ['-tvzf', file], { timeout: 600_000 })]);
  if (list.code !== 0 || details.code !== 0) throw bad;
  const names = list.out.split('\n').filter(Boolean);
  if (names.some((name) => name.startsWith('/') || name.split('/').includes('..'))) throw new Problem(`${basename(file)} wants to write outside of its folder. Do not trust it.`);
  // quicksave writes files, folders and links. Hard links, which start with an h, can point at any file of this computer.
  if (!names.some((name) => /^(\.\/)?slot\.json$/.test(name)) || /^[^-dl]/m.test(details.out.trim())) throw bad;
  await must('tar', ['-xzf', file, '-C', folder], { timeout: 600_000 });
  await dropLinksOutside(folder);
  const slot = readSlot(folder);
  if (!slot || slot.name.startsWith('~')) throw bad;
  checkComplete(slot, folder);
  return slot;
}

/** Simulated apps can write to every folder of the Mac, so a link would lead them there. @param {string} root */
async function dropLinksOutside(root) {
  /** @param {string} folder @param {string} inside the part of the slot that ends up on the device as one folder */
  const walk = async (folder, inside) => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const depth = relative(root, path).split(/[\\/]/);
      const part = depth[0] === 'data' ? join(root, 'data') : depth[0] === 'groups' && depth.length > 1 ? join(root, 'groups', depth[1]) : inside;
      if (entry.isSymbolicLink()) {
        const target = await readlink(path);
        const way = relative(part, resolve(dirname(path), target));
        const winding = /[^./\\][^/\\]*[/\\](.*[/\\])?\.\.([/\\]|$)/.test(target); // a/../..: up again behind another link
        if (path === part || part === root || isAbsolute(target) || isAbsolute(way) || way.startsWith('..') || winding) await rm(path);
      } else if (entry.isDirectory()) await walk(path, part);
    }
  };
  await walk(root, root);
}
