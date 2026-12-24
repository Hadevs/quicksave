import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs, styleText } from 'node:util';
import { isEnding, watchSignals } from './interrupt.js';
import { pick, platformIn } from './target.js';
import { load, save, undo } from './engine.js';
import { allSlots, checkId, checkName, exportSlot, folderOf, inWorkFolder, readSlot, remove, unpack } from './slots.js';
import { Problem, messageOf } from './problem.js';

/** @typedef {import('./target.js').Target} Target */
/** @typedef {import('./slots.js').Slot} Slot */

const HELP = `quicksave: save slots for the app you are building.

Usage
  quicksave save [name]       save the app as it is now: files, settings, login
  quicksave load [name]       bring it back, and start the app
  quicksave load <file>       load a file somebody sent you
  quicksave undo              take back the last load, reset or undo on this device
  quicksave reset             empty the app, as if it was just installed
  quicksave list              all slots
  quicksave export <name>     one file for a bug report or a teammate
  quicksave remove <name>     delete a slot

Without a name it is the slot "quick". Works with running iOS simulators, and with
debug builds on Android emulators and phones.

Options
  -a, --app <id>              the app, when quicksave cannot tell: com.example.app
  -d, --device <name>         the device, a part of its name, ios or android.
                              "all" loads or resets on every one that has the app
  -f, --force                 save over a slot that has a name, or over a file
  -o, --output <file>         where to export to
      --no-keychain           leave the iOS keychain alone, and out of the slot or file
      --no-caches             save without the caches of the app
      --no-launch             do not start the app after a load
      --json                  print the result as JSON
  -h, --help
  -v, --version

Not in a slot: permissions, push tokens, and keys in the Android Keystore.
Slots are in ~/.quicksave, or where QUICKSAVE_HOME says.
`;

const QUICK = 'quick';

/** @param {string[]} argv @returns {Promise<number>} the exit code */
export async function main(argv) {
  process.stdout.on('error', () => {}); // the reader is gone: quicksave list | head, or a closed terminal
  watchSignals();
  try {
    await command(argv);
    return 0;
  } catch (error) {
    if (isEnding()) return new Promise(() => {}); // what was cut off by Ctrl+C is no news
    if (!(error instanceof Problem) && process.env.QUICKSAVE_DEBUG) throw error;
    process.stderr.write(`quicksave: ${messageOf(error)}\n`);
    return 1;
  }
}

/** @param {string[]} argv */
async function command(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      app: { type: 'string', short: 'a' },
      device: { type: 'string', short: 'd' },
      force: { type: 'boolean', short: 'f' },
      output: { type: 'string', short: 'o' },
      'no-keychain': { type: 'boolean' },
      'no-caches': { type: 'boolean' },
      'no-launch': { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.version) return print(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  const [action, name, ...rest] = positionals;
  if (values.help || !action) return print(HELP.trimEnd());
  if (rest.length) throw new Problem(`One name at a time. For a name with spaces use quotes: quicksave ${action} "${[name, ...rest].join(' ')}"`);
  if (values.app) checkId(values.app);

  const every = values.device === 'all';
  const wanted = { app: values.app, device: every ? undefined : values.device, every };
  const options = { caches: !values['no-caches'], keychain: !values['no-keychain'], launch: !values['no-launch'] };
  const platform = platformIn(values.device);
  const started = performance.now();
  const say = (/** @type {unknown} */ data, /** @type {string} */ text) => print(values.json ? JSON.stringify(data, null, 2) : text);
  const hints = (/** @type {string[]} */ notes) => notes.map((note) => `\n  ${yellow('!')} ${note}`).join('');
  const time = () => dim(`${((performance.now() - started) / 1000).toFixed(1)} s`);

  if (process.platform === 'win32' && ['save', 'load', 'undo', 'reset'].includes(action)) throw new Problem('Windows does not work yet: adb changes the bytes on the way there. Under WSL it should.');

  switch (action) {
    case 'save': {
      if (every) throw new Problem('A slot is saved from one device. Name it with --device');
      const slotName = name === undefined ? QUICK : checkName(name);
      const [target] = await pick(wanted);
      const old = readSlot(folderOf(target, slotName));
      // The disk of a Mac takes "Quick" and "quick" for the same.
      if (old && (slotName !== QUICK || old.name !== QUICK) && !values.force) throw new Problem(`There is already a slot "${old.name}", saved ${ago(old.savedAt)}. To save over it add --force`);
      const { slot, notes } = await save(target, slotName, options);
      return say({ ...slot, notes }, `${bold(`Saved "${slot.name}"`)}  ${where(target)}\n  ${summary(slot)}   ${time()}${hints(notes)}`);
    }
    case 'load': {
      /** @type {object[]} */ const results = [];
      /** @param {Slot} slot @param {string} folder @param {Target} target */
      const loadOne = async (slot, folder, target) => {
        const notes = [...older(slot, target), ...(await load(target, { slot, folder }, options))];
        results.push({ device: target.device, app: target.app, notes });
        if (!values.json) print(`${bold(`Loaded "${slot.name}"`)}  ${where(target)}\n  ${summary(slot, options.keychain)}   ${time()}${hints(notes)}`);
      };
      if (name !== undefined && (/[\\/]/.test(name) || /\.quicksave$/.test(name))) {
        const file = resolve(name);
        if (!existsSync(file)) throw new Problem(`No such file: ${file}`);
        await inWorkFolder(async (folder) => {
          const slot = await unpack(file, folder);
          if (values.app && values.app !== slot.app.id) throw new Problem(`This file was saved from ${slot.app.id}, not from ${values.app}`);
          for (const target of await pick({ ...wanted, app: slot.app.id, platform: slot.platform })) await loadOne(slot, folder, target);
        });
      } else {
        const slotName = name === undefined ? QUICK : checkName(name);
        const slotOf = (/** @type {Target} */ target) => readSlot(folderOf(target, slotName));
        if (!allSlots({ app: values.app, platform }).some((slot) => slot.name === slotName)) throw new Problem(`There is no slot "${slotName}"${values.app ? ` of ${values.app}` : ''}.${known(values.app)}`);
        const targets = await pick(wanted, (target) => slotOf(target) !== null);
        const able = targets.filter(slotOf);
        if (!able.length) throw new Problem(`${targets[0].app.id} has no slot "${slotName}".${known(targets[0].app.id)}\nFor another app add --app`);
        for (const target of able) await loadOne(/** @type {Slot} */ (slotOf(target)), folderOf(target, slotName), target);
      }
      if (values.json) print(JSON.stringify({ loaded: results }, null, 2));
      return;
    }
    case 'undo': {
      if (every) throw new Problem('Undo works on one device. Name it with --device');
      const [target] = await pick(wanted);
      const { slot, notes } = await undo(target, options);
      return say({ ...slot, notes }, `${bold('Back')} to the state from ${ago(slot.savedAt)}  ${where(target)}   ${time()}${hints(notes)}`);
    }
    case 'reset': {
      /** @type {object[]} */ const results = [];
      for (const target of await pick(wanted)) {
        const notes = await load(target, null, options);
        results.push({ device: target.device, app: target.app, notes });
        if (!values.json) print(`${bold('As new')}  ${where(target)}   ${time()}${hints(notes)}`);
      }
      return say({ reset: results }, `  ${dim('quicksave undo brings the old state back')}`);
    }
    case 'list': {
      const slots = allSlots({ app: values.app, platform });
      return say(slots, slots.length ? table(slots) : 'No slots yet. Open your app and run: quicksave save');
    }
    case 'export': {
      const slot = stored(required(name, action), values.app, platform);
      const file = resolve(values.output ?? `${slot.name}.quicksave`);
      if (existsSync(file) && !values.force) throw new Problem(`${file} is already there. To write over it add --force`);
      const bytes = await exportSlot(slot, file, options);
      const warning = `It holds ${options.keychain ? 'all that the app keeps, the login too' : 'no keychain, but an app may keep a login in its files or settings as well'}. Send test accounts only.`;
      return say({ file, bytes }, `${bold(file)}  ${size(bytes)}\n  ${yellow('!')} ${warning}`);
    }
    case 'remove': {
      const slot = stored(required(name, action), values.app, platform);
      await remove(slot);
      return say(slot, `Removed "${slot.name}" of ${slot.app.name}`);
    }
    default:
      throw new Problem(`There is no "${action}". See quicksave --help`);
  }
}

/** A slot by its name, without a device. @param {string} name @param {string | undefined} app @param {string | undefined} platform */
function stored(name, app, platform) {
  const slots = allSlots({ app, platform }).filter((slot) => slot.name === name);
  if (!slots.length) throw new Problem(`There is no slot "${name}".${known(app)}`);
  if (slots.length > 1) throw new Problem(`There are several slots "${name}". Which one?\n${slots.map((slot) => `  --app ${slot.app.id} --device ${slot.platform}`).join('\n')}`);
  return slots[0];
}

/** @param {string | undefined} name @param {string} action */
function required(name, action) {
  if (name === undefined) throw new Problem(`Which slot? quicksave ${action} <name>`);
  return checkName(name);
}

/** @param {string | undefined} app */
function known(app) {
  const names = [...new Set(allSlots({ app }).map((slot) => slot.name))];
  return names.length ? ` There is: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ', ...' : ''}` : ' Save one first: quicksave save';
}

/** An app can read the data of older versions, but rarely the data of newer ones. @param {Slot} slot @param {Target} target */
function older(slot, target) {
  const compare = (/** @type {string} */ a, /** @type {string} */ b) => a.localeCompare(b, 'en', { numeric: true });
  const { version, build } = target.app;
  const back = version && slot.app.version ? compare(version, slot.app.version) || compare(build, slot.app.build) : 0;
  return back < 0 ? [`saved by ${slot.app.version} (${slot.app.build}), and this is the older ${version} (${build}): it may not understand the data`] : [];
}

const paint = (/** @type {any} */ style) => (/** @type {string} */ text) => (process.stdout.isTTY && !process.env.NO_COLOR ? styleText(style, text) : text);
const bold = paint('bold');
const dim = paint('dim');
const yellow = paint('yellow');

/** @param {string} text */
const print = (text) => void process.stdout.write(text + '\n');

/** @param {Target} target */
const where = ({ app, device }) => `${app.name}${app.version ? ` ${app.version}` : ''} on ${device.name}`;

/** @param {Slot} slot @param {boolean} [withKeychain] */
function summary({ contents: { files, bytes, keychain } }, withKeychain = true) {
  const parts = [`${files} ${files === 1 ? 'file' : 'files'}`, size(bytes)];
  if (keychain && withKeychain) parts.push(`${keychain.saved} keychain ${keychain.saved === 1 ? 'item' : 'items'}${keychain.skipped ? ` (${keychain.skipped} more could not be read, not saved)` : ''}`);
  return parts.join(', ');
}

/** @param {number} bytes */
export const size = (bytes) => (bytes < 1000 ? `${bytes} B` : bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(1)} GB`);

/** @param {string} date */
export function ago(date, now = Date.now()) {
  const minutes = Math.floor((now - Date.parse(date)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h ago`;
  return minutes < 60 * 48 ? 'yesterday' : date.slice(0, 10);
}

/** @param {Slot[]} slots */
function table(slots) {
  const lines = [];
  for (const id of new Set(slots.map((slot) => `${slot.platform} ${slot.app.id}`))) {
    const own = slots.filter((slot) => `${slot.platform} ${slot.app.id}` === id);
    const wide = Math.max(...own.map((slot) => slot.name.length));
    lines.push(`${bold(own[0].app.name)}  ${dim(id)}`);
    for (const slot of own) lines.push(`  ${slot.name.padEnd(wide)}  ${ago(slot.savedAt).padEnd(10)}  ${dim(summary(slot))}`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}
