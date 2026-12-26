import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RAIL_WIDTH } from "./layout";
import { readSidebarCollapsed, saveSidebarCollapsed, sidebarColumn } from "./sidebar";

const values = new Map<string, string>();

beforeEach(() => {
  values.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the collapsed sidebar", () => {
  it("starts expanded and is remembered", () => {
    expect(readSidebarCollapsed()).toBe(false);
    saveSidebarCollapsed(true);
    expect(readSidebarCollapsed()).toBe(true);
    saveSidebarCollapsed(false);
    expect(readSidebarCollapsed()).toBe(false);
  });

  it("takes the rail's width, and the chosen one again once expanded", () => {
    expect(sidebarColumn(true, 320)).toBe(RAIL_WIDTH);
    expect(sidebarColumn(false, 320)).toBe(320);
  });
});
