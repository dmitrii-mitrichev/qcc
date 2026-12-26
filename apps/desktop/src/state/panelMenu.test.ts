import { describe, expect, it } from "vitest";

import { menuLetters, pressedLetter } from "./panelMenu";

const letters = (...entries: [id: string, title: string, letter?: string][]) =>
  Object.fromEntries(menuLetters(entries.map(([id, title, letter]) => ({ id, title, letter }))));

describe("the letters of the side panel's menu", () => {
  it("are those the sections name, then the first letter of a title if it is free", () => {
    expect(letters(["changes", "Changes", "D"], ["plugin/mr", "Merge requests"], ["plugin/d", "Deploys"], ["plugin/c", "Costs"])).toEqual({
      changes: "D",
      "plugin/mr": "M",
      "plugin/c": "C",
    });
  });

  it("go to a section before a plugin that stands above it", () => {
    expect(letters(["plugin/f", "Findings"], ["files", "Files", "F"])).toEqual({ files: "F" });
  });

  it("are given once, and never to a title that begins with something else", () => {
    expect(letters(["a", "Notes"], ["b", "News"], ["c", "4 eyes"], ["d", "Задачи"])).toEqual({ a: "N" });
  });

  it("are read from the key", () => {
    const press = (key: string, code = "", held: Partial<KeyboardEvent> = {}) =>
      pressedLetter({ key, code, ctrlKey: false, metaKey: false, altKey: false, ...held });
    expect(press("d", "KeyD")).toBe("D");
    expect(press("D", "KeyD")).toBe("D");
    // On a layout of another script, the letter printed on the key.
    expect(press("в", "KeyD")).toBe("D");
    // On Dvorak, the letter it types.
    expect(press("e", "KeyD")).toBe("E");
    expect(press("d", "KeyD", { ctrlKey: true })).toBeNull();
    expect(press("Enter", "Enter")).toBeNull();
    expect(press("ArrowDown", "ArrowDown")).toBeNull();
    expect(press("1", "Digit1")).toBeNull();
  });
});
