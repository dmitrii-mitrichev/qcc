// Usages: every place the clicked word stands in the thread's files, found by the
// daemon (`thread.search`, as ripgrep finds text), listed in a tab of their own. The
// session here offers that list for the word clicked last (Shift+F12, or the
// button in the header); the tab is `UsagesTab.tsx`.

import type { SearchMatch } from "../../api/protocol.gen";
import { type LineSpan, type Word, utf16Offset } from "../../state/sourceText";
import type { SourceClick, SourceSession, SourceView } from "../../ui/registry";

/** The kind of tab the usages of a word are listed in. */
export const USAGES_TAB = "usages";

/** The most matches the daemon gives for one search. */
export const MAX_LIMIT = 5000;
/** How many matches a search asks for first. */
export const FIRST_LIMIT = 500;

export type UsagesTabParams = {
  word: string;
  /** The file the word was clicked in: listed first. */
  from?: string;
  /** Absent: true, as the daemon has it. */
  wholeWord?: boolean;
  /** Absent: true. */
  caseSensitive?: boolean;
  /** Absent: `FIRST_LIMIT`. */
  limit?: number;
};

/** One line of a file that has the word, as the search gave it. */
export type UsageLine = {
  line: number;
  /** The line, perhaps cut around the match. */
  text: string;
  /** How many characters were cut off its start (`SearchMatch.text_start`). */
  textStart: number;
  /** Where each match stands in `text`, UTF-16, in order. */
  spans: LineSpan[];
  /** The first match's column in the whole line, from 1, in characters: where to open the file. */
  column: number;
};

/** The matches of one file. */
export type UsageFile = { path: string; count: number; lines: UsageLine[] };

/**
 * Where a match stands in its `line_text`, as UTF-16 offsets (what strings and the
 * views count in): its column counts characters from the start of the whole line,
 * of which `text_start` were cut off.
 */
export function matchSpan(match: SearchMatch): LineSpan {
  const skip = Math.max(0, match.column - 1 - (match.text_start ?? 0));
  const start = utf16Offset(match.line_text, skip);
  const end = start + utf16Offset(match.line_text.slice(start), match.length);
  return { start, end };
}

/**
 * The matches by file, in the daemon's order but with `current` (the file the word
 * was clicked in) first; matches on one line share a row, when the line was cut
 * the same way for them (a long line is cut around each match on its own).
 */
export function groupUsages(matches: readonly SearchMatch[], current?: string): UsageFile[] {
  const files = new Map<string, UsageFile>();
  for (const match of matches) {
    let file = files.get(match.path);
    if (!file) {
      file = { path: match.path, count: 0, lines: [] };
      files.set(match.path, file);
    }
    file.count++;
    const last = file.lines[file.lines.length - 1];
    const span = matchSpan(match);
    const textStart = match.text_start ?? 0;
    if (last && last.line === match.line && last.textStart === textStart && last.text === match.line_text) {
      last.spans.push(span);
    } else {
      file.lines.push({ line: match.line, text: match.line_text, textStart, spans: [span], column: match.column });
    }
  }
  const list = [...files.values()];
  const at = current === undefined ? -1 : list.findIndex((file) => file.path === current);
  if (at > 0) list.unshift(...list.splice(at, 1));
  return list;
}

/** The limit to ask for to see more than `limit` matches; null when it is the most there is. */
export function moreLimit(limit: number): number | null {
  return limit >= MAX_LIMIT ? null : Math.min(MAX_LIMIT, limit * 4);
}

/** `3 matches in 2 files`; `500+` when the search stopped early. */
export function usagesSummary(count: number, files: number, incomplete: boolean): string {
  const matches = `${count}${incomplete ? "+" : ""} ${count === 1 && !incomplete ? "match" : "matches"}`;
  return `${matches} in ${files} ${files === 1 ? "file" : "files"}`;
}

/** Whether a key asks for the usages of the word clicked: Shift+F12. */
export function isUsagesKey(event: KeyboardEvent): boolean {
  return event.key === "F12" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
}

/** Opens the usages tab of a thread. */
export type OpenUsages = (threadId: string, params: UsagesTabParams) => void;

/**
 * For each document: the word clicked last, and the way to its usages — a button in
 * the header and Shift+F12 while the view has focus. It is asked before the
 * occurrences, so it sees Escape, which they take, and its button stands before
 * their count.
 */
export function usagesSession(view: SourceView, open: OpenUsages): SourceSession {
  let word: Word | null = null;

  const show = () => {
    if (!word) return;
    const { thread, path } = view.document;
    open(thread.id, { word: word.text, from: path });
  };

  return {
    status: () =>
      word && {
        text: "Usages",
        title: `Where “${word.text}” stands in the thread's files (Shift+F12)`,
        run: show,
      },
    click({ word: clicked }: SourceClick) {
      if (word?.text === clicked?.text) return;
      word = clicked;
      view.changed();
    },
    key(event: KeyboardEvent) {
      if (event.key === "Escape" && word) {
        // Not taken: the occurrences (asked after this session) clear on it too.
        word = null;
        view.changed();
        return false;
      }
      if (!word || !isUsagesKey(event)) return false;
      show();
      return true;
    },
  };
}
