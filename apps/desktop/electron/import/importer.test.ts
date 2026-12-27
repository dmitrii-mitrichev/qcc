import type { Cookie, CookiesSetDetails } from "electron";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BROWSERS, type Profile } from "./browsers.cjs";
import { type ChromiumRow, type FirefoxRow, chromiumDatabase, firefoxDatabase, passwordKey, sealCbc } from "./fakes";
import { type Chosen, type Jar, importCookies, sitesIn, sitesKept } from "./importer.cjs";

const LATER = Math.floor(Date.now() / 1000) + 86_400;

/** Keeps cookies as a session of Electron does, as far as an import can tell. */
class FakeJar {
  readonly set = vi.fn((details: CookiesSetDetails) => {
    const { url, domain, name = "", value = "", path = "/", ...rest } = details;
    if (rest.sameSite === "no_restriction" && !rest.secure) return Promise.reject(new Error(`refused ${value}`));
    if (value.includes("bad")) return Promise.reject(new Error(`refused ${value}`));
    const kept = domain ?? new URL(url).hostname;
    this.cookies = this.cookies.filter((each) => !(each.name === name && each.domain === kept && each.path === path));
    this.cookies.push({ ...rest, name, value, path, domain: kept, hostOnly: domain === undefined, sameSite: rest.sameSite ?? "lax" } as Cookie);
    return Promise.resolve();
  });
  cookies: Cookie[] = [];
  get = () => Promise.resolve(this.cookies);
  remove = (url: string, name: string) => {
    const { hostname, pathname } = new URL(url);
    this.cookies = this.cookies.filter((each) => !(each.name === name && each.domain!.replace(/^\./, "") === hostname && each.path === pathname));
    return Promise.resolve();
  };
  flushStore = vi.fn(() => Promise.resolve());
  said = () => this.cookies.map(({ domain, name, value }) => `${domain} ${name}=${value}`).sort();
}

let dir: string;
let jar: FakeJar;
let secrets: () => Promise<string[] | "declined">;
let made = 0;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qcc-importer-"));
  jar = new FakeJar();
  secrets = vi.fn(() => Promise.resolve(["ring"]));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function profileOf(id: string, write: (file: string) => void): Profile {
  const database = join(dir, String(++made));
  write(database);
  return { id: "1", name: "default", browser: BROWSERS.find((each) => each.id === id)!, root: dir, database, used: 0 };
}
const firefox = (rows: readonly FirefoxRow[]) => profileOf("firefox", (file) => firefoxDatabase(file, rows.map((row) => ({ expiry: LATER, ...row }))));
const chrome = (rows: readonly ChromiumRow[]) => profileOf("chrome", (file) => chromiumDatabase(file, rows.map((row) => ({ expires: LATER, ...row }))));
const take = (profile: Profile, chosen: Chosen = "all") =>
  importCookies(profile, chosen, { platform: "linux", env: {}, secrets: () => secrets() }, () => jar as unknown as Jar);

it("lists sites by the domain one signs in to, without a key", () => {
  const profile = chrome([{ host: ".gitlab.com" }, { host: "docs.gitlab.com" }, { host: "a.co.uk" }, { host: "me.github.io" }, { host: "localhost" }, { host: "10.0.0.1" }, { host: "b.com", sealed: Buffer.from("v20x") }]);
  expect(sitesIn(profile)).toEqual({ sites: ["10.0.0.1", "a.co.uk", "gitlab.com", "localhost", "me.github.io"], bound: 1 });
  expect(sitesIn(firefox([{ host: ".x.gitlab.com" }, { host: "old.com", expiry: 1 }]))).toEqual({ sites: ["gitlab.com"], bound: 0 });
  expect(secrets).not.toHaveBeenCalled();
});

describe("an import", () => {
  it("keeps every attribute as it was", async () => {
    await take(
      firefox([
        { host: ".gitlab.com", name: "all", path: "/x", sameSite: 0 },
        { host: "gitlab.com", name: "own", sameSite: 2, secure: 0, httpOnly: 0 },
        { host: "a.com", name: "unsaid", sameSite: 256 },
        { host: "a.com", name: "wrong", sameSite: 0, secure: 0 },
      ]),
    );
    const rest = { secure: true, httpOnly: true, expirationDate: LATER, value: "v", path: "/" };
    expect(jar.set.mock.calls.map(([details]) => details)).toEqual([
      { ...rest, url: "https://gitlab.com/", domain: ".gitlab.com", name: "all", path: "/x", sameSite: "no_restriction" },
      { ...rest, url: "http://gitlab.com/", name: "own", sameSite: "strict", secure: false, httpOnly: false },
      { ...rest, url: "https://a.com/", name: "unsaid", sameSite: "unspecified" },
      { ...rest, url: "http://a.com/", name: "wrong", sameSite: "unspecified", secure: false },
    ]);
    expect(jar.flushStore).toHaveBeenCalled();
  });

  it("takes only the chosen sites, whole", async () => {
    const { report } = await take(firefox([{ host: ".gitlab.com" }, { host: "docs.gitlab.com" }, { host: "bank.com" }]), ["gitlab.com"]);
    expect(jar.said()).toEqual([".gitlab.com sid=v", "docs.gitlab.com sid=v"]);
    expect(report).toEqual({ sites: 1, cookies: 2, session: 0, missed: [] });
  });

  it("counts what stayed behind, and what ends with qcc", async () => {
    const { report } = await take(
      chrome([
        { host: "a.com", plain: "v", expires: null },
        { host: "b.com", plain: "bad" },
        { host: "c.com", expires: 1 },
        { host: "d.com", within: "https://a.com" },
        { host: "e.com", sealed: Buffer.from("v20x") },
        { host: "f.com", sealed: Buffer.from("v11x") },
      ]),
    );
    expect(report).toMatchObject({ sites: 1, cookies: 1, session: 1 });
    expect(Object.fromEntries(report.missed.map(({ reason, count }) => [reason, count]))).toEqual({ expired: 1, apart: 1, bound: 1, unreadable: 1, refused: 1 });
    expect(jar.cookies[0]).not.toHaveProperty("expirationDate");
  });

  it("replaces the cookies of its sites and leaves the others", async () => {
    await take(firefox([{ host: ".a.com", value: "1" }, { host: "x.a.com", name: "gone" }, { host: "b.com", value: "1" }]));
    await take(firefox([{ host: ".a.com", value: "2" }, { host: "b.com", value: "2" }]), ["a.com"]);
    expect(jar.said()).toEqual([".a.com sid=2", "b.com sid=1"]);
  });

  it("signs out of a chosen site where the other browser has", async () => {
    await take(firefox([{ host: "a.com" }, { host: "b.com" }]));
    await take(firefox([{ host: "b.com" }]), ["a.com", "b.com"]);
    expect(jar.said()).toEqual(["b.com sid=v"]);
  });

  it("keeps what it has of a site that cannot be opened now", async () => {
    await take(chrome([{ host: "a.com", plain: "v" }]));
    secrets = () => Promise.resolve([]);
    const { report } = await take(chrome([{ host: "a.com", sealed: sealCbc("v11", passwordKey("ring"), "a.com", "new") }, { host: "b.com", plain: "v" }]));
    expect(jar.said()).toEqual(["a.com sid=v", "b.com sid=v"]);
    expect(report.missed).toEqual([{ reason: "no-key", count: 1 }]);
  });

  it("asks the keyring only when a chosen site needs it", async () => {
    const profile = chrome([{ host: "a.com", plain: "v" }, { host: "b.com", sealed: sealCbc("v11", passwordKey("ring"), "b.com", "opened") }]);
    await take(profile, ["a.com"]);
    expect(secrets).not.toHaveBeenCalled();
    await take(profile, ["b.com"]);
    expect(jar.said()).toEqual(["a.com sid=v", "b.com sid=opened"]);
  });

  it("touches nothing when nothing can come over, and says why", async () => {
    await take(firefox([{ host: "a.com", value: "mine" }]));
    const sealed = sealCbc("v11", passwordKey("ring"), "a.com", "secret-value");
    const failed = async (rows: readonly ChromiumRow[]) => take(chrome(rows)).then(() => "", String);
    expect(await failed([{ host: "a.com", sealed: Buffer.from("v20x") }])).toMatch(/bound its cookies to itself/);
    secrets = () => Promise.resolve("declined");
    expect(await failed([{ host: "a.com", sealed }, { host: "b.com", plain: "v" }])).toMatch(/did not give Chrome's key/);
    secrets = () => Promise.resolve([]);
    expect(await failed([{ host: "a.com", sealed }])).toMatch(/keyring has no key/);
    secrets = () => Promise.resolve(["wrong"]);
    expect(await failed([{ host: "a.com", sealed }])).toMatch(/could be opened/);
    expect(await failed([])).toMatch(/nothing to import/);
    expect(jar.said()).toEqual(["a.com sid=mine"]);
  });

  it("never says a value, whatever fails", async () => {
    const said = vi.spyOn(console, "error");
    const error = await take(firefox([{ host: "a.com", value: "bad-secret-value" }])).then(() => "", String);
    expect(error).not.toBe("");
    expect(error).not.toContain("secret-value");
    const { report } = await take(firefox([{ host: "a.com", value: "bad-secret-value" }, { host: "b.com", value: "secret-value" }]));
    expect(JSON.stringify(report)).not.toContain("secret-value");
    expect(said).not.toHaveBeenCalled();
    said.mockRestore();
  });
});

it("counts the sites of a jar", async () => {
  await take(firefox([{ host: ".a.com" }, { host: "x.a.com" }, { host: "b.com" }]));
  expect(await sitesKept(jar as unknown as Jar)).toBe(2);
});
