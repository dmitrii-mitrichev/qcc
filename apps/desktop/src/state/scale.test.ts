import { describe, expect, it } from "vitest";

import { formatScale, fromPercent, toPercent } from "./scale";
import { timelineTextScale, zoomScale } from "./zoom";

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

  it("is kept in settings as whole percents", () => {
    expect(toPercent(1.25)).toBe(125);
    expect(toPercent(0.67)).toBe(67);
    expect(toPercent(1)).toBeNull();
    expect(fromPercent(zoomScale, 125)).toBe(1.25);
    expect(fromPercent(zoomScale, null)).toBe(1);
    expect(fromPercent(zoomScale, 900)).toBe(2);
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

});
