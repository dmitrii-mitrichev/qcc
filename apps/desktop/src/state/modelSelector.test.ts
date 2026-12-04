import { describe, expect, it } from "vitest";

import { agentChange, archivedSummary, modelFilter, providersToList, selectorGroups } from "./modelSelector";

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

  it("offers typed text only once every agent has answered", () => {
    const asking = { ...lists, "claude-code": { loading: true, items: [], error: null } };
    const ids = (groups: ReturnType<typeof selectorGroups>) => groups.flatMap((g) => g.items.map((i) => i.model));
    expect(ids(selectorGroups(providers, asking, { provider: "codex" }, "gpt-next"))).not.toContain("gpt-next");
    expect(ids(selectorGroups(providers, { codex: lists.codex }, { provider: "codex" }, "gpt-next"))).not.toContain(
      "gpt-next",
    );
    const failed = { ...lists, "claude-code": { loading: false, items: [], error: "not found" } };
    expect(ids(selectorGroups(providers, failed, { provider: "codex" }, "gpt-next"))).toContain("gpt-next");
  });

  it("tells an agent not asked yet from one being asked", () => {
    const pending = { "claude-code": { loading: true, items: [], error: null } };
    const [, other] = selectorGroups(providers, { codex: lists.codex }, { provider: "codex" });
    expect(other).toMatchObject({ provider: "claude-code", asked: false, loading: false });
    expect(other!.items.map((item) => item.model)).toEqual([null]);
    const [, asking] = selectorGroups(providers, { ...pending, codex: lists.codex }, { provider: "codex" });
    expect(asking).toMatchObject({ asked: true, loading: true });
  });
});

describe("providers to list", () => {
  it("asks only the thread's own agent at first", () => {
    expect(providersToList(providers, "codex", "", new Set())).toEqual(["codex"]);
  });

  it("asks every agent once the user searches", () => {
    expect(providersToList(providers, "codex", "op", new Set())).toEqual(["codex", "claude-code"]);
    expect(providersToList(providers, "codex", "  ", new Set())).toEqual(["codex"]);
  });

  it("asks an agent whose group came into view", () => {
    expect(providersToList(providers, "codex", "", new Set(["claude-code"]))).toEqual(["codex", "claude-code"]);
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
      switches: false,
    });
  });

  it("drops an effort the new model does not take", () => {
    expect(agentChange(thread, "claude-code", "haiku", claude)?.effort).toBeNull();
  });

  it("switching agent starts at the new agent's default effort", () => {
    expect(agentChange(thread, "codex", "gpt", codex)).toEqual({
      provider: "codex",
      model: "gpt",
      effort: null,
      switches: true,
    });
  });
});

describe("model filter", () => {
  it("wants every word as it is, not letters scattered in order", () => {
    expect(modelFilter("claude-code/sonnet", "sonnet", ["Sonnet 5.5"])).toBe(1);
    expect(modelFilter("opencode/openai/gpt-6.1-sol-healthcare", "sonnet")).toBe(0);
    expect(modelFilter("codex/gpt", "codex GPT", ["GPT"])).toBe(1);
    expect(modelFilter("codex/gpt", "codex opus")).toBe(0);
  });
});

describe("archived summary", () => {
  it("names what is set and leaves out what is not", () => {
    expect(archivedSummary({ agent: "Codex", model: "GPT", effort: "high", mode: "Full access" })).toBe(
      "Codex · GPT · high effort · Full access",
    );
    expect(archivedSummary({ agent: "Echo", model: null })).toBe("Echo · default model");
  });
});
