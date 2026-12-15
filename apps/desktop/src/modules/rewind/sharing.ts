/** How many neighbouring threads the dialog names before folding the rest. */
export const SHOWN_SHARING = 3;

/** The first few of `items`, and how many more there are. */
export function foldSharing<T>(items: readonly T[], limit = SHOWN_SHARING): { shown: T[]; more: number } {
  return { shown: items.slice(0, limit), more: Math.max(0, items.length - limit) };
}
