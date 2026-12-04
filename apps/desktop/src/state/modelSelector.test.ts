import { describe, expect, it } from "vitest";

import { agentChange, selectorGroups } from "./modelSelector";

const claude = [
  { id: "opus", name: "Opus", is_default: true, efforts: ["low", "high"] },
  { id: "haiku", name: "Haiku" },
];
const codex = [{ id: "gpt", name: "GPT", is_default: true, efforts: ["medium"] }];
const providers = [
  { id: "codex", name: "Codex" },
  { id: "claude-code", name: "Claude Code" },
];
const lists = {
  "claude-code": { loading: false, items: claude, error: null },
  codex: { loading: false, items: codex, error: null },
};

describe("selector groups", () => {
  it("puts the thread's own agent first and checks its model", () => {
    const groups = selectorGroups(providers, lists, { provider: "claude-code", model: "haiku" });
    expect(groups.map((group) => [group.provider, group.switches])).toEqual([
      ["claude-code", false],
      ["codex", true],
    ]);
    expect(groups[0]!.items.filter((item) => item.checked).map((item) => item.model)).toEqual(["haiku"]);
    expect(groups[1]!.items.some((item) => item.checked)).toBe(false);
  });

  it("checks the agent's default when no model is chosen", () => {
    const [own] = selectorGroups(providers, lists, { provider: "claude-code", model: null });
    expect(own!.items.find((item) => item.checked)).toMatchObject({ model: null, label: "Agent default (Opus)" });
  });

  it("keys are unique across agents", () => {
    const keys = selectorGroups(providers, lists, { provider: "codex" }).flatMap((group) =>
      group.items.map((item) => item.key),
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("offers typed text as a model id of the own agent only", () => {
    const groups = selectorGroups(providers, lists, { provider: "codex" }, "gpt-next");
    expect(groups[0]!.items.map((item) => item.model)).toContain("gpt-next");
    expect(groups[1]!.items.map((item) => item.model)).not.toContain("gpt-next");
  });

  it("does not offer typed text that a listed model matches", () => {
    const groups = selectorGroups(providers, lists, { provider: "codex" }, "Hai");
    expect(groups.flatMap((group) => group.items.map((item) => item.model))).not.toContain("Hai");
  });

  it("an agent whose models are not asked for yet is loading", () => {
    const [, other] = selectorGroups(providers, { codex: lists.codex }, { provider: "codex" });
    expect(other).toMatchObject({ provider: "claude-code", loading: true });
    expect(other!.items.map((item) => item.model)).toEqual([null]);
  });
});

describe("agent change", () => {
  const thread = { provider: "claude-code", model: "opus", effort: "high" };

  it("is nothing for the current model", () => {
    expect(agentChange(thread, "claude-code", "opus", claude)).toBeNull();
  });

  it("keeps the effort for a model of the same agent that takes it", () => {
    expect(agentChange(thread, "claude-code", null, claude)).toEqual({
      provider: "claude-code",
      model: null,
      effort: "high",
    });
  });

  it("drops an effort the new model does not take", () => {
    expect(agentChange(thread, "claude-code", "haiku", claude)?.effort).toBeNull();
  });

  it("switching agent starts at the new agent's default effort", () => {
    expect(agentChange(thread, "codex", "gpt", codex)).toEqual({ provider: "codex", model: "gpt", effort: null });
  });
});
