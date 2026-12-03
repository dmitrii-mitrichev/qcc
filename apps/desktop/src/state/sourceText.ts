// Pure, so the file viewer and the modules that decorate it agree on what a word is
// without a DOM.

/** UTF-16 offsets into one line, `end` excluded. */
export type LineSpan = { start: number; end: number };

export type Word = LineSpan & { text: string };

/** `line` counts from 1, like the line numbers shown. */
export type Found = LineSpan & { line: number };

/**
 * `$` is a word character where it is part of a name (JavaScript `$el`, PHP `$name`) but
 * not in shells, where `$HOME` is a use of `HOME`; `-` only where names are hyphenated.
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

function charAt(text: string, index: number): string {
  const point = text.codePointAt(index);
  return point === undefined ? "" : String.fromCodePoint(point);
}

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
 * The word just before the caret counts too: a click on the right half of a word's last
 * letter puts the caret after the word.
 */
export function wordAt(line: string, column: number, chars: WordChars): Word | null {
  let at = Math.max(0, Math.min(column, line.length));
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

export type Mark = LineSpan & { className: string };

export type Piece<S> = { text: string; style: S | undefined; marks: string[] };

/** Marks may overlap: a piece carries every mark over it, in the order given. */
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

/** `points` is a column in code points, as ripgrep and editors count it. */
export function utf16Offset(text: string, points: number): number {
  let offset = 0;
  for (let count = 0; count < points && offset < text.length; count++) {
    offset += (text.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1;
  }
  return offset;
}

export function codePoints(text: string, offset: number): number {
  return [...text.slice(0, offset)].length;
}
