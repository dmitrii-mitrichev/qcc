// Cookies of Firefox and what is made from it. They are not encrypted.

import type { DatabaseSync } from "node:sqlite";

import { type Found, type SameSite, type Wanted, bareHost, hasExpired } from "./cookies.cjs";
import { columnsOf } from "./copy.cjs";

/** From this version of the database on, times of expiry are in milliseconds. */
const MILLISECONDS_SINCE = 16;
const SAME_SITE: Record<number, SameSite> = { 0: "no_restriction", 1: "lax", 2: "strict" };

type Row = Record<"host" | "name" | "value" | "path" | "expiry" | "secure" | "httpOnly" | "sameSite" | "rawSameSite" | "attributes", unknown>;

function rowsOf(database: DatabaseSync): { rows: Row[]; milliseconds: boolean } {
  const columns = columnsOf(database, "moz_cookies");
  if (columns.size === 0) return { rows: [], milliseconds: false };
  const { user_version: version } = database.prepare("pragma user_version").get() as { user_version: number };
  const optional = (name: string) => (columns.has(name) ? name : "null");
  const rows = database
    .prepare(
      `select host, name, value, path, cast(expiry as real) as expiry, isSecure as secure, isHttpOnly as httpOnly,
              ${optional("sameSite")} as sameSite, ${optional("rawSameSite")} as rawSameSite, originAttributes as attributes
         from moz_cookies order by lastAccessed`,
    )
    .all() as Row[];
  return { rows, milliseconds: version >= MILLISECONDS_SINCE };
}

/** Versions 10 to 14 kept what the site said beside the `lax` they took it for. */
function sameSiteOf(value: unknown, raw: unknown): SameSite {
  if (value === 1 && raw === 0) return "unspecified";
  return (typeof value === "number" && SAME_SITE[value]) || "unspecified";
}

const expiresAt = (expiry: unknown, milliseconds: boolean): number | null =>
  typeof expiry !== "number" || expiry <= 0 ? null : milliseconds ? Math.floor(expiry / 1000) : expiry;

export function readFirefox(database: DatabaseSync, wanted: Wanted, now = Date.now()): Found {
  const found: Found = { cookies: [], missed: [] };
  const { rows, milliseconds } = rowsOf(database);
  for (const row of rows) {
    if (typeof row.host !== "string" || !wanted(bareHost(row.host))) continue;
    const host = bareHost(row.host);
    const { name, value, path } = row;
    // Of a container, or of a site inside another one: our pages have no such rooms, and putting
    // them all in one would mix sign-ins up.
    if (row.attributes !== "") {
      found.missed.push({ host, reason: "apart" });
      continue;
    }
    if (host === "" || typeof name !== "string" || typeof value !== "string" || typeof path !== "string") {
      found.missed.push({ host, reason: "unreadable" });
      continue;
    }
    const expires = expiresAt(row.expiry, milliseconds);
    if (hasExpired(expires, now)) {
      found.missed.push({ host, reason: "expired" });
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
      sameSite: sameSiteOf(row.sameSite, row.rawSameSite),
      expires,
    });
  }
  return found;
}

/** The hosts with cookies that can be carried over. No value is looked at. */
export function firefoxHosts(database: DatabaseSync, now = Date.now()): string[] {
  const { rows, milliseconds } = rowsOf(database);
  const hosts = rows
    .filter(({ host, attributes, expiry }) => typeof host === "string" && attributes === "" && !hasExpired(expiresAt(expiry, milliseconds), now))
    .map(({ host }) => bareHost(host as string));
  return [...new Set(hosts)];
}
