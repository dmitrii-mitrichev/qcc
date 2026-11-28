// The lines a view of code hands to source decorators: a file's own, or those of one
// file's diff as drawn, each with where it stands in the file's versions.

import type { DiffFile } from "./diff";

/** Where a line drawn stands in the file (see `SourceLine` in `ui/registry.ts`). */
export type LineOrigin = { change?: "add" | "del" | "context"; oldLine?: number; newLine?: number };

export type SourceLines = {
  lines: readonly string[];
  /** Line `n` is `origins[n - 1]`; null for a line that is not code. */
  origin(line: number): LineOrigin | null;
};

/** Split text into the lines a viewer numbers: a final line end does not start another. */
export function splitLines(text: string): string[] {
  const all = text.split("\n");
  if (all.length > 1 && all.at(-1) === "") all.pop();
  return all;
}

/** A file's own lines: line `n` is line `n` of the file as it is now. */
export function fileLines(lines: readonly string[]): SourceLines {
  return {
    lines,
    origin: (line) => (line >= 1 && line <= lines.length ? { newLine: line } : null),
  };
}

const ofDiff = new WeakMap<DiffFile, SourceLines>();

/**
 * A file's diff as lines, one for each line drawn (`file.lines`, in order), so line
 * `n` is `file.lines[n - 1]`. Hunk headers and notes are empty lines without an
 * origin: they are not code, and a word in a hunk header's context is not a use.
 * Kept per parsed file, so a diff read again unchanged keeps its lines.
 */
export function diffLines(file: DiffFile): SourceLines {
  let source = ofDiff.get(file);
  if (!source) {
    const lines = file.lines.map((line) => (line.kind === "hunk" || line.kind === "note" ? "" : line.text));
    source = {
      lines,
      origin(at) {
        const line = file.lines[at - 1];
        if (!line || line.kind === "hunk" || line.kind === "note") return null;
        return {
          change: line.kind,
          ...(line.oldNo !== undefined ? { oldLine: line.oldNo } : {}),
          ...(line.newNo !== undefined ? { newLine: line.newNo } : {}),
        };
      },
    };
    ofDiff.set(file, source);
  }
  return source;
}
