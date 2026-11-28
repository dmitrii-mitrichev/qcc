// The sessions of the registered source decorators for one viewer: attached while
// the viewer shows source, told when the file is read again, their decorations
// gathered by line for the lines drawn.

import { type RefObject, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";

import type { SourceClick, SourceDecoration, SourceDocument, SourceSession, SourceView } from "../../ui/registry";
import { useUi } from "../../ui/registry";

export type SourceDecorations = {
  /** By line number, in the order of the decorators. */
  byLine: ReadonlyMap<number, readonly SourceDecoration[]>;
  /** The lines with a tick on the scrollbar, each once, in order. */
  ruler: readonly number[];
  /** What the sessions have to say in the header. */
  status: readonly string[];
  click(click: SourceClick): void;
  /** Whether some session took the key. */
  key(event: KeyboardEvent): boolean;
};

export function useSourceSessions(
  document: SourceDocument | null,
  reveal: RefObject<((line: number) => void) | null>,
): SourceDecorations {
  const decorators = useUi((snapshot) => snapshot.sourceDecorators);
  const current = useRef(document);
  const [version, changed] = useReducer((count: number) => count + 1, 0);
  const [sessions, setSessions] = useState<readonly SourceSession[]>([]);
  const showing = document !== null;
  const thread = document?.thread.id;
  const path = document?.path;

  // The newest document is seen before the sessions are told, and sessions attached
  // later start from it.
  const lines = document?.lines;
  const told = useRef(lines);
  useLayoutEffect(() => {
    current.current = document;
    if (told.current === lines) return;
    told.current = lines;
    if (lines) for (const session of sessions) session.documentChanged?.();
  }, [document, lines, sessions]);

  useEffect(() => {
    const shown = current.current;
    if (!showing || !shown) return;
    const view: SourceView = {
      get document() {
        return current.current ?? shown;
      },
      reveal: (line) => reveal.current?.(line),
      changed,
    };
    const attached = decorators.filter((decorator) => decorator.when?.(shown) ?? true).map((decorator) => decorator.attach(view));
    setSessions(attached);
    return () => {
      for (const session of attached) session.dispose?.();
      setSessions([]);
    };
  }, [decorators, showing, thread, path, reveal]);

  return useMemo(() => {
    void version;
    const byLine = new Map<number, SourceDecoration[]>();
    const ruler = new Set<number>();
    const status: string[] = [];
    for (const session of sessions) {
      for (const decoration of session.decorations?.() ?? []) {
        const line = byLine.get(decoration.line);
        if (line) line.push(decoration);
        else byLine.set(decoration.line, [decoration]);
        if (decoration.ruler) ruler.add(decoration.line);
      }
      const said = session.status?.();
      if (said) status.push(said);
    }
    return {
      byLine,
      ruler: [...ruler].sort((a, b) => a - b),
      status,
      click: (click) => sessions.forEach((session) => session.click?.(click)),
      key: (event) => sessions.some((session) => session.key?.(event) ?? false),
    };
  }, [sessions, version]);
}
