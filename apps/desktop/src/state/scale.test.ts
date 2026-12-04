import { describe, expect, it } from "vitest";

import { formatScale } from "./scale";
import { timelineTextScale, zoomScale } from "./zoom";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

describe("zoom", () => {
  it("steps through the levels and stops at the ends", () => {
    expect(zoomScale.up(1)).toBe(1.1);
    expect(zoomScale.down(1)).toBe(0.9);
    expect(zoomScale.up(2)).toBe(2);
    expect(zoomScale.down(0.5)).toBe(0.5);
  });

  it("moves a scale between steps to the nearest step in that direction", () => {
    expect(zoomScale.up(1.2)).toBe(1.25);
    expect(zoomScale.down(1.2)).toBe(1.1);
  });

  it("clamps and formats", () => {
    expect(zoomScale.clamp(10)).toBe(2);
    expect(zoomScale.clamp(Number.NaN)).toBe(1);
    expect(formatScale(0.67)).toBe("67%");
  });

  it("survives storage that is missing, broken or holds garbage", () => {
    const storage = memoryStorage();
    expect(zoomScale.load(storage)).toBe(1);
    zoomScale.save(storage, 1.25);
    expect(zoomScale.load(storage)).toBe(1.25);
    storage.values.set("qcc.zoom", "lots");
    expect(zoomScale.load(storage)).toBe(1);
    expect(zoomScale.load(undefined)).toBe(1);
    const throwing = {
      getItem: () => {
        throw new Error("denied");
      },
    };
    expect(zoomScale.load(throwing)).toBe(1);
  });
});

describe("timeline text size", () => {
  it("steps from 85% to 150%", () => {
    expect(timelineTextScale.min).toBe(0.85);
    expect(timelineTextScale.max).toBe(1.5);
    expect(timelineTextScale.up(1)).toBe(1.1);
    expect(timelineTextScale.down(1)).toBe(0.9);
    expect(timelineTextScale.down(0.9)).toBe(0.85);
    expect(timelineTextScale.down(0.85)).toBe(0.85);
    expect(timelineTextScale.up(1.5)).toBe(1.5);
    expect(timelineTextScale.up(1.25)).toBe(1.3);
  });

  it("clamps what was saved", () => {
    expect(timelineTextScale.clamp(3)).toBe(1.5);
    expect(timelineTextScale.clamp(0.1)).toBe(0.85);
    expect(timelineTextScale.clamp(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it("is kept apart from the interface scale", () => {
    const storage = memoryStorage();
    zoomScale.save(storage, 1.5);
    expect(timelineTextScale.load(storage)).toBe(1);
    timelineTextScale.save(storage, 1.2);
    expect(timelineTextScale.load(storage)).toBe(1.2);
    expect(zoomScale.load(storage)).toBe(1.5);
    expect(storage.values.get("qcc.timeline-text")).toBe("1.2");
  });
});
