import { describe, expect, it } from "vitest";

import { effortChoices, effortStrength, modeLevelChoices, modeStrength } from "./levels";

describe("effort strength", () => {
  it("ranks by place in the list, whatever the names", () => {
    const levels = ["low", "medium", "high", "xhigh", "max"];
    expect(levels.map((level) => effortStrength(levels, level)?.bars)).toEqual([1, 2, 3, 3, 4]);
    expect(["a", "b", "c", "d"].map((level) => effortStrength(["a", "b", "c", "d"], level)?.bars)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(effortStrength(["fast", "deep"], "fast")).toEqual({ bars: 1, tone: "teal" });
    expect(effortStrength(["fast", "deep"], "deep")).toEqual({ bars: 4, tone: "pink" });
  });

  it("a single level is full strength, an unlisted one has none", () => {
    expect(effortStrength(["only"], "only")?.bars).toBe(4);
    expect(effortStrength(["low"], "high")).toBeNull();
  });
});

describe("effort choices", () => {
  const models = [{ id: "m", name: "M", is_default: true, efforts: ["low", "medium", "high"], default_effort: "medium" }];

  it("the default is neutral but ranked as the level it resolves to", () => {
    const [fallback] = effortChoices(models, null, null);
    expect(fallback).toMatchObject({ value: null, label: "Default effort (medium)", strength: { bars: 3, tone: "neutral" } });
  });

  it("the default is the level the session said it runs, when it said", () => {
    const [fallback] = effortChoices(models, "m", null, "high");
    expect(fallback).toMatchObject({ value: null, label: "Default effort (high)", strength: { bars: 4 } });
  });

  it("describes known names and ranks the rest by place", () => {
    const choices = effortChoices(
      [{ id: "m", name: "M", efforts: ["low", "turbo"] }],
      "m",
      null,
    );
    expect(choices.map((choice) => [choice.value, choice.detail])).toEqual([
      [null, "The model's own level"],
      ["low", "Quick answers, little thinking"],
      ["turbo", "Level 2 of 2"],
    ]);
    expect(choices[0]!.strength).toBeNull();
  });

  it("keeps a level the model no longer lists, unranked", () => {
    const kept = effortChoices(models, "m", "legacy").find((choice) => choice.value === "legacy");
    expect(kept).toMatchObject({ strength: null, detail: "Not among this model's levels" });
  });

  it("is empty where effort cannot be chosen", () => {
    expect(effortChoices([{ id: "m", name: "M" }], "m", null)).toEqual([]);
  });
});

describe("mode levels", () => {
  it("go from safe to risky", () => {
    expect(["read-only", "ask", "accept-edits", "auto", "full"].map((mode) => modeStrength(mode as never))).toEqual([
      { bars: 1, tone: "green" },
      { bars: 2, tone: "blue" },
      { bars: 3, tone: "yellow" },
      { bars: 4, tone: "orange" },
      { bars: 5, tone: "red" },
    ]);
  });

  it("the default is neutral and says who decides", () => {
    const [fallback, ask] = modeLevelChoices(["ask"], undefined);
    expect(fallback).toMatchObject({ value: null, label: "Default permissions", strength: null });
    expect(ask).toMatchObject({ value: "ask", label: "Ask every time", strength: { tone: "blue" } });
  });
});
