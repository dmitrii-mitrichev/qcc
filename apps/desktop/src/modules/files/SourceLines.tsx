import { useVirtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, type MouseEvent, type RefObject, memo, useEffect, useMemo, useRef, useState } from "react";

import { type Mark, pieces, wordAt } from "../../state/sourceText";
import type { SourceDecorationKind, SourceDocument } from "../../ui/registry";
import type { SourceDecorations } from "./sourceSessions";
import { type HighlightToken, TOKEN_CLASS, loadHighlighter } from "@/lib/highlighter";
import { cn } from "@/lib/utils";

/** Past this many lines a file is shown plain: highlighting it would stall the window. */
export const HIGHLIGHT_UP_TO = 5000;

/** The height of a line of code, fixed so the list of lines can be virtualized. */
const LINE_HEIGHT = 20;

/** The gutter of the line asked for: the line's tint over the page's color. */
const MARKED_GUTTER = {
  background:
    "linear-gradient(color-mix(in srgb, var(--brand) 15%, transparent), color-mix(in srgb, var(--brand) 15%, transparent)), var(--background)",
};

/** How each kind of decoration looks, from the theme's colors. */
const DECORATION_CLASSES: Record<SourceDecorationKind, string> = {
  occurrence: "rounded-[2px] bg-(--blue)/20",
  "occurrence-current": "rounded-[2px] bg-(--blue)/40 ring-1 ring-(--blue)",
};

/** Split text into the lines the viewer numbers: a final line end does not start another. */
export function splitLines(text: string): string[] {
  const all = text.split("\n");
  if (all.length > 1 && all.at(-1) === "") all.pop();
  return all;
}

function useTokens(lines: readonly string[], language: string | null): HighlightToken[][] | null {
  const wanted = lines.length > HIGHLIGHT_UP_TO ? null : language;
  const [loaded, setLoaded] = useState<{ language: string; highlighter: Highlighter } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let stale = false;
    loadHighlighter(wanted)
      .then((highlighter) => {
        if (!stale && highlighter) setLoaded({ language: wanted, highlighter });
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [wanted]);
  const highlighter = loaded && loaded.language === wanted ? loaded.highlighter : null;
  return useMemo(() => (highlighter ? highlighter.tokens(lines.join("\n")) : null), [highlighter, lines]);
}

type Highlighter = NonNullable<Awaited<ReturnType<typeof loadHighlighter>>>;

type CaretDocument = Document & {
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

/**
 * The column of a line's text a click at (x, y) puts the caret at, or null when the
 * click is past the end of the text (on the blank after it) or not over it.
 */
function caretColumn(code: HTMLElement, x: number, y: number): number | null {
  const doc = code.ownerDocument as CaretDocument;
  let node: Node | null = null;
  let offset = 0;
  if (doc.caretPositionFromPoint) {
    const position = doc.caretPositionFromPoint(x, y);
    if (position) ({ offsetNode: node, offset } = position);
  } else if (doc.caretRangeFromPoint) {
    const range = doc.caretRangeFromPoint(x, y);
    if (range) [node, offset] = [range.startContainer, range.startOffset];
  }
  if (!node || !code.contains(node)) return null;
  const whole = doc.createRange();
  whole.selectNodeContents(code);
  if (x > whole.getBoundingClientRect().right) return null;
  const before = doc.createRange();
  before.setStart(code, 0);
  before.setEnd(node, offset);
  return before.toString().length;
}

/** One line's code: its tokens as they are, or cut where its decorations start and end. */
const Code = memo(function Code({
  text,
  tokens,
  marks,
}: {
  text: string;
  tokens: readonly HighlightToken[] | undefined;
  marks: readonly Mark[] | undefined;
}) {
  if (!marks) {
    if (!tokens) return <>{text}</>;
    return tokens.map((token, index) => (
      <span key={index} style={token.style} className={TOKEN_CLASS}>
        {token.content}
      </span>
    ));
  }
  return pieces(tokens ?? [{ content: text }], marks).map((piece, index) => (
    <span key={index} style={piece.style} className={cn(piece.style && TOKEN_CLASS, ...piece.marks)}>
      {piece.text}
    </span>
  ));
});

/**
 * A document's lines, numbered, only those in view drawn; `line` is brought into
 * view and marked. Decorations stand over the text; a click on it and keys pressed
 * while it has focus go to the decorators' sessions.
 */
export function SourceLines({
  document,
  line,
  opened,
  decorations,
  reveal,
}: {
  document: SourceDocument;
  line?: number;
  opened: number;
  decorations: SourceDecorations;
  reveal: RefObject<((line: number) => void) | null>;
}) {
  const { lines, language, wordChars } = document;
  const tokens = useTokens(lines, language);
  const scroller = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 20,
  });
  const width = String(lines.length).length;
  // The lines stand absolutely, so the widest of them sets the width to scroll across.
  const widest = useMemo(() => lines.reduce((most, text) => Math.max(most, text.length), 0), [lines]);
  const target = line !== undefined ? Math.min(Math.max(line, 1), lines.length) : undefined;

  // Asked for again (`opened`) at the same line, it scrolls there again.
  useEffect(() => {
    if (target !== undefined) virtualizer.scrollToIndex(target - 1, { align: "center" });
  }, [target, opened, virtualizer]);

  useEffect(() => {
    reveal.current = (number) => {
      const element = scroller.current;
      if (!element) return;
      const top = (number - 1) * LINE_HEIGHT;
      const shown = top >= element.scrollTop && top + LINE_HEIGHT <= element.scrollTop + element.clientHeight;
      if (!shown) virtualizer.scrollToIndex(number - 1, { align: "center" });
    };
    return () => {
      reveal.current = null;
    };
  }, [reveal, virtualizer]);

  const marks = useMemo(() => {
    const byLine = new Map<number, Mark[]>();
    for (const [number, list] of decorations.byLine) {
      byLine.set(
        number,
        list.map((decoration) => ({
          start: decoration.start,
          end: decoration.end,
          className: DECORATION_CLASSES[decoration.kind],
        })),
      );
    }
    return byLine;
  }, [decorations.byLine]);

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // A click that ends a selection leaves it for copying.
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString() !== "") return;
    const target = event.target as Element;
    const row = target.closest<HTMLElement>("[data-line]");
    const number = row ? Number(row.dataset.line) : lines.length;
    const text = lines[number - 1] ?? "";
    const code = target.closest<HTMLElement>("[data-code]");
    const column = code ? caretColumn(code, event.clientX, event.clientY) : null;
    decorations.click({
      position: { line: number, column: column ?? text.length },
      word: column === null ? null : wordAt(text, column, wordChars),
      event: event.nativeEvent,
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (decorations.key(event.nativeEvent)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  return (
    <div className="relative flex min-h-0 flex-1">
      <div
        ref={scroller}
        tabIndex={0}
        onClick={onClick}
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-auto font-[family-name:var(--mono)] text-[12.5px] outline-none"
      >
        <div className="relative min-w-full" style={{ height: virtualizer.getTotalSize(), width: `${widest + width + 9}ch` }}>
          {virtualizer.getVirtualItems().map((item) => {
            const number = item.index + 1;
            return (
              <div
                key={item.key}
                data-line={number}
                className={`absolute left-0 flex w-full whitespace-pre ${number === target ? "bg-(--brand)/15" : ""}`}
                style={{ top: item.start, height: LINE_HEIGHT, lineHeight: `${LINE_HEIGHT}px` }}
              >
                <span
                  className="sticky left-0 flex-none bg-background pr-3 pl-3 text-right text-muted-foreground/70 select-none"
                  // Opaque over the code scrolled under it, and as marked as the rest of its line.
                  style={{ width: `${width + 3}ch`, ...(number === target ? MARKED_GUTTER : {}) }}
                >
                  {number}
                </span>
                <span data-code="" className="pr-6">
                  <Code text={lines[item.index]!} tokens={tokens?.[item.index]} marks={marks.get(number)} />
                </span>
              </div>
            );
          })}
        </div>
      </div>
      {decorations.ruler.length > 0 && <Ruler lines={decorations.ruler} count={lines.length} />}
    </div>
  );
}

/** Ticks over the scrollbar's track where the decorated lines are; nearby lines share one. */
function Ruler({ lines, count }: { lines: readonly number[]; count: number }) {
  const ticks = useMemo(() => {
    const seen = new Set<number>();
    for (const line of lines) seen.add(Math.round(((line - 0.5) / count) * 400));
    return [...seen];
  }, [lines, count]);
  return (
    <div className="pointer-events-none absolute top-0 right-0 bottom-0 w-1.5" aria-hidden>
      {ticks.map((tick) => (
        <div key={tick} className="absolute right-0 h-0.5 w-full bg-(--blue)/80" style={{ top: `${tick / 4}%` }} />
      ))}
    </div>
  );
}
