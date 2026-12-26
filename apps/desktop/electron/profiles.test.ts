import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Profiles, parseProfiles } from "./profiles.cjs";
import { EACH_PROJECT, chosenProfile, cookieJar } from "./shared.mjs";

let dir: string;
let file: string;
let changed: ReturnType<typeof vi.fn<() => void>>;
let profiles: Profiles;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qcc-profiles-"));
  file = join(dir, "user", "browser-profiles.json");
  changed = vi.fn();
  profiles = new Profiles(file, changed);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const again = () => new Profiles(file, () => {});

it("chooses a thread's profile, else the project's, else the default", () => {
  const choices = { default: "d", projects: { p1: "p" }, threads: { t1: "t" } };
  expect([chosenProfile(choices, "t1", "p1"), chosenProfile(choices, "t2", "p1"), chosenProfile(choices, "t2", "p2"), chosenProfile(choices, null, "p1")]).toEqual(["t", "p", "d", "p"]);
});

it("keeps a project's cookies where they were, and a named profile's away from any project's", () => {
  expect(cookieJar(EACH_PROJECT, "prj_1")).toBe("prj_1");
  expect(cookieJar("aa", "prj_1")).toBe(cookieJar("aa", "prj_2"));
  expect(cookieJar("aa", "")).not.toBe(cookieJar(EACH_PROJECT, "aa"));
});

describe("choices", () => {
  it("are of a thread or of its whole project, and last", () => {
    const [work, home] = [profiles.add("Work"), profiles.add("Home")];
    expect(profiles.of("t1", "p1")).toBe(EACH_PROJECT);
    profiles.choose("t1", "p1", work);
    profiles.choose("t2", "p1", home);
    expect([profiles.of("t1", "p1"), profiles.of("t3", "p1")]).toEqual([work, EACH_PROJECT]);
    profiles.chooseForProject("t1", "p1", work);
    expect([profiles.of("t1", "p1"), profiles.of("t2", "p1"), profiles.of("t3", "p1"), profiles.of("t1", "p2")]).toEqual([work, home, work, EACH_PROJECT]);
    profiles.setDefault(home);
    expect(again().all).toEqual(profiles.all);
    expect(again().of("t9", "p9")).toBe(home);
    expect(statSync(file).mode & 0o077).toBe(0);
  });

  it("that are what the project has anyway go on following it", () => {
    const [work, home] = [profiles.add("Work"), profiles.add("Home")];
    profiles.choose("t1", "p1", work);
    profiles.choose("t1", "p1", EACH_PROJECT);
    profiles.chooseForProject("t2", "p1", home);
    expect(profiles.of("t1", "p1")).toBe(home);
    // Against the project's choice the built-in one is a choice as any other.
    profiles.choose("t1", "p1", EACH_PROJECT);
    expect(profiles.of("t1", "p1")).toBe(EACH_PROJECT);
  });

  it("go with their threads and profiles", () => {
    const work = profiles.add("Work");
    profiles.choose("t1", "p1", work);
    profiles.choose("t2", "p1", work);
    profiles.forgetThreads(["t1", "none"]);
    expect(Object.keys(profiles.all.threads)).toEqual(["t2"]);
    profiles.chooseForProject("t3", "p1", work);
    profiles.setDefault(work);
    profiles.remove(work, "persist:gone");
    expect(profiles.all).toMatchObject({ named: [], default: EACH_PROJECT, projects: {}, threads: {} });
    expect(() => profiles.choose("t1", "p1", work)).toThrow();
  });
});

describe("profiles", () => {
  it("have names of their own", () => {
    const work = profiles.add("  My   Work ");
    expect(profiles.nameOf(work)).toBe("My Work");
    for (const name of ["", "  ", "my work", "separate for each project", "x".repeat(61)]) expect(() => profiles.add(name), name).toThrow();
    profiles.rename(work, "my WORK");
    profiles.add("Other");
    expect(() => profiles.rename(work, "other")).toThrow();
    expect(() => profiles.rename(EACH_PROJECT, "x")).toThrow();
    expect(() => profiles.remove(EACH_PROJECT, "x")).toThrow();
  });

  it("look different while there are looks left, also after one is gone", () => {
    const [a] = [profiles.add("a"), profiles.add("b")];
    profiles.remove(a, "x");
    profiles.add("c");
    expect(profiles.all.named.map(({ look }) => look)).toEqual([1, 0]);
  });

  it("say when agents may not use them", () => {
    const work = profiles.add("Work");
    expect(profiles.closedTo(work)).toBeNull();
    profiles.setAgents(work, "never");
    expect([profiles.closedTo(work), profiles.closedTo(EACH_PROJECT)]).toEqual(["profile", null]);
    profiles.set({ agents: false });
    expect([profiles.closedTo(work), profiles.closedTo(EACH_PROJECT)]).toEqual(["all", "all"]);
    expect(again().closedTo(work)).toBe("all");
  });

  it("leave nothing on the disk once removed", () => {
    const work = profiles.add("Work");
    profiles.remove(work, "persist:work");
    const folder = join(dir, "Partitions", "work");
    mkdirSync(folder, { recursive: true });
    const next = again();
    next.sweep((partition) => (partition === "persist:work" ? folder : null));
    expect(existsSync(folder)).toBe(false);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ erase: [] });
  });
});

it("tells of a change only once it is kept", () => {
  profiles.add("Work");
  expect(changed).toHaveBeenCalledTimes(1);
  mkdirSync(`${file}.new`);
  expect(() => profiles.set({ agents: false })).toThrow();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(profiles.all.agents).toBe(true);
});

it("takes no setting it does not know", () => {
  for (const wrong of [{ agents: "no" }, { links: "some" }, { size: "huge" }]) expect(() => profiles.set(wrong)).toThrow();
  profiles.set({ links: "none", size: "phone" });
  expect(again().all).toMatchObject({ links: "none", size: "phone", agents: true });
});

it("reads a damaged file with care", () => {
  const good = { id: "0123456789ab", name: "Work" };
  const read = parseProfiles({ named: [good, { id: "../x", name: "a" }, 5], default: "gone", projects: { p: good.id, q: "gone" }, threads: 3, agents: false, links: "?" });
  // A rule nobody can read is the strict one.
  expect(read).toMatchObject({ named: [{ ...good, agents: "never", imported: null }], default: EACH_PROJECT, projects: { p: good.id }, threads: {}, agents: false, links: "local" });

  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  mkdirSync(join(dir, "user"), { recursive: true });
  writeFileSync(file, "{");
  expect(again().all.named).toEqual([]);
  expect(readFileSync(`${file}.broken`, "utf8")).toBe("{");
  quiet.mockRestore();
});
