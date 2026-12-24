import { open } from 'node:fs/promises';

const FAT = 0xcafebabe;
const MACHO_64 = 0xfeedfacf;
const SEGMENT_64 = 0x19;
const HEADER = 32;

/**
 * The entitlements of a simulator build. Xcode does not sign them there, it puts them as text
 * into a section of the program: __TEXT,__entitlements. Null when the app was built without them.
 * @param {string} path @returns {Promise<string | null>}
 */
export async function entitlementsOf(path) {
  const file = await open(path, 'r');
  try {
    const read = async (/** @type {number} */ from, /** @type {number} */ size) => {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(size), 0, size, from);
      return buffer.subarray(0, bytesRead);
    };
    const start = await firstSlice(read);
    const header = await read(start, HEADER);
    if (header.length < HEADER || header.readUInt32LE(0) !== MACHO_64) return null;
    const commands = await read(start + HEADER, header.readUInt32LE(20));
    for (let at = 0, left = header.readUInt32LE(16); left > 0 && at + 8 <= commands.length; left--) {
      const size = commands.readUInt32LE(at + 4);
      if (size < 8) return null;
      if (commands.readUInt32LE(at) === SEGMENT_64) {
        const sections = commands.readUInt32LE(at + 64);
        for (let i = 0, section = at + 72; i < sections && section + 80 <= commands.length; i++, section += 80) {
          if (name(commands, section) !== '__entitlements') continue;
          const text = await read(start + commands.readUInt32LE(section + 48), Number(commands.readBigUInt64LE(section + 40)));
          return text.toString().replace(/\0+$/, '');
        }
      }
      at += size;
    }
    return null;
  } finally {
    await file.close();
  }
}

/** Where the program starts: a file for several processors holds one program for each, all with the same entitlements. @param {(from: number, size: number) => Promise<Buffer>} read */
async function firstSlice(read) {
  const fat = await read(0, 28);
  return fat.length === 28 && fat.readUInt32BE(0) === FAT ? fat.readUInt32BE(16) : 0;
}

/** @param {Buffer} commands @param {number} at */
const name = (commands, at) => commands.toString('latin1', at, at + 16).replace(/\0+$/, '');

/** The keychain groups the app may use. @param {string} entitlements */
export function keychainGroups(entitlements) {
  const groups = new Set([
    ...strings(entitlements, 'keychain-access-groups'),
    ...strings(entitlements, 'application-identifier'),
    ...strings(entitlements, 'com.apple.security.application-groups'),
  ]);
  return [...groups];
}

/** @param {string} xml @param {string} key */
function strings(xml, key) {
  const value = new RegExp(`<key>${key.replaceAll('.', '\\.')}</key>\\s*(<array>[\\s\\S]*?</array>|<string>[^<]*</string>)`).exec(xml);
  return value ? [...value[1].matchAll(/<string>([^<]*)<\/string>/g)].map((match) => match[1]) : [];
}
