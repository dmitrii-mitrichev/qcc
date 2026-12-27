import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import type { ImportReport, ImportSource } from "./bridge.cjs";
import { closedText, profileCommands } from "./browser.cjs";
import type { Guests } from "./guests.cjs";
import { firefoxDatabase, textFile } from "./import/fakes";
import { Permissions } from "./permissions.cjs";
import { Profiles } from "./profiles.cjs";
import { EACH_PROJECT } from "./shared.mjs";

const LATER = Math.floor(Date.now() / 1000) + 86_400;

let home: string;
let profiles: Profiles;
let permissions: Permissions;
let commands: ReturnType<typeof profileCommands>;
let erased: string[];
let reloaded: string[];
let kept: Map<string, { name?: string; value?: string; url: string; domain?: string }[]>;

const cookies = (hosts: readonly string[]) =>
  firefoxDatabase(join(home, ".mozilla/firefox/a/cookies.sqlite"), hosts.map((host) => ({ host, expiry: LATER, value: "secret-value" })));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "qcc-commands-"));
  textFile(join(home, ".mozilla/firefox/profiles.ini"), "[Profile0]\nName=default\nPath=a\n");
  cookies(["gitlab.com", "docs.gitlab.com", "a.com"]);
  profiles = new Profiles(join(home, "profiles.json"), () => {});
  permissions = new Permissions(join(home, "permissions.json"));
  [erased, reloaded, kept] = [[], [], new Map()];
  const guests = {
    session: (jar: string) => {
      const own = kept.get(jar) ?? [];
      kept.set(jar, own);
      return {
        cookies: {
          get: () => Promise.resolve(own.map(({ url, ...each }) => ({ ...each, domain: new URL(url).hostname }))),
          set: (details: (typeof own)[number]) => Promise.resolve(void own.push(details)),
          remove: () => Promise.resolve(void own.splice(0)),
          flushStore: () => Promise.resolve(),
        },
      };
    },
    erase: (jar: string) => Promise.resolve(void erased.push(jar)),
    reload: (jar: string) => void reloaded.push(jar),
  };
  commands = profileCommands(profiles, permissions, guests as unknown as Guests, { platform: "linux", env: { HOME: home } });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const call = <T,>(command: string, args: Record<string, unknown> = {}) => commands[command]!(args) as T;
const source = () => call<ImportSource[]>("browser_import_sources")[0]!;
const importInto = (into: string | null, sites: unknown = "all", name = "Personal") =>
  call<Promise<ImportReport>>("browser_import", { browser: "firefox", profile: source().profile, sites, name, into });

it("imports into a new profile, and again into the same", async () => {
  expect(call("browser_import_sites", { browser: "firefox", profile: source().profile })).toEqual({ sites: ["a.com", "gitlab.com"], bound: 0 });
  const report = await importInto(null, ["gitlab.com"]);
  expect(report).toMatchObject({ sites: 1, cookies: 2, missed: [] });
  const [made] = profiles.all.named;
  expect(made).toMatchObject({ id: report.profile, name: "Personal", agents: "ask", imported: { sites: ["gitlab.com"], from: { browserName: "Firefox", profileName: "default" } } });
  expect(await call("browser_profile_sites")).toEqual({ [report.profile]: 1 });

  await importInto(report.profile);
  expect(profiles.all.named).toHaveLength(1);
  expect(profiles.all.named[0]!.imported!.sites).toBe("all");
  expect(reloaded).toEqual([`own:${report.profile}`, `own:${report.profile}`]);
});

it("tells the window no value of a cookie", async () => {
  const said = [call("browser_import_sources"), call("browser_import_sites", { browser: "firefox", profile: source().profile }), await importInto(null), profiles.all, await call("browser_profile_sites")];
  expect(JSON.stringify(said)).not.toContain("secret-value");
  expect(JSON.stringify([...kept.values()])).toContain("secret-value");
});

it("makes no profile when the import fails", async () => {
  await expect(importInto(null, ["none.com"])).rejects.toMatch(/nothing to import/);
  await expect(importInto(null, [])).rejects.toMatch(/no sites/);
  await expect(importInto(null, "all", " ")).rejects.toMatch(/needs a name/);
  await expect(importInto(EACH_PROJECT)).rejects.toMatch(/with a name/);
  await expect(importInto("0123456789ab")).rejects.toMatch(/no such profile/);
  await expect(call("browser_import", { browser: "firefox", profile: "../../etc", sites: "all", name: "x", into: null })).rejects.toMatch(/no longer there/);
  expect(profiles.all.named).toEqual([]);
});

it("runs one import at a time", async () => {
  const first = importInto(null);
  await expect(importInto(null, "all", "Other")).rejects.toMatch(/running already/);
  await first;
  await importInto(null, "all", "Other");
  expect(profiles.all.named).toHaveLength(2);
});

it("removes a profile with its cookies and permissions, and nobody uses it any more", async () => {
  const id = call<string>("browser_new_profile", { name: "Work" });
  call("browser_choose_profile", { thread: "t1", project: "p1", profile: id, scope: "thread" });
  permissions.allow({ thread: "t1", project: "p1", profile: id }, "https://gitlab.com", "always");
  permissions.allow({ thread: "t1", project: "p1", profile: EACH_PROJECT }, "https://a.com", "always");
  await call("browser_delete_profile", { profile: id });
  expect(erased).toEqual([`own:${id}`]);
  expect(profiles.of("t1", "p1")).toBe(EACH_PROJECT);
  expect(call("browser_allowed_sites")).toEqual([{ site: "https://a.com", project: "p1", profile: EACH_PROJECT }]);
  await expect(call("browser_delete_profile", { profile: EACH_PROJECT })).rejects.toBeDefined();
});

it("shows and takes back what holds for the profile a thread has now", () => {
  const id = call<string>("browser_new_profile", { name: "Work" });
  permissions.allow({ thread: "t1", project: "p1", profile: id }, "https://gitlab.com", "always");
  expect(call("browser_sites", { thread: "t1", project: "p1" })).toEqual([]);
  call("browser_choose_profile", { thread: "t1", project: "p1", profile: id, scope: "project" });
  expect(call("browser_sites", { thread: "t2", project: "p1" })).toEqual([{ site: "https://gitlab.com", scope: "always" }]);
  call("browser_disallow_site", { site: "https://gitlab.com", project: "p1", profile: id });
  expect(call("browser_sites", { thread: "t2", project: "p1" })).toEqual([]);
});

it("tells an agent why it may not, and not to go around it", () => {
  const id = profiles.add("Work");
  expect(closedText(profiles, id)).toBeNull();
  profiles.setAgents(id, "never");
  expect(closedText(profiles, id)).toMatch(/“Work”.*closed to agents.*this computer's pages too.*Do not try to go around/s);
  profiles.set({ agents: false });
  expect(closedText(profiles, EACH_PROJECT)).toMatch(/turned the browser off for agents/);
});
