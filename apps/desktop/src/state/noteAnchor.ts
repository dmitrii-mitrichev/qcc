// A note's quote is what the selection read (`Selection.toString`); the reply is the text of its
// rendered nodes. They agree on visible characters but not on whitespace (a selection reads line
// breaks between blocks the nodes lack; the nodes keep the source's indentation), so both are
// compared without whitespace. That also matches a selection across bold, code or links.

export type Spot = { piece: number; offset: number };

/** `end` is exclusive, as for a DOM range. */
export type Anchor = { start: Spot; end: Spot };

const SPACE = /\s/;

export function visibleLength(text: string): number {
  let count = 0;
  for (const char of text) if (!SPACE.test(char)) count += char.length;
  return count;
}

function squeeze(text: string): string {
  return text.replace(/\s+/g, "");
}

/**
 * `pieces` are the text of a reply's nodes, in order. Of several occurrences, the one starting
 * nearest `near` (visible characters before the selection) wins; without it, the first.
 */
export function findQuote(pieces: readonly string[], quote: string, near?: number): Anchor | null {
  const wanted = squeeze(quote);
  if (wanted === "") return null;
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
