// The places the word under a click stands in the document (a file, or the lines of
// one file's diff): marked, the one gone to
// stressed, and F3 / Enter (with Shift, backwards) to go from one to the next.

import { type Found, findWord } from "../../state/sourceText";
import type { SourceClick, SourceDecoration, SourceSession, SourceView } from "../../ui/registry";

/** The place to stay at when the places change: the first at or after `from`, else the last. */
export function nearest(found: readonly Found[], from: Found): number {
  const index = found.findIndex(
    (place) => place.line > from.line || (place.line === from.line && place.end > from.start),
  );
  return index < 0 ? found.length - 1 : index;
}

/** The index `step` places on from `index`, going round past either end. */
export function step(index: number, count: number, by: 1 | -1): number {
  return (index + by + count) % count;
}

export function occurrencesSession(view: SourceView): SourceSession {
  let word: string | null = null;
  let found: readonly Found[] = [];
  let current = 0;
  let decorations: readonly SourceDecoration[] = [];
  // Each word is looked for once per version of the file.
  let searched = new Map<string, Found[]>();

  const search = (text: string): Found[] => {
    let places = searched.get(text);
    if (!places) {
      places = findWord(view.document.lines, text, view.document.wordChars);
      searched.set(text, places);
    }
    return places;
  };

  const show = () => {
    decorations = found.map((place, index) => ({
      ...place,
      kind: index === current ? "occurrence-current" : "occurrence",
      ruler: true,
    }));
    view.changed();
  };

  const clear = (): boolean => {
    if (word === null) return false;
    word = null;
    found = [];
    current = 0;
    show();
    return true;
  };

  const go = (by: 1 | -1) => {
    current = step(current, found.length, by);
    show();
    view.reveal(found[current]!.line);
  };

  return {
    decorations: () => decorations,
    status: () => (word !== null && found.length > 0 ? `${current + 1}/${found.length}` : null),
    click({ position, word: clicked }: SourceClick) {
      if (!clicked) {
        clear();
        return;
      }
      word = clicked.text;
      found = search(word);
      const at = found.findIndex((place) => place.line === position.line && place.start === clicked.start);
      current = at < 0 ? 0 : at;
      show();
    },
    key(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey) return false;
      if (event.key === "Escape") return clear();
      if (word === null || found.length === 0) return false;
      if (event.key === "F3" || event.key === "Enter") {
        go(event.shiftKey ? -1 : 1);
        return true;
      }
      return false;
    },
    documentChanged() {
      searched = new Map();
      if (word === null) return;
      const before = found[current];
      found = search(word);
      if (found.length === 0) {
        clear();
        return;
      }
      current = before ? nearest(found, before) : 0;
      show();
    },
  };
}
