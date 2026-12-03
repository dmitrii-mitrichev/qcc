import { describe, expect, it } from "vitest";

import {
  DRAFT_MARK,
  type Note,
  SENT_KEPT,
  addNote,
  composeMessage,
  editNote,
  excerpt,
  keepSent,
  marksOn,
  noteMarkdown,
  notesOn,
  removeNote,
} from "./notes";

function note(id: string, text: string, quote = `quote ${id}`, entryKey = `item-${id}`): Note {
  return { id, entryKey, quote, fragment: true, text };
}

describe("excerpt", () => {
  it("keeps a short quote as it is", () => {
    expect(excerpt("one\ntwo")).toBe("one\ntwo");
  });

  it("drops blank edges and folds runs of blank lines", () => {
    expect(excerpt("\n\none\n\n\n\ntwo\n\n")).toBe("one\n\ntwo");
  });

  it("keeps at most the given lines and marks the cut", () => {
    expect(excerpt("a\nb\nc\nd\ne", 3)).toBe("a\nb\nc …");
  });

  it("cuts a long line at a word", () => {
    expect(excerpt("the quick brown fox jumps", 4, 17)).toBe("the quick brown …");
  });

  it("cuts a line with no word break near the limit where the limit is", () => {
    expect(excerpt("abcdefghijklmnop", 4, 6)).toBe("abcdef …");
  });

  it("counts characters across lines", () => {
    expect(excerpt("12345\n12345\n12345", 10, 12)).toBe("12345\n12345 …");
  });

  it("reads Windows line ends", () => {
    expect(excerpt("one\r\ntwo")).toBe("one\ntwo");
  });

  it("is empty for whitespace", () => {
    expect(excerpt(" \n\n ")).toBe("");
  });
});

describe("noteMarkdown", () => {
  it("quotes the fragment and puts the note under it", () => {
    expect(noteMarkdown({ quote: "use a mutex\nhere", text: "Why not a channel?" })).toBe(
      "> use a mutex\n> here\n\nWhy not a channel?",
    );
  });

  it("shortens a long quote", () => {
    const quote = Array.from({ length: 10 }, (_, index) => `line ${index}`).join("\n");
    expect(noteMarkdown({ quote, text: "ok" })).toBe("> line 0\n> line 1\n> line 2\n> line 3 …\n\nok");
  });
});

describe("composeMessage", () => {
  it("is the typed text alone without notes", () => {
    expect(composeMessage([], "  hello \n")).toBe("hello");
  });

  it("puts the notes first, in order, and the text after a rule", () => {
    const notes = [note("1", "First?", "alpha"), note("2", "Second.", "beta")];
    expect(composeMessage(notes, "Go on.")).toBe("> alpha\n\nFirst?\n\n> beta\n\nSecond.\n\n---\n\nGo on.");
  });

  it("sends the notes alone when nothing is typed", () => {
    expect(composeMessage([note("1", "Why?", "alpha")], "  ")).toBe("> alpha\n\nWhy?");
  });
});

describe("operations", () => {
  it("adds a note after the others, trimmed", () => {
    const notes = addNote([note("1", "a")], note("2", "  b \n"));
    expect(notes.map((each) => [each.id, each.text])).toEqual([
      ["1", "a"],
      ["2", "b"],
    ]);
  });

  it("does not add an empty note", () => {
    const notes = [note("1", "a")];
    expect(addNote(notes, note("2", " \n"))).toBe(notes);
  });

  it("edits a note in place", () => {
    const notes = editNote([note("1", "a"), note("2", "b")], "1", " changed ");
    expect(notes.map((each) => each.text)).toEqual(["changed", "b"]);
  });

  it("removes a note edited to nothing", () => {
    expect(editNote([note("1", "a"), note("2", "b")], "1", "").map((each) => each.id)).toEqual(["2"]);
  });

  it("leaves the list as it is for an unknown note", () => {
    const notes = [note("1", "a")];
    expect(editNote(notes, "9", "x")).toBe(notes);
    expect(removeNote(notes, "9")).toBe(notes);
  });

  it("removes a note", () => {
    expect(removeNote([note("1", "a"), note("2", "b")], "2").map((each) => each.id)).toEqual(["1"]);
  });

  it("lists the notes on one entry", () => {
    const notes = [note("1", "a", "q", "x"), note("2", "b", "q", "y"), note("3", "c", "q", "x")];
    expect(notesOn(notes, "x").map((each) => each.id)).toEqual(["1", "3"]);
  });
});

describe("marksOn", () => {
  const waiting = [note("a", "why?", "passage a", "item-1"), { ...note("b", "all of it", "reply", "item-1"), fragment: false }];
  const sent = [note("s", "done", "old passage", "item-1"), note("t", "elsewhere", "x", "item-2")];

  it("shows the waiting notes, then the sent ones, of the entry", () => {
    const marks = marksOn("item-1", waiting, sent, null);
    expect(marks.map((mark) => [mark.id, mark.state, mark.fragment])).toEqual([
      ["a", "pending", true],
      ["b", "pending", false],
      ["s", "sent", true],
    ]);
  });

  it("shows the passage of a new note being written on a fragment", () => {
    const draft = { entryKey: "item-1", noteId: null, quote: "new passage", fragment: true, at: 7 };
    const marks = marksOn("item-1", [], [], draft);
    expect(marks).toEqual([{ id: DRAFT_MARK, state: "draft", quote: "new passage", fragment: true, at: 7, note: null }]);
  });

  it("has no mark for a new note on the whole entry, or on another entry", () => {
    expect(marksOn("item-1", [], [], { entryKey: "item-1", noteId: null, quote: "r", fragment: false })).toEqual([]);
    expect(marksOn("item-2", [], [], { entryKey: "item-1", noteId: null, quote: "r", fragment: true })).toEqual([]);
  });

  it("keeps the mark of a saved note while it is being changed", () => {
    const draft = { entryKey: "item-1", noteId: "a", quote: "passage a", fragment: true };
    expect(marksOn("item-1", waiting.slice(0, 1), [], draft).map((mark) => mark.state)).toEqual(["pending"]);
  });
});

describe("keepSent", () => {
  it("adds the notes after the ones sent before", () => {
    expect(keepSent([note("a", "x")], [note("b", "y")]).map((n) => n.id)).toEqual(["a", "b"]);
  });

  it("lets the oldest go past the limit", () => {
    const many = Array.from({ length: SENT_KEPT }, (_, index) => note(`n${index}`, "x"));
    const kept = keepSent(many, [note("new", "y")]);
    expect(kept).toHaveLength(SENT_KEPT);
    expect(kept[0]!.id).toBe("n1");
    expect(kept[kept.length - 1]!.id).toBe("new");
  });

  it("is the same list when nothing was sent", () => {
    const sent = [note("a", "x")];
    expect(keepSent(sent, [])).toBe(sent);
  });
});
