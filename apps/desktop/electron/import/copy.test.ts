import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, expect, it } from "vitest";

import { readCopy } from "./copy.cjs";

let dir: string;
let temp: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qcc-copy-"));
  temp = join(dir, "temp");
  mkdirSync(temp);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const failure = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return null;
};

it("reads what a running browser has only in its log, and changes nothing of it", () => {
  const file = join(dir, "cookies.sqlite");
  const running = new DatabaseSync(file);
  running.exec("pragma journal_mode = wal; pragma wal_autocheckpoint = 0; create table t (v); insert into t values ('fresh')");
  const files = () => readdirSync(dir).filter((name) => name.startsWith("cookies")).map((name) => [name, readFileSync(join(dir, name)).toString("hex")]);
  const before = files();
  expect(before.map(([name]) => name)).toContain("cookies.sqlite-wal");
  let mode = 0;
  const value = readCopy(
    file,
    (copy) => {
      mode = statSync(join(temp, readdirSync(temp)[0]!)).mode & 0o777;
      return copy.prepare("select v from t").get();
    },
    temp,
  );
  expect(value).toEqual({ v: "fresh" });
  expect(mode).toBe(0o700);
  expect(files()).toEqual(before);
  expect(readdirSync(temp)).toEqual([]);
  running.close();
});

it("leaves no copy behind, whatever goes wrong, and repeats nothing of what it read", () => {
  const broken = join(dir, "broken");
  writeFileSync(broken, "secret-value ".repeat(100));
  const messages = [
    failure(() => readCopy(broken, (copy) => copy.prepare("select 1 from t").get(), temp)),
    failure(() => readCopy(join(dir, "none"), (copy) => copy.prepare("select 1 from t").get(), temp)),
  ];
  const good = join(dir, "good");
  new DatabaseSync(good).close();
  messages.push(failure(() => readCopy(good, () => {
    throw new Error("secret-value");
  }, temp)));
  for (const message of messages) {
    expect(message).toMatch(/cannot be read/);
    expect(message).not.toContain("secret");
  }
  expect(readdirSync(temp)).toEqual([]);
});

it.skipIf(process.getuid?.() === 0)("says so when the file is not to be read", () => {
  const file = join(dir, "closed");
  new DatabaseSync(file).close();
  chmodSync(file, 0);
  expect(failure(() => readCopy(file, () => 1, temp))).toMatch(/EACCES/);
  expect(existsSync(file)).toBe(true);
  expect(readdirSync(temp)).toEqual([]);
});
