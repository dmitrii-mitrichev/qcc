import { describe, expect, it } from "vitest";

import type { SkillStatus, Thread } from "../api/protocol.gen";
import {
  QCC_GROUP,
  agentSkillEntries,
  byOrigin,
  groupOpen,
  matchingEntries,
  offeredCommands,
  offeredSkills,
  pluginSkillEntries,
  searchTerms,
  skillOff,
  splitFrontmatter,
  threadSkills,
  visibleSkills,
  withSkillOff,
} from "./skills";

const skills: SkillStatus[] = [
  { name: "plan", description: "Planning", plugin: "orchestration", path: "/s/plan" },
  { name: "demo", description: "Demo", plugin: "provider-echo", on_request: true, path: "/s/demo" },
];

const thread = (patch: Partial<Thread> = {}) => ({ id: "t", ...patch }) as Thread;

describe("skills", () => {
  it("turns a skill off for all and back, keeping nothing for the default", () => {
    const off = withSkillOff({}, "plan", true);
    expect(skillOff(off, "plan")).toBe(true);
    expect(withSkillOff(off, "plan", false).skills).toEqual({});
  });

  it("says what a thread's sessions get", () => {
    const rows = (patch: Partial<Thread>, settings = {}) =>
      threadSkills(thread(patch), skills, settings).map((row) => [row.skill.name, row.on]);
    expect(rows({})).toEqual([
      ["plan", true],
      ["demo", false],
    ]);
    expect(rows({ skills_enabled: ["demo"], skills_disabled: ["plan"] })).toEqual([
      ["plan", false],
      ["demo", true],
    ]);
    expect(rows({ skills_enabled: ["demo"] }, withSkillOff({}, "demo", true))).toEqual([
      ["plan", true],
      ["demo", false],
    ]);
  });

  it("leaves out the skills of hidden plugins", () => {
    const plugins = [{ id: "orchestration" }] as never[];
    expect(visibleSkills(skills, plugins).map((skill) => skill.name)).toEqual(["plan"]);
  });

  it("offers the thread's qcc skills and the agent's own, each name once", () => {
    const own = [
      { name: "tdd", description: "Test first", source: "project" },
      { name: "plan", description: "The agent's plan" },
    ];
    const offered = offeredSkills(thread({ skills_enabled: ["demo"] }), skills, { skills: { plan: { disabled: true } } }, own);
    expect(offered).toEqual([
      { name: "demo", description: "Demo", source: "qcc" },
      { name: "plan", description: "The agent's plan", source: null },
      { name: "tdd", description: "Test first", source: "project" },
    ]);
  });

  it("offers an agent's commands that are not its skills", () => {
    const offered = [{ name: "tdd", description: "", source: "project" }];
    const commands = [
      { name: "tdd", description: "the skill again" },
      { name: "review", description: "Review", source: "built-in" },
      { name: "hello", description: "Hello", source: "project" },
    ];
    expect(offeredCommands(commands, offered).map((command) => command.name)).toEqual(["hello", "review"]);
  });
});

describe("the Skills screen", () => {
  it("makes rows of plugins' skills with their switch", () => {
    const rows = pluginSkillEntries(skills, withSkillOff({}, "demo", true));
    expect(rows.map((row) => [row.name, row.plugin, row.onRequest, row.off])).toEqual([
      ["plan", "orchestration", false, false],
      ["demo", "provider-echo", true, true],
    ]);
  });

  it("keeps an agent's two skills of one name apart", () => {
    const rows = agentSkillEntries([
      { name: "tdd", description: "b", path: "/p/tdd/SKILL.md", source: "project", origin: "installed" },
      { name: "tdd", description: "a", path: "/u/tdd/SKILL.md", source: "user", origin: "installed" },
      { name: "alpha", description: "c", origin: "installed" },
    ]);
    expect(rows.map((row) => row.name)).toEqual(["tdd", "tdd", "alpha"]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(3);
    expect(rows[2]?.path).toBeNull();
  });

  it("keeps the provider's order of sources, by name within one", () => {
    const rows = agentSkillEntries([
      { name: "zeta", description: "", source: "user", origin: "installed" },
      { name: "loop", description: "", origin: "built-in" },
      { name: "pdf", description: "", source: "claude.ai sync", origin: "installed" },
      { name: "alpha", description: "", source: "user", origin: "installed" },
      { name: "lint", description: "", source: "project", origin: "installed" },
      { name: "docx", description: "", source: "claude.ai sync", origin: "installed" },
    ]);
    expect(rows.map((row) => row.name)).toEqual(["alpha", "zeta", "docx", "pdf", "lint", "loop"]);
    expect(matchingEntries(rows, searchTerms("sync")).map((row) => row.name)).toEqual(["docx", "pdf"]);
  });

  it("puts the agent's built-in skills after the installed ones", () => {
    const rows = agentSkillEntries([
      { name: "loop", description: "", origin: "built-in" },
      { name: "zeta", description: "", origin: "installed" },
      { name: "init", description: "", origin: "built-in" },
      { name: "alpha", description: "", source: "claude.ai sync", origin: "installed" },
    ]);
    expect(rows.map((row) => row.name)).toEqual(["zeta", "alpha", "init", "loop"]);
    const { installed, builtIn } = byOrigin(matchingEntries(rows, searchTerms("ini")));
    expect(installed.map((row) => row.name)).toEqual([]);
    expect(builtIn.map((row) => row.name)).toEqual(["init"]);
    expect(byOrigin(pluginSkillEntries(skills, {})).builtIn).toEqual([]);
  });

  it("finds by name, description and plugin, every term anywhere", () => {
    const rows = pluginSkillEntries(skills, {});
    const names = (query: string) => matchingEntries(rows, searchTerms(query)).map((row) => row.name);
    expect(names("")).toEqual(["plan", "demo"]);
    expect(names("PLAN")).toEqual(["plan"]);
    expect(names("echo")).toEqual(["demo"]);
    expect(names("demo provider")).toEqual(["demo"]);
    expect(names("plan echo")).toEqual([]);
  });

  it("opens a group with matches while searching, else as left", () => {
    expect(groupOpen(QCC_GROUP, {}, false, 0)).toBe(true);
    expect(groupOpen("codex", {}, false, 3)).toBe(false);
    expect(groupOpen("codex", { codex: true }, false, 3)).toBe(true);
    expect(groupOpen("codex", {}, true, 2)).toBe(true);
    expect(groupOpen(QCC_GROUP, { qcc: true }, true, 0)).toBe(false);
  });

  it("splits the frontmatter off a skill's file", () => {
    const text = '---\nname: tdd\ndescription: "Test \\"first\\""\nmetadata:\n  short: x\nlong: >\n  one\n  two\n---\n\n# TDD\n';
    expect(splitFrontmatter(text)).toEqual({
      fields: [
        ["name", "tdd"],
        ["description", 'Test "first"'],
        ["metadata", "short: x"],
        ["long", "one two"],
      ],
      body: "# TDD\n",
    });
    expect(splitFrontmatter("# Plain\n")).toEqual({ fields: [], body: "# Plain\n" });
  });
});
