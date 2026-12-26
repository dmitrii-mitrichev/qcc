// Browsers that never were: databases of cookies, as the real ones write them, for the tests.

import { createCipheriv, createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Seconds since 1970. */
export const NOW = 1_798_000_000;
export const LATER = NOW + 86_400;

export type FirefoxRow = {
  host: string;
  name?: string;
  value?: unknown;
  path?: string;
  expiry?: number;
  secure?: number;
  httpOnly?: number;
  sameSite?: number;
  rawSameSite?: number;
  attributes?: string;
};

function made(file: string, sql: string): DatabaseSync {
  mkdirSync(dirname(file), { recursive: true });
  const database = new DatabaseSync(file);
  database.exec(sql);
  return database;
}

/** `expiry` is in seconds here, whatever the version keeps. */
export function firefoxDatabase(file: string, rows: readonly FirefoxRow[], version = 17): void {
  const raw = version >= 10 && version <= 14;
  const database = made(
    file,
    `pragma user_version = ${version};
     create table moz_cookies (id INTEGER PRIMARY KEY, originAttributes TEXT NOT NULL DEFAULT '', name TEXT, value TEXT, host TEXT, path TEXT,
       expiry INTEGER, lastAccessed INTEGER, creationTime INTEGER, isSecure INTEGER, isHttpOnly INTEGER, inBrowserElement INTEGER DEFAULT 0,
       sameSite INTEGER DEFAULT 0, ${raw ? "rawSameSite INTEGER DEFAULT 0," : ""} schemeMap INTEGER DEFAULT 0
       ${version >= 15 ? ", isPartitionedAttributeSet INTEGER DEFAULT 0" : ""} ${version >= 17 ? ", updateTime INTEGER" : ""});`,
  );
  const insert = database.prepare(
    `insert into moz_cookies (originAttributes, name, value, host, path, expiry, lastAccessed, isSecure, isHttpOnly, sameSite ${raw ? ", rawSameSite" : ""})
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ? ${raw ? ", ?" : ""})`,
  );
  rows.forEach((row, at) => {
    const { host, name = "sid", value = "v", path = "/", expiry = LATER, secure = 1, httpOnly = 1, sameSite = 1, rawSameSite = 1, attributes = "" } = row;
    const kept = version >= 16 ? expiry * 1000 : expiry;
    insert.run(attributes, name, value as string, host, path, kept, at, secure, httpOnly, sameSite, ...(raw ? [rawSameSite] : []));
  });
  database.close();
}

export type ChromiumRow = {
  host: string;
  name?: string;
  /** Kept as it is, or in `sealed` form. */
  plain?: string;
  sealed?: Uint8Array;
  path?: string;
  /** Null for one that ends with the browser. */
  expires?: number | null;
  secure?: number;
  httpOnly?: number;
  sameSite?: number;
  within?: string;
};

export const passwordKey = (password: string, rounds = 1): Buffer => pbkdf2Sync(password, "saltysalt", rounds, 16, "sha1");

const withHash = (host: string, value: string | Buffer, version: number): Buffer =>
  Buffer.concat([version >= 24 ? createHash("sha256").update(host).digest() : Buffer.alloc(0), Buffer.from(value as string)]);

export function sealCbc(mark: string, key: Buffer, host: string, value: string | Buffer, version = 24): Buffer {
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
  return Buffer.concat([Buffer.from(mark), cipher.update(withHash(host, value, version)), cipher.final()]);
}

export function sealGcm(key: Buffer, host: string, value: string, version = 24): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const sealed = Buffer.concat([cipher.update(withHash(host, value, version)), cipher.final()]);
  return Buffer.concat([Buffer.from("v10"), nonce, sealed, cipher.getAuthTag()]);
}

export function chromiumDatabase(file: string, rows: readonly ChromiumRow[], version = 24): void {
  const database = made(
    file,
    `create table meta (key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);
     create table cookies (creation_utc INTEGER, host_key TEXT, top_frame_site_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT,
       expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, last_access_utc INTEGER, has_expires INTEGER, is_persistent INTEGER,
       samesite INTEGER, source_scheme INTEGER, source_port INTEGER);`,
  );
  database.prepare("insert into meta values ('version', ?)").run(String(version));
  const insert = database.prepare(
    `insert into cookies (host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite, top_frame_site_key, last_access_utc)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  rows.forEach((row, at) => {
    const { host, name = "sid", plain = "", sealed = Buffer.alloc(0), path = "/", expires = LATER, secure = 1, httpOnly = 1, sameSite = 1, within = "" } = row;
    const kept = expires === null ? 0n : (BigInt(expires) + 11_644_473_600n) * 1_000_000n;
    insert.run(host, name, plain, sealed, path, kept, secure, httpOnly, sameSite, within, at);
  });
  database.close();
}

export function textFile(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}
