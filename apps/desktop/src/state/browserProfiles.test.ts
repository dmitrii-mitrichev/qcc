import { expect, it } from "vitest";

import type { ImportSource } from "../../electron/bridge.cjs";
import type { Project } from "../api/protocol.gen";
import { EACH_PROJECT, NO_PROFILES } from "./browser";
import { filterSites, missedLines, profileName, profileSummary, projectName, suggestedName } from "./browserProfiles";

const source: ImportSource = { browser: "firefox", browserName: "Firefox", profile: "1", profileName: "default" };
const named = (...names: string[]) => ({
  ...NO_PROFILES,
  named: names.map((name, look) => ({ id: name.toLowerCase(), name, look, agents: "ask" as const, imported: null })),
});

it("names profiles and projects, also those that are gone", () => {
  expect([EACH_PROJECT, "work", "x"].map((id) => profileName(named("Work"), id))).toEqual(["Separate for each project", "Work", "Removed profile"]);
  const projects = [{ id: "prj_1", name: "invoicer" }] as Project[];
  expect(["prj_1", "prj_2", "folder:/home/me/site"].map((key) => projectName(projects, key))).toEqual(["invoicer", "Removed project", "site"]);
});

it("sums a profile up", () => {
  const [profile] = named("Work").named;
  const imported = { ...profile!, imported: { from: source, sites: "all" as const, at: "2026-12-26T12:00:00Z" } };
  expect(profileSummary(imported, 212)).toBe("212 sites, imported Dec 26");
  expect(profileSummary(imported, 1)).toBe("1 site, imported Dec 26");
  expect(profileSummary(profile!, 0)).toBe("No sites yet");
  expect(profileSummary(profile!, null)).toBe("…");
});

it("suggests a name that is free", () => {
  const all = ["Personal", "work", "Firefox default", "Firefox"];
  expect([0, 1, 2, 3, 4].map((taken) => suggestedName(named(...all.slice(0, taken)), source))).toEqual(["Personal", "Work", "Firefox default", "Firefox", "Firefox 2"]);
});

it("says what stayed behind in the same order", () => {
  const report = { profile: "x", sites: 1, cookies: 1, session: 0, missed: [{ reason: "bound" as const, count: 1200 }, { reason: "expired" as const, count: 3 }] };
  expect(missedLines(report, "Chrome")).toEqual([
    { count: "3", text: "expired" },
    { count: "1,200", text: "bound to Chrome, which alone can open them" },
  ]);
});

it("finds sites, those that begin with what was typed first", () => {
  const sites = ["about.gitlab.com", "github.com", "gitlab.com"];
  expect(filterSites(sites, " GitLab ")).toEqual(["gitlab.com", "about.gitlab.com"]);
  expect(filterSites(sites, "")).toBe(sites);
});
