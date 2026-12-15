import { describe, expect, it } from "vitest";

import { foldSharing } from "./sharing";

describe("foldSharing", () => {
  it("shows a few and counts the rest", () => {
    expect(foldSharing(["a", "b"])).toEqual({ shown: ["a", "b"], more: 0 });
    expect(foldSharing(["a", "b", "c"])).toEqual({ shown: ["a", "b", "c"], more: 0 });
    expect(foldSharing(["a", "b", "c", "d", "e"])).toEqual({ shown: ["a", "b", "c"], more: 2 });
    expect(foldSharing([])).toEqual({ shown: [], more: 0 });
  });
});
