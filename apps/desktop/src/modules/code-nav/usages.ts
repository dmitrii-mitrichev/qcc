// Usages of the clicked word in the thread's files, found by the daemon's
// `thread.search` (ripgrep) and listed in their own tab (`UsagesTab.tsx`).

import type { SearchMatch } from "../../api/protocol.gen";
import { type LineSpan, type Word, utf16Offset } from "../../state/sourceText";
import type { SourceClick, SourceSession, SourceView } from "../../ui/registry";

export const USAGES_TAB = "usages";

/** The daemon's cap on matches per search. */
export const MAX_LIMIT = 5000;
export const FIRST_LIMIT = 500;

export type UsagesTabParams = {
  word: string;
  /** Listed first. */
  from?: string;
  /** Absent: true, as the daemon has it. */
  wholeWord?: boolean;
  /** Absent: true. */
  caseSensitive?: boolean;
  /** Absent: `FIRST_LIMIT`. */
  limit?: number;
};

export type UsageLine = {
  line: number;
  /** Perhaps cut around the match. */
  text: string;
  /** Characters cut off its start (`SearchMatch.text_start`). */
  textStart: number;
  /** UTF-16 offsets into `text`, in order. */
  spans: LineSpan[];
  /** The first match's 1-based column in the whole line, in characters. */
  column: number;
};

export type UsageFile = { path: string; count: number; lines: UsageLine[] };

/**
 * A match's span in `line_text` as UTF-16 offsets; its column counts characters from
 * the start of the whole line, of which `text_start` were cut off.
 */
export function matchSpan(match: SearchMatch): LineSpan {
  const skip = Math.max(0, match.column - 1 - (match.text_start ?? 0));
  const start = utf16Offset(match.line_text, skip);
  const end = start + utf16Offset(match.line_text.slice(start), match.length);
  return { start, end };
}

/**
 * Matches by file in the daemon's order, `current` first. Matches on one line share a
 * row only when the line was cut the same way for them (a long line is cut around each).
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

/** Null when `limit` is already the most there is. */
export function moreLimit(limit: number): number | null {
  return limit >= MAX_LIMIT ? null : Math.min(MAX_LIMIT, limit * 4);
}

export function usagesSummary(count: number, files: number, incomplete: boolean): string {
  const matches = `${count}${incomplete ? "+" : ""} ${count === 1 && !incomplete ? "match" : "matches"}`;
  return `${matches} in ${files} ${files === 1 ? "file" : "files"}`;
}

export function isUsagesKey(event: KeyboardEvent): boolean {
  return event.key === "F12" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
}

export type OpenUsages = (threadId: string, params: UsagesTabParams) => void;

/**
 * Asked before the occurrences session, so it sees Escape (which they take) and its
 * button stands before their count.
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
