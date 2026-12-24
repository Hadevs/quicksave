/**
 * Ctrl+C, a closed terminal, a kill: what has to happen before quicksave ends.
 * A save is dropped: the app goes on, and the half copy is removed. A load is finished, because
 * an app with half of its data is worse than a moment of waiting.
 */

/** @type {Set<() => unknown>} */ const cleanups = new Set();
let busy = 0;
let ending = false;

/** Whether quicksave is on its way out, and errors of what was cut off mean nothing. */
export const isEnding = () => ending;

/** @param {() => unknown} work what to do if quicksave is interrupted @returns {() => void} call it when there is nothing to do any more */
export function onInterrupt(work) {
  cleanups.add(work);
  return () => void cleanups.delete(work);
}

/** Work that is not to be interrupted. @template T @param {() => Promise<T>} work @returns {Promise<T>} */
export async function finish(work) {
  busy++;
  try {
    return await work();
  } finally {
    busy--;
  }
}

export function watchSignals() {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, async () => {
      if (busy || ending) return;
      ending = true;
      // The newest first: the programs that are at work end before their folder is removed.
      for (const work of [...cleanups].reverse()) await Promise.resolve().then(work).catch(() => {});
      process.exit(130);
    });
  }
}
