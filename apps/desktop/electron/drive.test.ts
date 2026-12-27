import { describe, expect, it } from "vitest";

import { keyEvents } from "./drive.cjs";

const said = (key: string) => keyEvents(key).map(({ type, keyCode, modifiers }) => [type, keyCode, ...modifiers].join(" "));

describe("keyEvents", () => {
  it("writes with a plain key and does not with a shortcut", () => {
    expect(said("a")).toEqual(["keyDown a", "char a", "keyUp a"]);
    expect(said("A")).toEqual(["keyDown A shift", "char A shift", "keyUp A shift"]);
    expect(said("Control+K")).toEqual(["keyDown K control", "keyUp K control"]);
    expect(said("Enter")).toEqual(["keyDown Return", "char \r", "keyUp Return"]);
    expect(said("ctrl+shift+ArrowDown")).toEqual(["keyDown Down control shift", "keyUp Down control shift"]);
    expect(said("+")).toEqual(["keyDown +", "char +", "keyUp +"]);
    expect(said("Control++")).toEqual(["keyDown + control", "keyUp + control"]);
    expect(said("f5")).toEqual(["keyDown F5", "keyUp F5"]);
  });

  it("refuses what is no key", () => {
    for (const key of ["", "Foo", "Hyper+K", "Control+", "abc"]) expect(() => keyEvents(key), key).toThrow(/no such key/);
  });
});
