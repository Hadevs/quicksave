import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The app ids that the project in this folder builds. Good enough to choose between installed apps,
 * so what cannot be read (variables, scripts) is left out.
 * @param {string} root @returns {string[]}
 */
export function projectIds(root) {
  /** @type {Set<string>} */ const ids = new Set();
  const read = (/** @type {string} */ path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return '';
    }
  };
  /** @param {string} text @param {RegExp} pattern */
  const collect = (text, pattern) => {
    for (const [, id] of text.matchAll(pattern)) if (/^[A-Za-z0-9][\w.-]*\.[\w.-]+$/.test(id)) ids.add(id);
  };
  for (const folder of [root, join(root, 'ios')]) {
    if (!existsSync(folder)) continue;
    for (const entry of readdirSync(folder)) {
      if (entry.endsWith('.xcodeproj')) collect(read(join(folder, entry, 'project.pbxproj')), /PRODUCT_BUNDLE_IDENTIFIER = "?([^";]+)"?;/g);
      if (/^project\.ya?ml$/.test(entry)) collect(read(join(folder, entry)), /PRODUCT_BUNDLE_IDENTIFIER:\s*"?([^"\s]+)/g);
    }
  }
  for (const folder of [root, join(root, 'app'), join(root, 'android', 'app')])
    for (const name of ['build.gradle', 'build.gradle.kts']) collect(read(join(folder, name)), /applicationId\s*=?\s*["']([^"']+)["']/g);
  collect(read(join(root, 'app.json')), /"(?:bundleIdentifier|package)"\s*:\s*"([^"]+)"/g);
  return [...ids];
}
