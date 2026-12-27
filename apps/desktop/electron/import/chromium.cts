// Cookies of Chrome and its relatives. The values are encrypted; how is said by the first three
// bytes of each, and where the key comes from depends on the system (`keys.cts`).

import { createDecipheriv, createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { type Found, type SameSite, type Wanted, bareHost, hasExpired } from "./cookies.cjs";
import { columnsOf } from "./copy.cjs";

export type Cipher = "cbc" | "gcm";
export type Key = { cipher: Cipher; key: Buffer };
/** By the mark of the values they open. Several, where it is not known which one was used. */
export type Keys = ReadonlyMap<string, readonly Key[]>;

/** Bound to the browser itself, by app-bound encryption on Windows or the secret portal in a Linux sandbox. */
const BOUND = new Set(["v12", "v20"]);
/** Times count from 1601. */
const EPOCH_SECONDS = 11_644_473_600;
/** From this version of the database on, a value begins with a hash of its host. */
const HASHED_SINCE = 24;
const HASH_BYTES = 32;
const SAME_SITE: Record<number, SameSite> = { 0: "no_restriction", 1: "lax", 2: "strict" };
const CBC_IV = Buffer.alloc(16, " ");
const GCM_NONCE = 12;
const GCM_TAG = 16;

type Row = Record<"host" | "name" | "value" | "sealed" | "path" | "expires" | "secure" | "httpOnly" | "sameSite" | "within", unknown>;

function rowsOf(database: DatabaseSync): { rows: Row[]; version: number } {
  const columns = columnsOf(database, "cookies");
  // A database Chromium found damaged is emptied, tables and all.
  if (columns.size === 0) return { rows: [], version: 0 };
  const meta = database.prepare("select value from meta where key = 'version'").get() as { value: unknown } | undefined;
  const rows = database
    .prepare(
      // The times are beyond what a JavaScript number holds exactly.
      `select host_key as host, name, value, encrypted_value as sealed, path, expires_utc / 1000000 as expires, is_secure as secure,
              is_httponly as httpOnly, ${columns.has("samesite") ? "samesite" : "-1"} as sameSite,
              ${columns.has("top_frame_site_key") ? "top_frame_site_key" : "''"} as within
         from cookies order by last_access_utc`,
    )
    .all() as Row[];
  return { rows, version: Number(meta?.value) || 0 };
}

const markOf = (sealed: unknown): string | null =>
  sealed instanceof Uint8Array && sealed.length > 0 ? Buffer.from(sealed.subarray(0, 3)).toString("latin1") : null;

const expiresAt = (expires: unknown): number | null =>
  typeof expires !== "number" || expires <= 0 ? null : expires - EPOCH_SECONDS;

function unseal(sealed: Buffer, { cipher, key }: Key): Buffer | null {
  try {
    if (cipher === "cbc") {
      const decipher = createDecipheriv("aes-128-cbc", key, CBC_IV);
      return Buffer.concat([decipher.update(sealed), decipher.final()]);
    }
    if (sealed.length < GCM_NONCE + GCM_TAG) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, GCM_NONCE), { authTagLength: GCM_TAG });
    decipher.setAuthTag(sealed.subarray(-GCM_TAG));
    return Buffer.concat([decipher.update(sealed.subarray(GCM_NONCE, -GCM_TAG)), decipher.final()]);
  } catch {
    return null;
  }
}

/** Null when the key is not the one. One wrong key in 256 seems to open a value, so what comes out is looked at. */
export function openValue(sealed: Uint8Array, key: Key, host: string, version: number): string | null {
  let opened = unseal(Buffer.from(sealed.subarray(3)), key);
  if (!opened) return null;
  if (version >= HASHED_SINCE) {
    const hash = createHash("sha256").update(host).digest();
    if (!opened.subarray(0, HASH_BYTES).equals(hash)) return null;
    opened = opened.subarray(HASH_BYTES);
  }
  try {
    const value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(opened);
    return /[\u0000-\u0008\u000a-\u001f\u007f]/.test(value) ? null : value;
  } catch {
    return null;
  }
}

/** Of the keys for one mark, the one that opens the most. */
function fitting(rows: readonly Row[], mark: string, keys: Keys, version: number): Key | null {
  const candidates = keys.get(mark) ?? [];
  if (candidates.length < 2) return candidates[0] ?? null;
  const sealed = rows.filter((row) => markOf(row.sealed) === mark);
  const opened = candidates.map((key) => sealed.filter((row) => openValue(row.sealed as Uint8Array, key, String(row.host), version) !== null).length);
  return candidates[opened.indexOf(Math.max(...opened))]!;
}

export function readChromium(database: DatabaseSync, wanted: Wanted, keys: Keys, now = Date.now()): Found {
  const found: Found = { cookies: [], missed: [] };
  const { rows, version } = rowsOf(database);
  const chosen = new Map([...keys.keys()].map((mark) => [mark, fitting(rows, mark, keys, version)]));
  for (const row of rows) {
    if (typeof row.host !== "string" || !wanted(bareHost(row.host))) continue;
    const host = bareHost(row.host);
    const { name, path } = row;
    const miss = (reason: Found["missed"][number]["reason"]) => void found.missed.push({ host, reason });
    if (row.within !== "") {
      miss("apart");
      continue;
    }
    const expires = expiresAt(row.expires);
    if (hasExpired(expires, now)) {
      miss("expired");
      continue;
    }
    const mark = markOf(row.sealed);
    let value: unknown = row.value;
    if (mark !== null) {
      const key = chosen.get(mark);
      if (!key) {
        miss(BOUND.has(mark) ? "bound" : /^v1[01]$/.test(mark) ? "no-key" : "unreadable");
        continue;
      }
      value = openValue(row.sealed as Uint8Array, key, row.host, version);
    }
    if (host === "" || typeof name !== "string" || typeof path !== "string" || typeof value !== "string") {
      miss("unreadable");
      continue;
    }
    found.cookies.push({
      host,
      hostOnly: !row.host.startsWith("."),
      name,
      value,
      path,
      secure: row.secure === 1,
      httpOnly: row.httpOnly === 1,
      sameSite: (typeof row.sameSite === "number" && SAME_SITE[row.sameSite]) || "unspecified",
      expires,
    });
  }
  return found;
}

export type ChromiumHosts = {
  hosts: string[];
  /** Hosts all of whose cookies only the browser itself can open. */
  bound: string[];
};

/** The hosts with cookies that can be carried over. Nothing is decrypted. */
export function chromiumHosts(database: DatabaseSync, now = Date.now()): ChromiumHosts {
  const open = new Set<string>();
  const bound = new Set<string>();
  for (const { host, sealed, within, expires } of rowsOf(database).rows) {
    if (typeof host !== "string" || within !== "" || hasExpired(expiresAt(expires), now)) continue;
    (BOUND.has(markOf(sealed) ?? "") ? bound : open).add(bareHost(host));
  }
  return { hosts: [...open], bound: [...bound].filter((host) => !open.has(host)) };
}

/** How the values of the wanted hosts are encrypted, to ask for no key that is not needed. */
export function marksOf(database: DatabaseSync, wanted: Wanted): ReadonlySet<string> {
  const marks = rowsOf(database)
    .rows.filter(({ host, within }) => typeof host === "string" && within === "" && wanted(bareHost(host)))
    .map(({ sealed }) => markOf(sealed));
  return new Set(marks.filter((mark) => mark !== null));
}
