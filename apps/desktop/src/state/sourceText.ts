// Words of source text and the pieces a line is drawn in. Pure, so the file viewer
// and the modules that decorate it agree on what a word is without a DOM.

/** A span of one line: `start` and `end` are UTF-16 offsets into it, `end` excluded. */
export type LineSpan = { start: number; end: number };

/** A word of a line and where it stands. */
export type Word = LineSpan & { text: string };

/** A word found in a text: its line counts from 1, like the line numbers shown. */
export type Found = LineSpan & { line: number };

/**
 * What counts as a word in a language: letters (any script, with their combining
 * marks), digits and `_` everywhere; `$` where it is part of a name (JavaScript,
 * where `$el` is one name, and PHP, where `$name` is the variable); `-` where names
 * are hyphenated (CSS properties and classes, Lisps, Nix). In shells `$HOME` is a
 * use of `HOME`, so `$` is left out there.
 */
export type WordChars = { test(char: string): boolean };

const BASE = "\\p{L}\\p{M}\\p{N}_";
const DOLLAR = new Set(["javascript", "typescript", "jsx", "tsx", "vue", "svelte", "php"]);
const HYPHEN = new Set(["css", "scss", "less", "nix", "clojure", "lisp", "scheme", "elisp", "html", "xml"]);

const cache = new Map<string, RegExp>();

export function wordChars(language: string | null): WordChars {
  const extra = (language && DOLLAR.has(language) ? "$" : "") + (language && HYPHEN.has(language) ? "\\-" : "");
  let pattern = cache.get(extra);
  if (!pattern) {
    pattern = new RegExp(`^[${BASE}${extra}]$`, "u");
    cache.set(extra, pattern);
  }
  return pattern;
}

/** The code point that starts at `index`, whole even when it is a surrogate pair. */
function charAt(text: string, index: number): string {
  const point = text.codePointAt(index);
  return point === undefined ? "" : String.fromCodePoint(point);
}

/** The code point that ends just before `index`. */
function charBefore(text: string, index: number): string {
  if (index <= 0) return "";
  if (index >= 2 && isLow(text.charCodeAt(index - 1)) && isHigh(text.charCodeAt(index - 2))) {
    return text.slice(index - 2, index);
  }
  return text[index - 1]!;
}

const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/**
 * The word at a caret `column` of a line, or null on space or punctuation. A caret
 * stands between characters, so the word just before it counts too: a click on the
 * right half of a word's last letter puts the caret after the word.
 */
export function wordAt(line: string, column: number, chars: WordChars): Word | null {
  let at = Math.max(0, Math.min(column, line.length));
  // Not inside a pair of surrogates: that is one character.
  if (at > 0 && isLow(line.charCodeAt(at)) && isHigh(line.charCodeAt(at - 1))) at--;
  let start = at;
  let end = at;
  while (end < line.length) {
    const char = charAt(line, end);
    if (!chars.test(char)) break;
    end += char.length;
  }
  while (start > 0) {
    const char = charBefore(line, start);
    if (!chars.test(char)) break;
    start -= char.length;
  }
  return start === end ? null : { text: line.slice(start, end), start, end };
}

/**
 * Every place `word` stands in `lines` as a whole word (nothing that is a word
 * character right before or after it), case kept, in order.
 */
export function findWord(lines: readonly string[], word: string, chars: WordChars): Found[] {
  const found: Found[] = [];
  if (!word) return found;
  lines.forEach((text, index) => {
    let from = 0;
    for (;;) {
      const start = text.indexOf(word, from);
      if (start < 0) break;
      const end = start + word.length;
      if (!chars.test(charBefore(text, start)) && !chars.test(charAt(text, end))) {
        found.push({ line: index + 1, start, end });
        from = end;
      } else {
        from = start + 1;
      }
    }
  });
  return found;
}

/** A span of a line to mark, with the classes it is drawn with. */
export type Mark = LineSpan & { className: string };

/** A piece of a line as drawn: its text, a token's style if any, the marks over it. */
export type Piece<S> = { text: string; style: S | undefined; marks: string[] };

/**
 * Cut a line's tokens (shiki's, or the whole line as one) at the edges of the marks,
 * so a mark can stand over part of a token or over several. Marks may overlap: a
 * piece carries every mark over it, in the order given. Empty pieces are dropped.
 */
export function pieces<S>(tokens: readonly { content: string; style?: S }[], marks: readonly Mark[]): Piece<S>[] {
  const out: Piece<S>[] = [];
  const edges = new Set<number>();
  for (const mark of marks) {
    if (mark.end > mark.start) {
      edges.add(mark.start);
      edges.add(mark.end);
    }
  }
  const cuts = [...edges].sort((a, b) => a - b);
  let offset = 0;
  for (const token of tokens) {
    const end = offset + token.content.length;
    let from = offset;
    const points = [...cuts.filter((cut) => cut > offset && cut < end), end];
    for (const to of points) {
      if (to > from) {
        out.push({
          text: token.content.slice(from - offset, to - offset),
          style: token.style,
          marks: marks.filter((mark) => mark.start <= from && mark.end >= to && mark.end > mark.start).map((mark) => mark.className),
        });
      }
      from = to;
    }
    offset = end;
  }
  return out;
}

/**
 * The UTF-16 offset into `text` of its `points`-th code point (a column counted in
 * characters, as ripgrep and editors count, from 0), at most the text's length.
 */
export function utf16Offset(text: string, points: number): number {
  let offset = 0;
  for (let count = 0; count < points && offset < text.length; count++) {
    offset += (text.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1;
  }
  return offset;
}

/** How many code points (characters, as a column counts them from 0) stand before UTF-16 `offset` of `text`. */
export function codePoints(text: string, offset: number): number {
  return [...text.slice(0, offset)].length;
}
