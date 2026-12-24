import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { run } from '../run.js';
import { onInterrupt } from '../interrupt.js';
import { Lost, Problem, messageOf } from '../problem.js';

/** @typedef {import('../target.js').Target} Target */
/** @typedef {import('../target.js').Device} Device */
/** @typedef {import('../target.js').Contents} Contents */

/** Not the state of the app: the program itself, compiled code, and pictures it can load again. */
const NOT_STATE = new Set(['lib', 'code_cache']);

/** adb from the Android SDK, also when it is not in the PATH. */
function adbPath() {
  const program = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const places = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), 'Library/Android/sdk'), join(homedir(), 'Android/Sdk'), join(homedir(), 'AppData/Local/Android/Sdk')];
  return places.filter(Boolean).map((place) => join(/** @type {string} */ (place), 'platform-tools', program)).find(existsSync) ?? program;
}

/** Text as one word for the shell on the phone. @param {string} text */
const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

/** Runs a command on the device. -T keeps the bytes of a file as they are. @param {string} device @param {string} command @param {import('../run.js').Options} [options] */
const shell = (device, command, options) => run(adbPath(), ['-s', device, 'shell', '-T', command], options);

/** The same as the app itself, which only a debug build allows. @param {Target} target @param {string} command @param {import('../run.js').Options} [options] */
const asApp = (target, command, options) => shell(target.device.id, `run-as ${target.app.id} sh -c ${quote(command)}`, options);

/** @param {Target} target @param {string} command @param {import('../run.js').Options} [options] */
async function mustAsApp(target, command, options) {
  const { code, out, err } = await asApp(target, command, options);
  if (code === 0) return out;
  const reason = (err || out).trim();
  if (/not debuggable/.test(reason)) throw new Problem(`${target.app.id} is a release build, and Android lets nobody else into its data. Install a debug build.`);
  throw new Problem(`Android said no: ${reason || `exit code ${code}`}`);
}

/** Phones and emulators that are ready. @returns {Promise<Device[]>} */
export async function devices() {
  const list = await run(adbPath(), ['devices', '-l'], { timeout: 20_000 }).catch(() => null);
  if (!list || list.code !== 0) return []; // no Android tools: fine for somebody who builds for iOS only
  const ready = [...list.out.matchAll(/^(\S+)\s+device\b/gm)].map((match) => match[1]);
  return Promise.all(ready.map(async (id) => {
    const { out } = await shell(id, 'getprop ro.build.version.release; getprop ro.boot.qemu.avd_name; getprop ro.product.model');
    const [version = '', emulator = '', model = ''] = out.split('\n').map((line) => line.trim());
    return { platform: /** @type {const} */ ('android'), id, name: emulator.replaceAll('_', ' ') || model || id, os: `Android ${version}` };
  }));
}

/** The apps that did not come with the system. @param {Device} device @returns {Promise<Target[]>} */
export async function apps(device) {
  const [list, activities] = await Promise.all([shell(device.id, 'pm list packages -3'), shell(device.id, 'dumpsys activity activities | grep -E "ResumedActivity"')]);
  const [, user, front] = /ResumedActivity[:=]\s*ActivityRecord\{\S+ u(\d+) ([\w.]+)\//.exec(activities.out) ?? [];
  return [...list.out.matchAll(/^package:([\w.]+)\s*$/gm)].map(([, id]) => ({
    platform: /** @type {const} */ ('android'),
    device,
    app: { id, name: id, version: '', build: '' },
    running: id === front,
    place: { user: id === front ? Number(user) : 0 },
  }));
}

/** @param {Target} target */
async function readVersion(target) {
  const { user } = /** @type {{ user: number }} */ (target.place);
  if (user) throw new Problem(`${target.app.id} is open in the profile of user ${user}, for example a work profile, and quicksave only reaches the main one`);
  const { out } = await shell(target.device.id, `dumpsys package ${target.app.id} | grep -E "versionName=|versionCode="`);
  target.app.version = /versionName=(\S+)/.exec(out)?.[1] ?? '';
  target.app.build = /versionCode=(\d+)/.exec(out)?.[1] ?? '';
}

/**
 * Copies the state of the app into a folder. A running app is paused for this moment and goes on afterwards.
 * @param {Target} target @param {string} folder @param {{ caches: boolean }} options @returns {Promise<{ contents: Contents, notes: string[] }>}
 */
export async function capture(target, folder, options) {
  await readVersion(target);
  const names = (await stateOf(target)).filter((name) => options.caches || name !== 'cache');
  if (!names.length) return { contents: { files: 0, bytes: 0, keychain: null }, notes: [] };
  const file = join(folder, 'data.tar');
  const { code, err } = await paused(target, () => asApp(target, `tar -cf - ${names.map((name) => quote(`./${name}`)).join(' ')}`, { to: file, timeout: 600_000 }));
  // Sockets are no state, and tar leaves them out, but calls that an error, and on newer systems says so again at the end.
  const lines = err.split('\n').filter((line) => line.trim());
  const sockets = lines.filter((line) => /unknown file type|socket ignored/i.test(line));
  const errors = lines.filter((line) => !sockets.includes(line) && !(sockets.length && /had errors/.test(line)));
  if (errors.length || (code !== 0 && !sockets.length)) throw new Problem(`Android could not copy the data: ${errors.join('\n') || `exit code ${code}`}`);
  const list = await run('tar', ['-tf', file], { timeout: 600_000 });
  if (list.code !== 0) throw new Problem('The copy from the device arrived broken. Check the cable and try again.');
  return { contents: { files: list.out.split('\n').filter((name) => name && !name.endsWith('/')).length, bytes: (await stat(file)).size, keychain: null }, notes: [] };
}

/**
 * Gives a stopped app the state in the folder `from`, or none, as if it was just installed.
 * The state it had goes to the folder `before`. When something fails, it is put back.
 * @param {Target} target @param {string | null} from @param {string} before
 * @returns {Promise<{ had: Contents, notes: string[] }>}
 */
export async function exchange(target, from, before) {
  const { contents } = await capture(target, before, { caches: true });
  try {
    await replaceState(target, from);
  } catch (error) {
    await replaceState(target, before).catch(() => {
      throw new Lost(`${messageOf(error)}\nThe state before could not be put back into the app.`);
    });
    throw new Problem(`${messageOf(error)}\nThe app has the state it had before.`);
  }
  return { had: contents, notes: [] };
}

/** @param {Target} target @param {string | null} folder */
async function replaceState(target, folder) {
  const names = await stateOf(target);
  // The system made the cache folder with special rights, so it stays and only becomes empty.
  const old = names.filter((name) => name !== 'cache').map((name) => quote(`./${name}`));
  if (old.length) await mustAsApp(target, `rm -rf ${old.join(' ')}`);
  if (names.includes('cache')) await mustAsApp(target, 'find ./cache -mindepth 1 -delete');
  const file = folder && join(folder, 'data.tar');
  if (file && existsSync(file)) await mustAsApp(target, 'tar -xf -', { from: file, timeout: 600_000 });
}

/** What the app has in its folder. @param {Target} target */
async function stateOf(target) {
  return (await mustAsApp(target, 'ls -A')).split('\n').map((name) => name.trim()).filter((name) => name && !NOT_STATE.has(name));
}

/** @param {Target} target */
export async function stop(target) {
  await shell(target.device.id, `am force-stop ${target.app.id}`);
}

/** @param {Target} target */
export async function launch(target) {
  const { id } = target.app;
  const { out } = await shell(target.device.id, `cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER ${id}`);
  const screens = out.split('\n').map((line) => line.trim()).filter((line) => line.startsWith(`${id}/`) && /^[\w.]+\/[\w.$]+$/.test(line));
  // LeakCanary adds an icon of its own to debug builds.
  const screen = screens.find((name) => !/leakcanary/i.test(name)) ?? screens[0];
  if (!screen) throw new Problem(`The state is loaded, but ${id} has no screen to start`);
  const started = await shell(target.device.id, `am start -n ${quote(screen)}`);
  if (started.code !== 0 || /^Error/m.test(started.out + started.err)) throw new Problem(`The state is loaded, but Android could not start the app: ${(started.err || started.out).trim()}`);
}

/** Holds the app while its files are copied, so that a database is not written at the same time. @template T @param {Target} target @param {() => Promise<T>} work */
async function paused(target, work) {
  const { id } = target.app;
  // Android 7 has another ps, which shows nothing here. pidof is there everywhere, but knows only the main process.
  const { out } = await shell(target.device.id, `ps -A -o PID,NAME; pidof ${id} | tr ' ' '\n' | sed 's/$/ ${id}/'`);
  const own = new Set(out.split('\n').map((line) => line.trim().split(/\s+/)).filter(([pid, name]) => /^\d+$/.test(pid) && (name === id || name?.startsWith(`${id}:`))).map(([pid]) => pid));
  if (!own.size) return work();
  const send = (/** @type {string} */ signal) => asApp(target, `kill -${signal} ${[...own].join(' ')}`);
  const forget = onInterrupt(() => send('CONT'));
  await send('STOP');
  try {
    return await work();
  } finally {
    await send('CONT');
    forget();
  }
}
