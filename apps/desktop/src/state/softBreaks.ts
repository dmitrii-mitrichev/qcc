// Where a path, key or URL in a table cell may wrap. The cell keeps `overflow-wrap: anywhere`
// off, so that its column is never narrower than these pieces: the longest piece is what sets
// the column's minimum width.

const SEPARATOR = /[/\\._\-:=,&?#@+]/;

/** A hash or a key with no separators still wraps, as pieces this long. */
export const MAX_PIECE = 20;

/**
 * `text` cut after each separator (`/`, `.`, `_`, …) that has more text after it, so a line
 * can end at a boundary of the name instead of mid-word; a piece longer than `MAX_PIECE` is
 * cut into pieces of that length.
 */
export function softBreakParts(text: string): string[] {
  const parts: string[] = [];
  let from = 0;
  const cut = (to: number) => {
    for (; to - from > MAX_PIECE; from += MAX_PIECE) parts.push(text.slice(from, from + MAX_PIECE));
    parts.push(text.slice(from, to));
    from = to;
  };
  for (let index = 0; index < text.length - 1; index++) {
    if (SEPARATOR.test(text.charAt(index)) && !SEPARATOR.test(text.charAt(index + 1))) cut(index + 1);
  }
  cut(text.length);
  return parts;
}
