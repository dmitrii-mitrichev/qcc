import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { findProfiles, firefoxProfiles, sourceOf } from "./browsers.cjs";
import { textFile } from "./fakes";

let home: string;
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), "qcc-home-"))));
afterEach(() => rmSync(home, { recursive: true, force: true }));

const put = (path: string, text = "x") => textFile(join(home, path), text);
const found = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv = {}) =>
  findProfiles({ platform, env: { HOME: home, ...env } }).map(({ browser, name }) => `${browser.name} ${name}`);

it("reads Firefox's list of profiles", () => {
  const ini = "[Install4F96]\r\nDefault=abc.default\r\n\r\n[Profile1]\r\nName=default\r\nIsRelative=1\r\nPath=Profiles/abc.default\r\n[Profile0]\nPath=/else/where\nIsRelative=0\n[General]\nVersion=2";
  expect(firefoxProfiles(ini, "/ff")).toEqual([
    { name: "default", dir: join("/ff", "Profiles/abc.default") },
    { name: "where", dir: "/else/where" },
  ]);
  expect(firefoxProfiles("", "/ff")).toEqual([]);
});

it("finds nothing where there is nothing", () => {
  expect(found("linux")).toEqual([]);
  expect(found("darwin")).toEqual([]);
  expect(found("win32")).toEqual([]);
});

it("finds the profiles with cookies on Linux, the last used first", () => {
  put(".mozilla/firefox/profiles.ini", "[Profile0]\nName=old\nPath=a\n[Profile1]\nName=used\nPath=b\n[Profile2]\nName=empty\nPath=c\n");
  put(".mozilla/firefox/a/cookies.sqlite");
  put(".mozilla/firefox/b/cookies.sqlite");
  utimesSync(join(home, ".mozilla/firefox/a/cookies.sqlite"), 1000, 1000);
  put(".config/google-chrome/Local State", JSON.stringify({ profile: { info_cache: { Default: { name: "Me" }, "Profile 1": { name: "Work" }, Gone: { name: "Gone" } } } }));
  put(".config/google-chrome/Default/Cookies");
  put(".config/google-chrome/Profile 1/Network/Cookies");
  put(".config/google-chrome/System Profile/Cookies");
  utimesSync(join(home, ".config/google-chrome/Profile 1/Network/Cookies"), 1000, 1000);
  put(".config/BraveSoftware/Brave-Browser/Default/Cookies");
  put(".var/app/org.chromium.Chromium/config/chromium/Default/Cookies");
  put("snap/opera/current/.config/opera/Cookies");
  expect(found("linux")).toEqual(["Firefox used", "Firefox old", "Chrome Me", "Chrome Work", "Brave Default", "Chromium Default", "Opera Default"]);
});

it("follows XDG_CONFIG_HOME, and lists a folder reached twice once", () => {
  put("conf/mozilla/firefox/profiles.ini", "[Profile0]\nName=new\nPath=a\n");
  put("conf/mozilla/firefox/a/cookies.sqlite");
  symlinkSync(join(home, "conf/mozilla"), join(home, ".mozilla"));
  expect(found("linux", { XDG_CONFIG_HOME: join(home, "conf") })).toEqual(["Firefox new"]);
});

it("finds them on macOS and Windows", () => {
  put("Library/Application Support/Google/Chrome/Default/Cookies");
  put("Library/Application Support/Firefox/profiles.ini", "[Profile0]\nName=default\nPath=Profiles/a\n");
  put("Library/Application Support/Firefox/Profiles/a/cookies.sqlite");
  expect(found("darwin")).toEqual(["Firefox default", "Chrome Default"]);
  put("Local/Microsoft/Edge/User Data/Default/Network/Cookies");
  put("Roaming/Opera Software/Opera Stable/Network/Cookies");
  expect(found("win32", { LOCALAPPDATA: join(home, "Local"), APPDATA: join(home, "Roaming") })).toEqual(["Edge Default", "Opera Default"]);
});

it("tells the window no paths", () => {
  put(".config/vivaldi/Default/Cookies");
  mkdirSync(join(home, ".config/vivaldi/Profile 1"));
  const [profile] = findProfiles({ platform: "linux", env: { HOME: home } });
  const source = sourceOf(profile!);
  expect(source).toEqual({ browser: "vivaldi", browserName: "Vivaldi", profile: expect.stringMatching(/^[0-9a-f]{16}$/), profileName: "Default" });
  expect(JSON.stringify(source)).not.toContain(home);
});
