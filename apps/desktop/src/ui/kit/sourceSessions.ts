// One set of sessions per document drawn (a file, each file of a diff). Clicks go to the
// document clicked; keys to the one clicked last.

import { useLayoutEffect, useMemo, useReducer, useState } from "react";

import {
  type SourceClick,
  type SourceDecoration,
  type SourceDecorator,
  type SourceDocument,
  type SourceHover,
  type SourceSession,
  type SourceStatus,
  type SourceView,
  useUi,
} from "../registry";

type Entry = { document: SourceDocument; sessions: SourceSession[] };

export type Reveal = (id: string, line: number) => void;

const NONE: readonly SourceDecoration[] = [];

export class SourceSessions {
  private entries = new Map<string, Entry>();
  private decorators: readonly SourceDecorator[] = [];
  private active: string | null = null;
  private hovered: string | null = null;
  reveal: Reveal | null = null;
  /** Set by the view: the first and last lines of a document in view, if it is drawn. */
  visible: ((id: string) => { first: number; last: number } | null) | null = null;
  /** To tell a click since some moment. */
  clicks = 0;
  /** Where the user is in the view. */
  lastClick: { id: string; line: number; column: number } | null = null;

  /** `changed` is called when some session's decorations or status changed. */
  constructor(private changed: () => void) {}

  /** Attach the new documents, tell those whose lines changed, drop the gone. A change of decorators starts over. */
  sync(decorators: readonly SourceDecorator[], documents: readonly SourceDocument[]): void {
    let dropped = false;
    const same =
      decorators.length === this.decorators.length && decorators.every((decorator, at) => decorator === this.decorators[at]);
    if (!same) {
      dropped = this.entries.size > 0;
      this.dispose();
      this.decorators = decorators;
    }
    const seen = new Set<string>();
    for (const document of documents) {
      seen.add(document.id);
      const entry = this.entries.get(document.id);
      if (!entry) {
        this.attach(document);
        continue;
      }
      const before = entry.document;
      entry.document = document;
      if (before.lines !== document.lines) for (const session of entry.sessions) session.documentChanged?.();
    }
    for (const [id, entry] of this.entries) {
      if (seen.has(id)) continue;
      for (const session of entry.sessions) session.dispose?.();
      this.entries.delete(id);
      if (this.active === id) this.active = null;
      if (this.hovered === id) this.hovered = null;
      dropped = true;
    }
    if (dropped) this.changed();
  }

  private attach(document: SourceDocument) {
    const entry: Entry = { document, sessions: [] };
    const view: SourceView = {
      get document() {
        return entry.document;
      },
      reveal: (line) => this.reveal?.(entry.document.id, line),
      changed: () => this.changed(),
    };
    entry.sessions = this.decorators
      .filter((decorator) => decorator.when?.(document) ?? true)
      .map((decorator) => decorator.attach(view));
    this.entries.set(document.id, entry);
  }

  document(id: string): SourceDocument | undefined {
    return this.entries.get(id)?.document;
  }

  decorations(id: string): readonly SourceDecoration[] {
    const sessions = this.entries.get(id)?.sessions ?? [];
    if (sessions.length === 1) return sessions[0]!.decorations?.() ?? NONE;
    return sessions.flatMap((session) => session.decorations?.() ?? NONE);
  }

  status(id: string): SourceStatus[] {
    const said: SourceStatus[] = [];
    for (const session of this.entries.get(id)?.sessions ?? []) {
      const status = session.status?.();
      if (status) said.push(status);
    }
    return said;
  }

  /** The document clicked becomes the one keys go to. */
  click(id: string, click: SourceClick): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.active = id;
    this.clicks++;
    this.lastClick = { id, line: click.position.line, column: click.position.column };
    for (const session of entry.sessions) session.click?.(click);
  }

  /** `null`: the mouse is no longer over text with Ctrl (Cmd) held; the document it was over hears that. */
  hover(id: string | null, hover: SourceHover | null): void {
    if (this.hovered !== null && this.hovered !== id) {
      for (const session of this.entries.get(this.hovered)?.sessions ?? []) session.hover?.(null);
    }
    this.hovered = id;
    if (id === null) return;
    for (const session of this.entries.get(id)?.sessions ?? []) session.hover?.(hover);
  }

  get hovering(): boolean {
    return this.hovered !== null;
  }

  key(event: KeyboardEvent): boolean {
    const entry = this.active === null ? undefined : this.entries.get(this.active);
    return entry?.sessions.some((session) => session.key?.(event) ?? false) ?? false;
  }

  dispose(): void {
    for (const entry of this.entries.values()) for (const session of entry.sessions) session.dispose?.();
    this.entries.clear();
    this.active = null;
    this.hovered = null;
  }
}

/** A new object whenever some decoration or status changes, so views can memo on it. */
export type SourceSurface = {
  sessions: SourceSessions;
  byLine(id: string): ReadonlyMap<number, readonly SourceDecoration[]>;
  status(id: string): readonly SourceStatus[];
};

const EMPTY = new Map<number, readonly SourceDecoration[]>();

/** Memoize `documents`: a new array is a new set to compare. Sessions live as long as the view. */
export function useSourceSurface(documents: readonly SourceDocument[]): SourceSurface {
  const decorators = useUi((snapshot) => snapshot.sourceDecorators);
  const [version, bump] = useReducer((count: number) => count + 1, 0);
  const [sessions] = useState(() => new SourceSessions(bump));

  useLayoutEffect(() => {
    sessions.sync(decorators, documents);
  }, [sessions, decorators, documents]);
  useLayoutEffect(
    () => () => {
      // Taken down whole: a remount (as strict mode does) syncs again from nothing.
      sessions.dispose();
      sessions.sync([], []);
    },
    [sessions],
  );

  return useMemo(() => {
    void version;
    const cache = new Map<string, ReadonlyMap<number, readonly SourceDecoration[]>>();
    return {
      sessions,
      byLine(id) {
        let byLine = cache.get(id);
        if (!byLine) {
          const all = sessions.decorations(id);
          if (all.length === 0) byLine = EMPTY;
          else {
            const map = new Map<number, SourceDecoration[]>();
            for (const decoration of all) {
              const line = map.get(decoration.line);
              if (line) line.push(decoration);
              else map.set(decoration.line, [decoration]);
            }
            byLine = map;
          }
          cache.set(id, byLine);
        }
        return byLine;
      },
      status: (id) => sessions.status(id),
    };
  }, [sessions, version]);
}
