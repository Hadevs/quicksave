import { cp, lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { must, run } from '../run.js';
import { onInterrupt } from '../interrupt.js';
import { Lost, Problem, messageOf } from '../problem.js';
import { exchangeKeychain, helperFor, loadKeychain, saveKeychain } from './keychain.js';
import { parsePlist } from './plist.js';

/** @typedef {import('../target.js').Target} Target */
/** @typedef {import('../target.js').Device} Device */
/** @typedef {import('../target.js').Contents} Contents */
/**
 * @typedef {object} Place where the app lives on the disk of the Mac
 * @property {string} bundle the app itself, with its extensions inside
 * @property {string} executable
 * @property {string} data
 * @property {Record<string, string>} groups folders it shares with its extensions, and maybe with other apps
 * @property {{ name: string, bundle: string }[]} sharers those other apps
 */

/** Belongs to the system or to one launch of the app, and stays out of a slot. */
const NOT_STATE = new Set(['.com.apple.mobile_container_manager.metadata.plist', 'SystemData', 'tmp']);

/** The simulators that are running. @returns {Promise<Device[]>} */
export async function devices() {
  if (process.platform !== 'darwin') return [];
  const { code, out } = await run('xcrun', ['simctl', 'list', 'devices', 'booted', '--json']);
  if (code !== 0) return []; // no Xcode: fine for somebody who builds for Android only
  return Object.entries(/** @type {Record<string, any[]>} */ (JSON.parse(out).devices))
    .filter(([runtime]) => /SimRuntime\.iOS/.test(runtime))
    .flatMap(([runtime, list]) => list.map((device) => ({
      platform: /** @type {const} */ ('ios'),
      id: device.udid,
      name: device.name,
      os: `iOS ${runtime.split('iOS-').pop()?.replaceAll('-', '.')}`,
    })));
}

/** The apps that were installed by hand or by Xcode. @param {Device} device @returns {Promise<Target[]>} */
export async function apps(device) {
  const [list, running] = await Promise.all([must('xcrun', ['simctl', 'listapps', device.id]), processes()]);
  const known = /** @type {any[]} */ (Object.values(parsePlist(list))).filter((app) => app.ApplicationType === 'User' && app.DataContainer);
  const nameOf = (/** @type {any} */ app) => app.CFBundleDisplayName || app.CFBundleName || app.CFBundleIdentifier;
  return known.map((app) => {
    const executable = join(app.Path, app.CFBundleExecutable);
    const groups = Object.fromEntries(Object.entries(app.GroupContainers ?? {}).map(([id, url]) => [id, fileURLToPath(/** @type {string} */ (url))]));
    const sharers = known.filter((other) => other !== app && Object.keys(other.GroupContainers ?? {}).some((id) => id in groups));
    /** @type {Place} */ const place = { bundle: app.Path, executable, data: fileURLToPath(app.DataContainer), groups, sharers: sharers.map((other) => ({ name: nameOf(other), bundle: other.Path })) };
    return {
      platform: /** @type {const} */ ('ios'),
      device,
      app: { id: app.CFBundleIdentifier, name: nameOf(app), version: String(app.CFBundleShortVersionString ?? ''), build: String(app.CFBundleVersion ?? '') },
      running: running.some(({ command }) => command === executable || command.startsWith(`${executable} `)),
      place,
    };
  });
}

/**
 * All that runs on the Mac. Simulated apps and services are normal processes there, and asking the Mac
 * takes no time, while every question to a simulator costs a part of a second.
 * @typedef {{ pid: number, parent: number, traced: boolean, command: string }} Process
 * @returns {Promise<Process[]>}
 */
async function processes() {
  const list = await must('ps', ['-Axww', '-o', 'pid=,ppid=,stat=,args=']);
  return [...list.matchAll(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/gm)].map(([, pid, parent, state, command]) => ({ pid: Number(pid), parent: Number(parent), traced: state.includes('X'), command }));
}

/** The app, its widgets and other extensions, and the apps that write to the same shared folders. @param {Place} place */
async function involved(place) {
  const bundles = [place.bundle, ...place.sharers.map((app) => app.bundle)].map((bundle) => `${bundle.replace(/\/$/, '')}/`);
  return (await processes()).filter(({ command }) => bundles.some((bundle) => command.startsWith(bundle)));
}

/** @param {Target} target */
const placeOf = (target) => /** @type {Place} */ (target.place);

/**
 * Copies the state of the app into a folder. A running app is paused for this moment and goes on afterwards.
 * @param {Target} target @param {string} folder @param {{ caches: boolean, keychain: boolean }} options @returns {Promise<{ contents: Contents, notes: string[] }>}
 */
export async function capture(target, folder, options) {
  const place = placeOf(target);
  const helper = options.keychain ? await helperFor(place.executable) : null;
  const notes = options.keychain && !helper ? ['this build has no entitlements, so there is no keychain to save'] : [];
  const working = await involved(place);
  // A debugger would see the pause and keep the app frozen until somebody presses Continue.
  if (working.some((process) => process.traced)) notes.push('a debugger is attached, so the app was not paused while it was copied');
  const contents = await paused(working.filter((process) => !process.traced), async () => {
    await flushPreferences(target.device.id);
    const size = { files: 0, bytes: 0 };
    const [keychain] = await all([helper ? saveKeychain(target.device.id, helper, join(folder, 'keychain.plist')) : null, copyFiles(place, folder, options.caches, size)]);
    return { ...size, keychain };
  });
  return { contents, notes };
}

/**
 * Gives a stopped app the state in the folder `from`, or none, as if it was just installed.
 * The state it had goes to the folder `before`. When something fails, it is put back.
 * @param {Target} target @param {string | null} from @param {string} before @param {{ keychain: boolean }} options
 * @returns {Promise<{ had: Contents, notes: string[] }>}
 */
export async function exchange(target, from, before, options) {
  const place = placeOf(target);
  const device = target.device.id;
  const helper = options.keychain ? await helperFor(place.executable) : null;
  const newKeychain = from && join(from, 'keychain.plist');
  const oldKeychain = join(before, 'keychain.plist');
  const size = { files: 0, bytes: 0 };
  let copied = false;

  const exchangeItems = async () => {
    if (!helper) return null;
    // A slot that was saved without the keychain leaves it as it is.
    return newKeychain && !existsSync(newKeychain) ? saveKeychain(device, helper, oldKeychain) : exchangeKeychain(device, helper, newKeychain, oldKeychain);
  };
  const exchangeFiles = async () => {
    await flushPreferences(device);
    await copyFiles(place, before, true, size);
    copied = true;
    await replaceFiles(place, from);
    await flushPreferences(device); // somebody may have asked for the old ones in between
  };

  /** @type {Awaited<ReturnType<typeof exchangeItems>>} */ let items;
  try {
    [items] = await all([exchangeItems(), exchangeFiles()]);
  } catch (error) {
    try {
      if (copied) await replaceFiles(place, before);
      if (helper && existsSync(oldKeychain) && (await loadKeychain(device, helper, oldKeychain)).failed) throw new Problem('not all keychain items');
    } catch {
      throw new Lost(`${messageOf(error)}\nThe state before could not be put back into the app.`);
    }
    throw new Problem(`${messageOf(error)}\nThe app has the state it had before.`);
  }

  const notes = [];
  if (options.keychain && !helper && newKeychain && existsSync(newKeychain)) notes.push('the keychain items were left out: this build has no entitlements');
  if (items?.failed) notes.push(`${items.failed} of the keychain items could not be added: this build has other keychain groups`);
  if (items?.skipped) notes.push(`${items.skipped} of the old keychain items could not be read, so undo will not bring them back`);
  if (place.sharers.length) notes.push(`${place.sharers.map((app) => app.name).join(', ')} shares data with this app, and was stopped and changed too`);
  return { had: { ...size, keychain: items && { saved: items.saved, skipped: items.skipped } }, notes };
}

/** The way iOS itself ends an app that is not on the screen. @param {Target} target */
export async function stop(target) {
  const working = await involved(placeOf(target));
  for (const { pid } of working) signal(pid, 'SIGKILL');
  if ((await Promise.all(working.map(({ pid }) => gone(pid)))).includes(false)) throw new Problem(`${target.app.name} does not stop. Restart the simulator and try again.`);
}

/** @param {Target} target */
export async function launch(target) {
  const { code, err } = await run('xcrun', ['simctl', 'launch', target.device.id, target.app.id]);
  if (code !== 0) throw new Problem(`The state is loaded, but the simulator could not start the app: ${err.trim()}`);
}

/**
 * UserDefaults live in the memory of a system service, which writes them to the disk when it finds time.
 * Asked to quit, it writes them at once. The system starts it again when somebody needs it.
 * @param {string} device
 */
async function flushPreferences(device) {
  const all = await processes();
  const system = all.find(({ command }) => command.startsWith('launchd_sim ') && command.includes(`/${device}/`));
  const service = all.find(({ parent, command }) => parent === system?.pid && /\/usr\/sbin\/cfprefsd( |$)/.test(command));
  if (!service) return;
  signal(service.pid, 'SIGTERM');
  // Never by force, however long it takes on a busy Mac: what it has not written yet would be lost, for the app too.
  if (!(await gone(service.pid))) throw new Problem('The simulator does not write the settings of the app to the disk. Try again, or restart the simulator.');
}

/** Waits until a process is gone. @param {number} pid @returns {Promise<boolean>} */
async function gone(pid) {
  for (const start = performance.now(); performance.now() - start < 120_000; ) {
    if (!signal(pid, 0)) return true;
    await sleep(20);
  }
  return false;
}

/** @param {number} pid @param {NodeJS.Signals | 0} name @returns {boolean} false when there is no such process */
function signal(pid, name) {
  try {
    return process.kill(pid, name);
  } catch {
    return false;
  }
}

/** Holds the app while its files are copied, so that a database is not written at the same time. @template T @param {Process[]} working @param {() => Promise<T>} work */
async function paused(working, work) {
  const resume = () => working.forEach(({ pid }) => signal(pid, 'SIGCONT'));
  const forget = onInterrupt(resume);
  for (const { pid } of working) signal(pid, 'SIGSTOP');
  try {
    return await work();
  } finally {
    resume();
    forget();
  }
}

/** Waits for all of them, also when one fails: nothing may go on in the back while the old state is put back. @template {readonly unknown[]} T @param {[...T]} work @returns {Promise<{ [K in keyof T]: Awaited<T[K]> }>} */
async function all(work) {
  const results = await Promise.allSettled(work);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  return /** @type {any} */ (results.map((result) => /** @type {PromiseFulfilledResult<unknown>} */ (result).value));
}

/** @param {Place} place @param {string} folder @param {boolean} caches @param {{ files: number, bytes: number }} size */
function copyFiles(place, folder, caches, size) {
  const skip = caches ? [] : ['Library/Caches'];
  return all([
    copyState(place.data, join(folder, 'data'), ['Library/SplashBoard', ...skip], size),
    ...Object.entries(place.groups).map(([id, path]) => copyState(path, join(folder, 'groups', id), skip, size)),
  ]);
}

/** @param {Place} place @param {string | null} folder */
function replaceFiles(place, folder) {
  return all([
    replaceState(place.data, folder && join(folder, 'data'), ['Documents', 'Library/Preferences', 'Library/Caches', 'tmp']),
    ...Object.entries(place.groups).map(([id, path]) => replaceState(path, folder && join(folder, 'groups', id), ['Library/Preferences', 'Library/Caches'])),
  ]);
}

/** @param {string} from @param {string} to @param {string[]} skip paths inside @param {{ files: number, bytes: number }} size */
async function copyState(from, to, skip, size) {
  await mkdir(to, { recursive: true });
  const left = new Set(skip.map((path) => join(from, path)));
  for (const entry of await readdir(from)) {
    if (NOT_STATE.has(entry)) continue;
    await copy(join(from, entry), join(to, entry), async (path) => {
      if (left.has(path)) return false;
      const info = await lstat(path).catch(() => null);
      if (info?.isFile()) {
        size.files++;
        size.bytes += info.size;
      }
      return info !== null && (info.isFile() || info.isDirectory() || info.isSymbolicLink()); // no sockets
    });
  }
}

/** @param {string} place @param {string | null} from @param {string[]} folders the ones that are always there */
async function replaceState(place, from, folders) {
  if (!existsSync(place)) throw new Problem(`The app has no data folder at ${place}. Start it once and try again.`);
  for (const entry of await readdir(place)) {
    if (entry === 'tmp' || !NOT_STATE.has(entry)) await rm(join(place, entry), { recursive: true, force: true });
  }
  if (from && existsSync(from)) for (const entry of await readdir(from)) await copy(join(from, entry), join(place, entry));
  for (const folder of folders) await mkdir(join(place, folder), { recursive: true });
}

/** On the disk of a Mac a copy costs no time and no space until one of the two changes. @param {string} from @param {string} to @param {(path: string) => Promise<boolean>} [filter] */
const copy = (from, to, filter) =>
  cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE, filter });
