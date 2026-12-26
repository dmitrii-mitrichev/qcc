import { describe, expect, it } from "vitest";

import { isLoopbackHost, pressesShortcut } from "./shared.mjs";

describe("isLoopbackHost", () => {
  it("knows this machine and nothing that only looks like it", () => {
    for (const host of ["localhost", "LOCALHOST", "localhost.", "app.localhost", "127.0.0.1", "127.1.2.3", "[::1]"]) {
      expect(isLoopbackHost(host), host).toBe(true);
    }
    for (const host of ["localhost.example.com", "notlocalhost", "127.0.0.1.nip.io", "128.0.0.1", "192.168.1.2", "0.0.0.0", ""]) {
      expect(isLoopbackHost(host), host).toBe(false);
    }
  });
});

describe("pressesShortcut", () => {
  const press = (key: string, held: string[] = []) => ({
    key,
    control: held.includes("ctrl"),
    meta: held.includes("cmd"),
    shift: held.includes("shift"),
    alt: held.includes("alt"),
  });

  it("wants exactly the named modifiers", () => {
    expect(pressesShortcut(press("b", ["ctrl"]), "Ctrl+B")).toBe(true);
    expect(pressesShortcut(press("b", ["cmd"]), "Ctrl+B")).toBe(true);
    expect(pressesShortcut(press("B", ["ctrl", "shift"]), "Ctrl+B")).toBe(false);
    expect(pressesShortcut(press("b"), "Ctrl+B")).toBe(false);
    expect(pressesShortcut(press("F12"), "F12")).toBe(true);
  });

  it("knows the keys that go by a name", () => {
    expect(pressesShortcut(press("+", ["ctrl", "shift"]), "Ctrl+Plus")).toBe(true);
    expect(pressesShortcut(press(" ", ["ctrl", "shift"]), "Ctrl+Shift+Space")).toBe(true);
    expect(pressesShortcut(press(" ", ["ctrl"]), "Ctrl+Shift+Space")).toBe(false);
    expect(pressesShortcut(press("ArrowLeft", ["alt"]), "Alt+Left")).toBe(true);
  });
});
