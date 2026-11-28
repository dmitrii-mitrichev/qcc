import { describe, expect, it } from "vitest";

import type { SearchMatch } from "../../api/protocol.gen";
import { fileLines } from "../../state/sourceLines";
import { utf16Offset, wordAt, wordChars } from "../../state/sourceText";
import type { SourceDocument, SourceStatus, SourceView } from "../../ui/registry";
import {
  MAX_LIMIT,
  type UsagesTabParams,
  groupUsages,
  matchSpan,
  moreLimit,
  usagesSession,
  usagesSummary,
} from "./usages";

function match(path: string, line: number, column: number, line_text: string, more: Partial<SearchMatch> = {}): SearchMatch {
  return { path, line, column, length: 3, line_text, ...more };
}

describe("matchSpan", () => {
  it("counts characters as UTF-16 units past characters outside the BMP", () => {
    // `𝒳` is two UTF-16 units, one character.
    const text = "𝒳 = foo;";
    const span = matchSpan(match("a", 1, 5, text));
    expect(text.slice(span.start, span.end)).toBe("foo");
    expect(span).toEqual({ start: 5, end: 8 });
  });

  it("counts from where a cut line starts", () => {
    const text = "x foo";
    const span = matchSpan(match("a", 1, 103, text, { text_start: 100 }));
    expect(text.slice(span.start, span.end)).toBe("foo");
  });

  it("measures the match in characters too", () => {
    const text = "a 😀😀b";
    const span = matchSpan(match("a", 1, 3, text, { length: 2 }));
    expect(text.slice(span.start, span.end)).toBe("😀😀");
  });
});

describe("utf16Offset", () => {
  it("stops at the end of the text", () => {
    expect(utf16Offset("ab", 9)).toBe(2);
    expect(utf16Offset("😀a", 1)).toBe(2);
  });
});

describe("groupUsages", () => {
  const matches = [
    match("a.rs", 1, 1, "foo foo"),
    match("a.rs", 1, 5, "foo foo"),
    match("a.rs", 4, 2, " foo"),
    match("b.rs", 2, 1, "foo"),
    match("c.rs", 7, 1, "foo"),
  ];

  it("puts lines under their files, several matches of a line in one row", () => {
    const files = groupUsages(matches);
    expect(files.map((file) => [file.path, file.count, file.lines.length])).toEqual([
      ["a.rs", 3, 2],
      ["b.rs", 1, 1],
      ["c.rs", 1, 1],
    ]);
    expect(files[0]!.lines[0]).toEqual({
      line: 1,
      text: "foo foo",
      textStart: 0,
      spans: [
        { start: 0, end: 3 },
        { start: 4, end: 7 },
      ],
      column: 1,
    });
  });

  it("lists the file the word was clicked in first, the rest as they came", () => {
    expect(groupUsages(matches, "b.rs").map((file) => file.path)).toEqual(["b.rs", "a.rs", "c.rs"]);
    expect(groupUsages(matches, "z.rs").map((file) => file.path)).toEqual(["a.rs", "b.rs", "c.rs"]);
  });

  it("keeps a long line's matches apart when it was cut differently for each", () => {
    const files = groupUsages([
      match("a.rs", 1, 10, "…foo", { text_start: 8 }),
      match("a.rs", 1, 900, "…foo", { text_start: 898 }),
    ]);
    expect(files[0]!.lines.map((line) => line.column)).toEqual([10, 900]);
  });
});

describe("limits and summary", () => {
  it("asks for more up to the most there is", () => {
    expect(moreLimit(500)).toBe(2000);
    expect(moreLimit(2000)).toBe(MAX_LIMIT);
    expect(moreLimit(MAX_LIMIT)).toBeNull();
  });

  it("says how many, and that there are more", () => {
    expect(usagesSummary(1, 1, false)).toBe("1 match in 1 file");
    expect(usagesSummary(500, 12, true)).toBe("500+ matches in 12 files");
  });
});

describe("usagesSession", () => {
  function setup(lines: string[]) {
    const opened: [string, UsagesTabParams][] = [];
    let changes = 0;
    const view: SourceView = {
      document: {
        id: "src/a.rs",
        view: "file",
        thread: { id: "t1" },
        path: "src/a.rs",
        language: "rust",
        wordChars: wordChars("rust"),
        ...fileLines(lines),
      } as unknown as SourceDocument,
      reveal: () => {},
      changed: () => changes++,
    };
    const session = usagesSession(view, (threadId, params) => opened.push([threadId, params]));
    const click = (line: number, column: number) =>
      session.click!({
        document: view.document,
        origin: view.document.origin(line),
        position: { line, column },
        word: wordAt(lines[line - 1]!, column, view.document.wordChars),
        event: {} as MouseEvent,
      });
    return { session, opened, click, changes: () => changes };
  }

  const key = (name: string, more: Partial<KeyboardEvent> = {}) => ({ key: name, ...more }) as KeyboardEvent;

  it("offers the usages of the word clicked, by its button and Shift+F12", () => {
    const { session, opened, click } = setup(["let total = 0;"]);
    expect(session.status!()).toBeNull();
    expect(session.key!(key("F12", { shiftKey: true }))).toBe(false);
    click(1, 5);
    const status = session.status!() as Exclude<SourceStatus, string>;
    expect(status.text).toBe("Usages");
    status.run();
    expect(session.key!(key("F12"))).toBe(false);
    expect(session.key!(key("F12", { shiftKey: true, ctrlKey: true }))).toBe(false);
    expect(session.key!(key("F12", { shiftKey: true }))).toBe(true);
    expect(opened).toEqual([
      ["t1", { word: "total", from: "src/a.rs" }],
      ["t1", { word: "total", from: "src/a.rs" }],
    ]);
  });

  it("lets go of the word on a click on nothing and on Escape, which it leaves to others", () => {
    const { session, click } = setup(["a = b"]);
    click(1, 0);
    click(1, 2);
    expect(session.status!()).toBeNull();
    click(1, 0);
    expect(session.key!(key("Escape"))).toBe(false);
    expect(session.status!()).toBeNull();
  });
});
