import { describe, expect, it } from "vitest";

import { parseDiff } from "../../state/diff";
import { diffLines, fileLines } from "../../state/sourceLines";
import { wordChars, wordAt } from "../../state/sourceText";
import type { SourceDocument, SourceSession, SourceView } from "../../ui/registry";
import { nearest, occurrencesSession, step } from "./occurrences";

function viewOf(lines: string[], document?: Partial<SourceDocument>) {
  const reveals: number[] = [];
  const view = {
    document: {
      id: "a.rs",
      view: "file",
      path: "a.rs",
      language: null,
      wordChars: wordChars(null),
      ...fileLines(lines),
      ...document,
    } as SourceDocument,
    reveal: (line: number) => reveals.push(line),
    changed: () => {},
  } satisfies SourceView;
  return { view, reveals };
}

function click(session: SourceSession, view: SourceView, line: number, column: number) {
  const text = view.document.lines[line - 1]!;
  session.click!({
    document: view.document,
    origin: view.document.origin(line),
    position: { line, column },
    word: wordAt(text, column, view.document.wordChars),
    event: {} as MouseEvent,
  });
}

const key = (name: string, shiftKey = false) => ({ key: name, shiftKey }) as KeyboardEvent;

describe("occurrences", () => {
  it("marks every place of the clicked word, the clicked one current", () => {
    const { view } = viewOf(["let foo = 1;", "foo + foo", "food"]);
    const session = occurrencesSession(view);
    click(session, view, 2, 7);
    expect(session.status!()).toBe("3/3");
    expect(session.decorations!().map((mark) => [mark.line, mark.start, mark.kind])).toEqual([
      [1, 4, "occurrence"],
      [2, 0, "occurrence"],
      [2, 6, "occurrence-current"],
    ]);
  });

  it("goes round with F3 and Enter, back with Shift, and reveals", () => {
    const { view, reveals } = viewOf(["a", "b a", "a"]);
    const session = occurrencesSession(view);
    click(session, view, 1, 0);
    expect(session.key!(key("F3"))).toBe(true);
    expect(session.status!()).toBe("2/3");
    session.key!(key("Enter"));
    session.key!(key("Enter"));
    expect(session.status!()).toBe("1/3");
    session.key!(key("F3", true));
    expect(session.status!()).toBe("3/3");
    expect(reveals).toEqual([2, 3, 1, 3]);
  });

  it("clears on a click on nothing and on Escape, and then leaves keys alone", () => {
    const { view } = viewOf(["x = x"]);
    const session = occurrencesSession(view);
    click(session, view, 1, 0);
    click(session, view, 1, 2);
    expect(session.status!()).toBeNull();
    expect(session.decorations!()).toEqual([]);
    expect(session.key!(key("Enter"))).toBe(false);
    click(session, view, 1, 0);
    expect(session.key!(key("Escape"))).toBe(true);
    expect(session.key!(key("Escape"))).toBe(false);
  });

  it("finds the word again when the file changes, staying near where it was", () => {
    const { view } = viewOf(["a", "a", "a"]);
    const session = occurrencesSession(view);
    click(session, view, 2, 0);
    view.document = { ...view.document, lines: ["b", "a", "b", "a"] };
    session.documentChanged!();
    expect(session.status!()).toBe("1/2");
    view.document = { ...view.document, lines: ["b"] };
    session.documentChanged!();
    expect(session.status!()).toBeNull();
  });
});

describe("occurrences in a diff", () => {
  const diff = parseDiff(
    [
      "diff --git a/a.rs b/a.rs",
      "--- a/a.rs",
      "+++ b/a.rs",
      "@@ -1,3 +1,3 @@ fn total(total: u32)",
      " let total = 0;",
      "-total += 1;",
      "+total += 2;",
      "@@ -9,1 +9,1 @@",
      " return total;",
    ].join("\n"),
  )[0]!;

  it("marks the word on added, deleted and context lines, not in hunk headers", () => {
    const { view, reveals } = viewOf([], { view: "diff", ...diffLines(diff) });
    const session = occurrencesSession(view);
    click(session, view, 2, 5);
    expect(session.decorations!().map((mark) => [mark.line, view.document.origin(mark.line)?.change])).toEqual([
      [2, "context"],
      [3, "del"],
      [4, "add"],
      [6, "context"],
    ]);
    session.key!(key("F3", true));
    expect(session.status!()).toBe("4/4");
    expect(reveals).toEqual([6]);
  });
});

describe("nearest and step", () => {
  it("stays at or after the place, else the last", () => {
    const found = [
      { line: 1, start: 0, end: 1 },
      { line: 3, start: 0, end: 1 },
    ];
    expect(nearest(found, { line: 2, start: 0, end: 1 })).toBe(1);
    expect(nearest(found, { line: 9, start: 0, end: 1 })).toBe(1);
    expect(step(1, 2, 1)).toBe(0);
    expect(step(0, 2, -1)).toBe(1);
  });
});
