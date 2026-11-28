// Where the user is in a file shown, for going back to it: see `filePosition`.

import { codePoints } from "../../state/sourceText";
import type { FileTabParams } from "./FileViewer";

/**
 * The file's tab parameters at the spot the user is at: the last click since the tab
 * was asked for (`click`, a UTF-16 column; the word there is marked again on the way
 * back), else the line asked for while it is in view, else the middle line in view
 * (`visible`, null when no lines are drawn: the file as it was asked for).
 */
export function filePosition(
  params: FileTabParams,
  lines: readonly string[],
  click: { line: number; column: number } | null,
  visible: { first: number; last: number } | null,
): FileTabParams {
  if (click) {
    const text = lines[click.line - 1] ?? "";
    return { path: params.path, line: click.line, column: codePoints(text, click.column) + 1 };
  }
  if (!visible) return params;
  if (params.line !== undefined && params.line >= visible.first && params.line <= visible.last) return params;
  return { path: params.path, line: Math.round((visible.first + visible.last) / 2) };
}
