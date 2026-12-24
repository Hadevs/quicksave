import { backendOf } from './target.js';
import { checkComplete, folderOf, forgetOldUndos, inWorkFolder, keep, locked, readSlot, rescue, undoName } from './slots.js';
import { finish } from './interrupt.js';
import { Lost, Problem, messageOf } from './problem.js';

/** @typedef {import('./target.js').Target} Target */
/** @typedef {import('./slots.js').Slot} Slot */
/** @typedef {{ slot: Slot, folder: string }} Source */

/**
 * Saves the app as it is now.
 * @param {Target} target @param {string} name @param {{ caches: boolean, keychain: boolean }} options
 * @returns {Promise<{ slot: Slot, notes: string[] }>} notes: what a person should know
 */
export const save = (target, name, options) =>
  locked(target, () =>
    inWorkFolder(async (folder) => {
      const { contents, notes } = await backendOf(target).capture(target, folder, options);
      return { slot: await keep(folder, about(target, name, contents)), notes };
    }),
  );

/**
 * Gives the app another state, and keeps the one it had for `undo`.
 * @param {Target} target @param {Source | null} from null for a new app @param {{ keychain: boolean, launch: boolean }} options @returns {Promise<string[]>} notes
 */
export async function load(target, from, options) {
  if (from) checkComplete(from.slot, from.folder);
  const backend = backendOf(target);
  return locked(target, () => finish(() => inWorkFolder(async (before) => {
    /** @type {string[]} */ let notes;
    try {
      await backend.stop(target);
      const result = await backend.exchange(target, from?.folder ?? null, before, options);
      notes = result.notes;
      await keep(before, about(target, undoName(target.device), result.had)).catch((error) => {
        throw new Lost(`The app has its new state, but the one before could not be kept for undo: ${messageOf(error)}`);
      });
    } catch (error) {
      if (!(error instanceof Lost)) throw error;
      throw new Problem(`${error.message}\nA copy of the state before is in ${await rescue(before)}`);
    }
    await forgetOldUndos(target).catch(() => {});
    if (options.launch) await backend.launch(target);
    return notes;
  })));
}

/** Takes back the last load on this device. Twice in a row goes forward again. @param {Target} target @param {{ keychain: boolean, launch: boolean }} options */
export async function undo(target, options) {
  const folder = folderOf(target, undoName(target.device));
  const slot = readSlot(folder);
  if (!slot) throw new Problem(`There is nothing to take back for ${target.app.name} on ${target.device.name}`);
  return { slot, notes: await load(target, { slot, folder }, options) };
}

/** @param {Target} target @param {string} name @param {import('./target.js').Contents} contents */
const about = ({ platform, app, device }, name, contents) => ({ name, platform, app: { ...app }, device: { name: device.name, os: device.os }, contents });
