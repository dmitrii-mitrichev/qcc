import { describe, expect, it } from "vitest";

import { isLoopbackHost, pressesShortcut, sameAddress } from "./shared.mjs";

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

it("takes addresses for the same page whose difference is only where on it", () => {
  const home = "http://localhost:5173/";
  for (const same of ["http://localhost:5173", "http://localhost:5173/#part", "http://LOCALHOST:5173/#", "http://localhost:5173/#/"]) {
    expect(sameAddress(home, same), same).toBe(true);
  }
  expect(sameAddress(`${home}a/`, `${home}a`)).toBe(true);
  const others = [`${home}a`, `${home}?x=1`, "https://localhost:5173/", "http://127.0.0.1:5173/", "http://localhost:5174/", `${home}#/invoices`, "about:blank", ""];
  for (const other of others) expect(sameAddress(home, other), other).toBe(false);
  // Pages of an app that keeps its routes there.
  expect(sameAddress(`${home}#/invoices`, `${home}#/invoices/`)).toBe(true);
  expect(sameAddress(`${home}#/invoices`, `${home}#/clients`)).toBe(false);
});
