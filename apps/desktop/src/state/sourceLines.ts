import type { DiffFile } from "./diff";

/** Where a line drawn stands in the file (see `SourceLine` in `ui/registry.ts`). */
export type LineOrigin = { change?: "add" | "del" | "context"; oldLine?: number; newLine?: number };

export type SourceLines = {
  lines: readonly string[];
  /** Line `n` is `origins[n - 1]`; null for a line that is not code. */
  origin(line: number): LineOrigin | null;
};

/** A final line end does not start another line. */
export function splitLines(text: string): string[] {
  const all = text.split("\n");
  if (all.length > 1 && all.at(-1) === "") all.pop();
  return all;
}

export function fileLines(lines: readonly string[]): SourceLines {
  return {
    lines,
    origin: (line) => (line >= 1 && line <= lines.length ? { newLine: line } : null),
  };
}

const ofDiff = new WeakMap<DiffFile, SourceLines>();

/**
 * Hunk headers and notes are lines without an origin: a word in a hunk header's context is not a
 * use. Kept per parsed file, so a diff read again unchanged keeps its lines.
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
