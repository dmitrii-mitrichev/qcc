import { describe, expect, it } from "vitest";

import { ScrollMemory, panelScrollKey } from "./panelScroll";

describe("ScrollMemory", () => {
  it("keeps each tab of each thread apart", () => {
    const memory = new ScrollMemory();
    memory.set(panelScrollKey("a", "context"), 120);
    memory.set(panelScrollKey("a", "activity"), 40);
    memory.set(panelScrollKey("b", "context"), 7);
    expect(memory.get(panelScrollKey("a", "context"))).toBe(120);
    expect(memory.get(panelScrollKey("a", "activity"))).toBe(40);
    expect(memory.get(panelScrollKey("b", "context"))).toBe(7);
    expect(memory.get(panelScrollKey("b", "activity"))).toBe(0);
  });

  it("forgets the top and the least recently used past its limit", () => {
    const memory = new ScrollMemory(2);
    memory.set("one", 10);
    memory.set("two", 20);
    memory.set("one", 11);
    memory.set("three", 30);
    expect(memory.get("two")).toBe(0);
    expect(memory.get("one")).toBe(11);
    memory.set("one", 0);
    expect(memory.get("one")).toBe(0);
  });
});
