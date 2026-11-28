import { describe, expect, it } from "vitest";

import { wordChars, wordAt } from "../../state/sourceText";
import type { SourceDocument, SourceSession, SourceView } from "../../ui/registry";
import { nearest, occurrencesSession, step } from "./occurrences";

function viewOf(lines: string[]) {
  const reveals: number[] = [];
  const view = {
    document: { lines, language: null, wordChars: wordChars(null), path: "a.rs" } as unknown as SourceDocument,
    reveal: (line: number) => reveals.push(line),
    changed: () => {},
  } satisfies SourceView;
  return { view, reveals };
}

function click(session: SourceSession, view: SourceView, line: number, column: number) {
  const text = view.document.lines[line - 1]!;
  session.click!({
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
