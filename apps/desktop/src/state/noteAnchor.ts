// Finding the passage a note quotes in the reply as it is drawn, so the note can be
// shown where it was left. The quote is what the selection read (`Selection.toString`),
// the reply is the text of its rendered nodes: the two agree on every visible character
// but not on whitespace (a selection across paragraphs or list items reads line breaks
// the nodes do not have, and the nodes keep the source's indentation and breaks). So
// they are compared without whitespace, which also makes a selection across bold,
// code or links match: formatting splits the text into nodes, never changes it.

/** A place in text split into pieces: the piece, and the offset in it. */
export type Spot = { piece: number; offset: number };

/** A quote found in the pieces: from `start` up to `end` (exclusive), as for a DOM range. */
export type Anchor = { start: Spot; end: Spot };

const SPACE = /\s/;

/** How many characters of `text` count when matching, that is, are not whitespace. */
export function visibleLength(text: string): number {
  let count = 0;
  for (const char of text) if (!SPACE.test(char)) count += char.length;
  return count;
}

function squeeze(text: string): string {
  return text.replace(/\s+/g, "");
}

/**
 * Where `quote` lies in `pieces` (the text of a reply's nodes, in order), whitespace
 * aside. When it occurs more than once, the occurrence that starts nearest `near` wins
 * (a count of the visible characters before the selection, as `visibleLength` counts
 * them); without it, the first. Null when it is not there, or says nothing.
 */
export function findQuote(pieces: readonly string[], quote: string, near?: number): Anchor | null {
  const wanted = squeeze(quote);
  if (wanted === "") return null;
  // The visible characters of all pieces, and where each one came from.
  let flat = "";
  const from: Spot[] = [];
  pieces.forEach((text, piece) => {
    for (let offset = 0; offset < text.length; offset++) {
      const char = text[offset]!;
      if (SPACE.test(char)) continue;
      flat += char;
      from.push({ piece, offset });
    }
  });
  let best = -1;
  for (let at = flat.indexOf(wanted); at !== -1; at = flat.indexOf(wanted, at + 1)) {
    if (best === -1 || (near !== undefined && Math.abs(at - near) < Math.abs(best - near))) best = at;
    if (near === undefined) break;
  }
  if (best === -1) return null;
  const last = from[best + wanted.length - 1]!;
  return { start: from[best]!, end: { piece: last.piece, offset: last.offset + 1 } };
}
