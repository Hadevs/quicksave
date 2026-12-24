import * as ios from './ios/index.js';
import * as android from './android/index.js';
import { projectIds } from './project.js';
import { Problem } from './problem.js';

/**
 * @typedef {{ platform: 'ios' | 'android', id: string, name: string, os: string }} Device
 * @typedef {{ id: string, name: string, version: string, build: string }} App
 * @typedef {{ platform: 'ios' | 'android', device: Device, app: App, running: boolean, place?: unknown }} Target one app on one device
 * @typedef {{ files: number, bytes: number, keychain: { saved: number, skipped: number } | null }} Contents
 */

export const backends = { ios, android };

/** @param {Target} target */
export const backendOf = (target) => backends[target.platform];

/**
 * Finds the app that is meant. What was typed counts first, then the project in this folder, then the app that is running.
 * @param {{ app?: string, device?: string, platform?: 'ios' | 'android', every?: boolean }} wanted
 * @param {(target: Target) => boolean} [fits] decides when there is more than one, for example: has a slot of that name
 * @returns {Promise<Target[]>} one, or several with `every`
 */
export async function pick(wanted, fits) {
  const platform = wanted.platform ?? platformIn(wanted.device);
  const connected = (await Promise.all([ios.devices(), android.devices()])).flat().filter((device) => !platform || device.platform === platform);
  if (!connected.length) throw new Problem(`No ${platform === 'ios' ? 'simulator is' : platform === 'android' ? 'Android device or emulator is' : 'simulator, emulator or Android phone is'} running. Start one, open your app, and try again.`);
  const devices = wanted.device && !platformIn(wanted.device) ? named(connected, wanted.device) : connected;
  const installed = (await Promise.all(devices.map((device) => backends[device.platform].apps(device)))).flat();

  const id = wanted.app ?? process.env.QUICKSAVE_APP;
  const found = choose(installed, id, projectIds(process.cwd()), fits);
  if (!found.length) {
    if (id) throw new Problem(`${id} is not installed on ${devices.map((device) => device.name).join(' or ')}`);
    throw new Problem(installed.length ? `Which app? Open it, or name it with --app:\n${options(installed)}` : `There is no app of yours on ${devices.map((device) => device.name).join(' or ')}`);
  }
  const apps = new Set(found.map((target) => target.app.id));
  if (apps.size > 1) throw new Problem(`Which app? Name it with --app:\n${options(found)}`);
  if (wanted.every) return installed.filter((target) => apps.has(target.app.id));
  if (found.length > 1) throw new Problem(`Which device? Name it with --device:\n${options(found)}`);
  return found;
}

/** @param {Target[]} installed @param {string | undefined} id @param {string[]} project ids from the source code nearby @param {(target: Target) => boolean} [fits] @returns {Target[]} */
export function choose(installed, id, project, fits = () => true) {
  const best = (/** @type {Target[]} */ group) => (group.length > 1 && group.some(fits) ? group.filter(fits) : group);
  if (id) return best(installed.filter((target) => target.app.id === id));
  const own = installed.filter((target) => project.includes(target.app.id));
  for (const group of [own.filter((target) => target.running), own, installed.filter((target) => target.running)]) if (group.length) return best(group);
  const left = best(installed);
  return new Set(left.map((target) => target.app.id)).size === 1 ? left : [];
}

/** --device ios means all of that kind. @param {string | undefined} device @returns {'ios' | 'android' | undefined} */
export const platformIn = (device) => (device === 'ios' || device === 'android' ? device : undefined);

/** @param {Device[]} devices @param {string} text */
function named(devices, text) {
  const same = devices.filter((device) => device.id === text || device.name.toLowerCase() === text.toLowerCase());
  const like = same.length ? same : devices.filter((device) => device.name.toLowerCase().includes(text.toLowerCase()));
  if (!like.length) throw new Problem(`"${text}" is not running. These are:\n${devices.map((device) => `  ${device.name}  ${device.os}  ${device.id}`).join('\n')}`);
  return like;
}

/** What to type for each of them. @param {Target[]} targets */
export function options(targets) {
  /** @param {Target} target */
  const line = ({ app, device }) => {
    const twins = targets.some((other) => other.device.id !== device.id && other.device.name === device.name);
    const name = twins ? device.id : /\s/.test(device.name) ? `"${device.name}"` : device.name;
    return `  --app ${app.id} --device ${name}${twins ? `  (${device.name}, ${device.os})` : ''}`;
  };
  return targets.slice(0, 12).map(line).join('\n') + (targets.length > 12 ? `\n  and ${targets.length - 12} more` : '');
}
