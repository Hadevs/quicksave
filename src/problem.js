/** Something the user can fix. Shown as text, without a stack trace. */
export class Problem extends Error {}

/** The state an app had is not in the app any more, and not in the undo slot either. Its copy has to stay on the disk. */
export class Lost extends Problem {}

/** @param {unknown} error */
export const messageOf = (error) => (error instanceof Error ? error.message : String(error));
