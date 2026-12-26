import { expect, it } from "vitest";

import { type Note, type PageElement, hasReplyOrder } from "./notes";
import { orderOf } from "./threadNotes";

const page: PageElement = { kind: "element", url: "http://localhost/", label: "a", selector: "a", text: "", width: 1, height: 1, styles: {} };
const reply = (id: string): Note => ({ id, entryKey: `item-${id}`, quote: id, fragment: true, text: "" });
const onPage = (id: string): Note => ({ ...reply(id), entryKey: "", page });

it("goes by the reply only when two notes are on it", () => {
  const notes = [onPage("a"), onPage("b"), reply("c")];
  expect(hasReplyOrder(notes)).toBe(false);
  expect(orderOf({ order: "reply", notes })).toBe("added");
  expect(orderOf({ order: "custom", notes })).toBe("custom");
  expect(orderOf({ order: "reply", notes: [...notes, reply("d")] })).toBe("reply");
});
