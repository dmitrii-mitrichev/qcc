import { describe, expect, it } from "vitest";

import { viewportContent } from "./viewportZoom";

describe("viewportContent", () => {
  it("lays the page out narrower by the zoom, for the browser to stretch to the screen", () => {
    expect(viewportContent(1.25, 390)).toBe("width=312, viewport-fit=cover");
    expect(viewportContent(0.8, 390)).toBe("width=488, viewport-fit=cover");
  });

  it("keeps the device width at 100% or without a known screen", () => {
    expect(viewportContent(1, 390)).toBe("width=device-width, initial-scale=1.0, viewport-fit=cover");
    expect(viewportContent(1.25, 0)).toBe("width=device-width, initial-scale=1.0, viewport-fit=cover");
  });
});
