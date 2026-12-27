import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Activation, openingOf, windowSize } from "./openings.cjs";

beforeEach(() => void vi.useFakeTimers({ toFake: ["performance"] }));
afterEach(() => void vi.useRealTimers());

const asked = (url: string, features = "", frameName = "") => openingOf({ url, features, frameName });

it("opens a tab for a link and a plain window.open, which look the same", () => {
  expect(asked("http://localhost/a")).toBe("tab");
  expect(asked("http://localhost/a", "noopener")).toBe("tab");
  expect(asked("http://localhost/a", "noreferrer,width=300", "docs")).toBe("tab");
});

it("opens a window for what the page goes on speaking with", () => {
  expect(asked("https://id.example/login", "width=420,height=500", "login")).toBe("window");
  expect(asked("https://id.example/login", "popup")).toBe("window");
  expect(asked("https://id.example/login", "", "login")).toBe("window");
  // To be filled or led on by the script.
  expect(asked("about:blank")).toBe("window");
  expect(asked("")).toBe("window");
  expect(asked("about:blank", "noopener")).toBeNull();
});

it("takes one press for one opening, and only for a while", () => {
  const active = new Activation();
  expect(active.take()).toBe(false);
  for (const type of ["mouseMove", "mouseUp", "mouseWheel", "keyUp", "char"]) active.input({ type });
  expect(active.take()).toBe(false);

  active.input({ type: "mouseDown" });
  active.input({ type: "mouseUp" });
  expect([active.take(), active.take(), active.take()]).toEqual([true, false, false]);
  // Used up by what opened on the press.
  active.input({ type: "mouseDown" });
  expect(active.take()).toBe(true);
  active.input({ type: "mouseUp" });
  expect(active.take()).toBe(false);

  active.input({ type: "rawKeyDown" });
  expect(active.take()).toBe(true);
  // A key held down.
  active.input({ type: "rawKeyDown", modifiers: ["isAutoRepeat"] });
  expect(active.take()).toBe(false);

  active.input({ type: "mouseDown" });
  vi.advanceTimersByTime(5001);
  expect(active.take()).toBe(false);
});

it("gives a window a size that can be seen", () => {
  const room = { width: 1000, height: 800 };
  expect(windowSize({ width: 420, height: 500 }, room)).toEqual({ width: 420, height: 500 });
  expect(windowSize({ width: 1, height: 1 }, room)).toEqual({ width: 320, height: 240 });
  expect(windowSize({ width: 90000, height: Number.NaN }, room)).toEqual({ width: 1000, height: 680 });
  expect(windowSize({}, room)).toEqual({ width: 520, height: 680 });
});
