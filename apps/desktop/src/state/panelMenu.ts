// The letters that open sections of the side panel while its "+" menu is open, or while it has
// no tab.

export type Lettered = { id: string; title: string; letter?: string };

/** Those that name a letter get it, the first of several; the rest the first letter of the title if it is free. */
export function menuLetters(entries: readonly Lettered[]): ReadonlyMap<string, string> {
  const letters = new Map<string, string>();
  const taken = new Set<string>();
  const give = (id: string, letter: string | undefined) => {
    if (!letter || taken.has(letter)) return;
    taken.add(letter);
    letters.set(id, letter);
  };
  for (const { id, letter } of entries) give(id, letter);
  for (const { id, title, letter } of entries) if (!letter) give(id, /^[a-z]/i.exec(title.trim())?.[0].toUpperCase());
  return letters;
}

type Pressed = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey">;

/** Where the layout types no Latin letters, the one printed on the key. */
export function pressedLetter({ key, code, ctrlKey, metaKey, altKey }: Pressed): string | null {
  if (ctrlKey || metaKey || altKey) return null;
  if (/^[a-z]$/i.test(key)) return key.toUpperCase();
  return /^\p{L}$/u.test(key) ? (/^Key([A-Z])$/.exec(code)?.[1] ?? null) : null;
}
