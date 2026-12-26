import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { readCopy } from "./copy.cjs";
import { type FirefoxRow, LATER, NOW, firefoxDatabase } from "./fakes";
import { firefoxHosts, readFirefox } from "./firefox.cjs";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "qcc-firefox-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function read(rows: readonly FirefoxRow[], version = 17, wanted = (_: string) => true) {
  const file = join(dir, `${version}.sqlite`);
  firefoxDatabase(file, rows, version);
  return readCopy(file, (copy) => ({ ...readFirefox(copy, wanted, NOW * 1000), hosts: firefoxHosts(copy, NOW * 1000) }));
}

it("reads every attribute", () => {
  const { cookies, missed } = read([
    { host: ".gitlab.com", name: "sid", value: "a=b; ü", path: "/x", sameSite: 0 },
    { host: "docs.gitlab.com", value: "", secure: 0, httpOnly: 0, sameSite: 2 },
    { host: "a.com", sameSite: 256 },
  ]);
  expect(missed).toEqual([]);
  expect(cookies).toEqual([
    { host: "gitlab.com", hostOnly: false, name: "sid", value: "a=b; ü", path: "/x", secure: true, httpOnly: true, sameSite: "no_restriction", expires: LATER },
    { host: "docs.gitlab.com", hostOnly: true, name: "sid", value: "", path: "/", secure: false, httpOnly: false, sameSite: "strict", expires: LATER },
    expect.objectContaining({ host: "a.com", sameSite: "unspecified" }),
  ]);
});

it("knows in which unit each version keeps the expiry", () => {
  for (const version of [9, 13, 15, 16, 17]) {
    const { cookies, missed } = read([{ host: "a.com" }, { host: "b.com", expiry: NOW - 1 }], version);
    expect(cookies.map(({ expires }) => expires), String(version)).toEqual([LATER]);
    expect(missed, String(version)).toEqual([{ host: "b.com", reason: "expired" }]);
  }
});

it("tells `lax` said by the site from `lax` taken for granted", () => {
  const { cookies } = read([{ host: "a.com", sameSite: 1, rawSameSite: 0 }, { host: "b.com", sameSite: 1, rawSameSite: 1 }], 13);
  expect(cookies.map(({ sameSite }) => sameSite)).toEqual(["unspecified", "lax"]);
});

it("leaves containers and sites inside others alone, and goes on after a broken row", () => {
  const { cookies, missed, hosts } = read([
    { host: "a.com", attributes: "^userContextId=2" },
    { host: "b.com", attributes: "^partitionKey=%28https%2Ca.com%29" },
    { host: "c.com", value: Buffer.from([1, 2]) },
    { host: "d.com" },
  ]);
  expect(cookies.map(({ host }) => host)).toEqual(["d.com"]);
  expect(missed).toEqual([
    { host: "a.com", reason: "apart" },
    { host: "b.com", reason: "apart" },
    { host: "c.com", reason: "unreadable" },
  ]);
  expect(hosts).toEqual(["c.com", "d.com"]);
});

it("reads only the hosts that are wanted", () => {
  const { cookies, missed } = read([{ host: "a.com" }, { host: "b.com", expiry: 1 }], 17, (host) => host === "a.com");
  expect([cookies.length, missed.length]).toEqual([1, 0]);
});
