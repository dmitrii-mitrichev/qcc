import { describe, expect, it } from "vitest";

import { fileLines } from "../../state/sourceLines";
import { wordChars } from "../../state/sourceText";
import type { SourceClick, SourceDecorator, SourceDocument, SourceSession, SourceView } from "../registry";
import { SourceSessions } from "./sourceSessions";

function documentOf(id: string, lines: string[]): SourceDocument {
  return { id, view: "diff", path: id, language: null, wordChars: wordChars(null), ...fileLines(lines) } as SourceDocument;
}

/** A decorator that records what its sessions are told. */
function recorder() {
  const log: string[] = [];
  const views = new Map<string, SourceView>();
  const decorator: SourceDecorator = {
    id: "test",
    order: 0,
    attach(view): SourceSession {
      const id = view.document.id;
      views.set(id, view);
      log.push(`attach ${id}`);
      return {
        decorations: () => [{ line: 1, start: 0, end: 1, kind: "occurrence" }],
        status: () => `status ${id}`,
        click: () => log.push(`click ${id}`),
        key: (event) => {
          log.push(`key ${id} ${event.key}`);
          return true;
        },
        documentChanged: () => log.push(`changed ${id} ${view.document.lines.length}`),
        dispose: () => log.push(`dispose ${id}`),
      };
    },
  };
  return { log, views, decorator };
}

const click = (document: SourceDocument) =>
  ({ document, position: { line: 1, column: 0 }, origin: null, word: null, event: {} }) as unknown as SourceClick;

describe("SourceSessions", () => {
  it("attaches a session per document, tells of new lines and drops gone documents", () => {
    const { log, decorator } = recorder();
    let changes = 0;
    const sessions = new SourceSessions(() => changes++);
    const a = documentOf("a", ["x"]);
    const b = documentOf("b", ["y"]);
    sessions.sync([decorator], [a, b]);
    // The same lines in a new document (a thread that moved on) are no change.
    sessions.sync([decorator], [{ ...a }, documentOf("b", ["y", "z"])]);
    sessions.sync([decorator], [a]);
    expect(log).toEqual(["attach a", "attach b", "changed b 2", "dispose b"]);
    expect(changes).toBe(1);
    expect(sessions.status("a")).toEqual(["status a"]);
    expect(sessions.decorations("b")).toEqual([]);
  });

  it("sends clicks to the document clicked and keys to the last clicked", () => {
    const { log, decorator } = recorder();
    const sessions = new SourceSessions(() => {});
    const a = documentOf("a", ["x"]);
    const b = documentOf("b", ["y"]);
    sessions.sync([decorator], [a, b]);
    expect(sessions.key({ key: "F3" } as KeyboardEvent)).toBe(false);
    sessions.click("b", click(b));
    expect(sessions.key({ key: "F3" } as KeyboardEvent)).toBe(true);
    // Once the document clicked is gone, keys are nobody's.
    sessions.sync([decorator], [a]);
    expect(sessions.key({ key: "F3" } as KeyboardEvent)).toBe(false);
    expect(log.slice(2)).toEqual(["click b", "key b F3", "dispose b"]);
  });

  it("reveals through the view that draws the document", () => {
    const { views, decorator } = recorder();
    const sessions = new SourceSessions(() => {});
    const revealed: [string, number][] = [];
    sessions.reveal = (id, line) => revealed.push([id, line]);
    sessions.sync([decorator], [documentOf("a", ["x"])]);
    views.get("a")!.reveal(7);
    expect(revealed).toEqual([["a", 7]]);
  });

  it("starts over when the decorators change", () => {
    const first = recorder();
    const second = recorder();
    const sessions = new SourceSessions(() => {});
    const a = documentOf("a", ["x"]);
    sessions.sync([first.decorator], [a]);
    sessions.sync([second.decorator], [a]);
    expect(first.log).toEqual(["attach a", "dispose a"]);
    expect(second.log).toEqual(["attach a"]);
  });
});
