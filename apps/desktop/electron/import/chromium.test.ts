import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, expect, it } from "vitest";

import { type Keys, chromiumHosts, marksOf, readChromium } from "./chromium.cjs";
import { readCopy } from "./copy.cjs";
import { type ChromiumRow, LATER, NOW, chromiumDatabase, passwordKey, sealCbc, sealGcm } from "./fakes";

const PLAIN = passwordKey("peanuts");
const RING = passwordKey("from the keyring");
const KEYS: Keys = new Map([
  ["v10", [{ cipher: "cbc", key: PLAIN }]],
  ["v11", [{ cipher: "cbc", key: RING }]],
]);

let dir: string;
let made = 0;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "qcc-chromium-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function read(rows: readonly ChromiumRow[], { keys = KEYS, version = 24, wanted = (_: string) => true } = {}) {
  const file = join(dir, `Cookies-${++made}`);
  chromiumDatabase(file, rows, version);
  return readCopy(file, (copy) => ({
    ...readChromium(copy, wanted, keys, NOW * 1000),
    ...chromiumHosts(copy, NOW * 1000),
    marks: [...marksOf(copy, wanted)],
  }));
}

it("opens what is sealed with the common password and with the keyring's", () => {
  const { cookies, missed, marks } = read([
    { host: ".gitlab.com", sealed: sealCbc("v10", PLAIN, ".gitlab.com", "one ü"), path: "/x", sameSite: 0 },
    { host: "docs.gitlab.com", sealed: sealCbc("v11", RING, "docs.gitlab.com", "two"), secure: 0, httpOnly: 0, sameSite: 2, expires: null },
    { host: "old.com", plain: "never sealed", sameSite: -1 },
  ]);
  expect(missed).toEqual([]);
  expect(marks.sort()).toEqual(["v10", "v11"]);
  expect(cookies).toEqual([
    { host: "gitlab.com", hostOnly: false, name: "sid", value: "one ü", path: "/x", secure: true, httpOnly: true, sameSite: "no_restriction", expires: LATER },
    { host: "docs.gitlab.com", hostOnly: true, name: "sid", value: "two", path: "/", secure: false, httpOnly: false, sameSite: "strict", expires: null },
    expect.objectContaining({ host: "old.com", value: "never sealed", sameSite: "unspecified" }),
  ]);
});

it("knows that older databases have no hash of the host before the value", () => {
  const { cookies } = read([{ host: "a.com", sealed: sealCbc("v10", PLAIN, "a.com", "v", 23) }], { version: 23 });
  expect(cookies[0]!.value).toBe("v");
});

it("opens the values of Windows", () => {
  const key = randomBytes(32);
  const { cookies, missed } = read(
    [
      { host: "a.com", sealed: sealGcm(key, "a.com", "v") },
      { host: "b.com", sealed: Buffer.concat([Buffer.from("v20"), randomBytes(60)]) },
    ],
    { keys: new Map([["v10", [{ cipher: "gcm", key }]]]) },
  );
  expect(cookies.map(({ value }) => value)).toEqual(["v"]);
  expect(missed).toEqual([{ host: "b.com", reason: "bound" }]);
});

it("takes the key that opens the values when several could", () => {
  const keys: Keys = new Map([["v11", [{ cipher: "cbc", key: passwordKey("old") }, { cipher: "cbc", key: RING }]]]);
  const { cookies } = read([{ host: "a.com", sealed: sealCbc("v11", RING, "a.com", "v") }], { keys });
  expect(cookies[0]!.value).toBe("v");
});

it("counts what it cannot open and goes on", () => {
  const sealed = sealCbc("v10", PLAIN, "a.com", "v");
  const { cookies, missed } = read(
    [
      { host: "a.com", sealed: sealed.subarray(0, -1) },
      { host: "b.com", sealed },
      { host: "c.com", sealed: sealCbc("v10", RING, "c.com", "v") },
      { host: "d.com", sealed: sealCbc("v10", PLAIN, "d.com", Buffer.from([0xff, 0xfe])) },
      { host: "e.com", sealed: Buffer.from("v99junk") },
      { host: "f.com", sealed: sealCbc("v11", RING, "f.com", "v") },
      { host: "g.com", expires: NOW - 1 },
      { host: "h.com", within: "https://a.com" },
      { host: "i.com", sealed: sealCbc("v10", PLAIN, "i.com", "good") },
    ],
    { keys: new Map([["v10", KEYS.get("v10")!]]) },
  );
  expect(cookies.map(({ value }) => value)).toEqual(["good"]);
  expect(missed.map(({ host, reason }) => `${host} ${reason}`)).toEqual([
    "a.com unreadable",
    // A value moved from another host.
    "b.com unreadable",
    "c.com unreadable",
    "d.com unreadable",
    "e.com unreadable",
    "f.com no-key",
    "g.com expired",
    "h.com apart",
  ]);
});

it("names the hosts without opening anything, and those nobody but the browser opens apart", () => {
  const bound = Buffer.from("v20xxxxxxxx");
  const { hosts, bound: closed } = read([
    { host: ".a.com", sealed: Buffer.from("v11junk") },
    { host: "a.com", sealed: bound },
    { host: "b.com", sealed: bound },
    { host: "c.com", expires: 1 },
  ]);
  expect([hosts, closed]).toEqual([["a.com"], ["b.com"]]);
});

it("finds nothing in a database Chromium has emptied", () => {
  const file = join(dir, "empty");
  new DatabaseSync(file).close();
  expect(readCopy(file, (copy) => readChromium(copy, () => true, KEYS))).toEqual({ cookies: [], missed: [] });
  expect(readCopy(file, (copy) => chromiumHosts(copy))).toEqual({ hosts: [], bound: [] });
});
