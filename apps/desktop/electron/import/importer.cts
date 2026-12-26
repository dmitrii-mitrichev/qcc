// Copies sign-ins, that is cookies, from another browser into a profile. The values never leave this
// process: the window learns the names of sites and numbers, and no error or log repeats a value.

import type { Cookies } from "electron";

import type { ImportReport, ImportSites, MissedReason } from "../bridge.cjs";
import { type Place, type Profile, findProfiles } from "./browsers.cjs";
import { chromiumHosts, marksOf, readChromium } from "./chromium.cjs";
import { type Found, type FoundCookie, bareHost, sameSiteFor, siteOfHost } from "./cookies.cjs";
import { readCopy } from "./copy.cjs";
import { firefoxHosts, readFirefox } from "./firefox.cjs";
import { Declined, type KeySource, keysFor } from "./keys.cjs";

/** As much of a session's cookies as an import needs. */
export type Jar = Pick<Cookies, "get" | "set" | "remove" | "flushStore">;

export type Chosen = "all" | readonly string[];

export function profileAt(place: Place, browser: string, profile: string): Profile {
  const found = findProfiles(place).find((each) => each.browser.id === browser && each.id === profile);
  if (!found) throw "that browser's profile is no longer there";
  return found;
}

const byName = (a: string, b: string) => a.localeCompare(b);

/** Asks for no key and opens no value. */
export function sitesIn({ browser, database }: Profile): ImportSites {
  if (browser.engine === "firefox") {
    return { sites: [...new Set(readCopy(database, firefoxHosts).map(siteOfHost))].sort(byName), bound: 0 };
  }
  const { hosts, bound } = readCopy(database, chromiumHosts);
  const sites = new Set(hosts.map(siteOfHost));
  return { sites: [...sites].sort(byName), bound: new Set(bound.map(siteOfHost).filter((site) => !sites.has(site))).size };
}

async function read(profile: Profile, chosen: Chosen, keys: Omit<KeySource, "browser" | "root">): Promise<Found> {
  const sites = chosen === "all" ? null : new Set(chosen);
  const wanted = (host: string) => sites === null || sites.has(siteOfHost(host));
  const { browser, root, database } = profile;
  if (browser.engine === "firefox") return readCopy(database, (copy) => readFirefox(copy, wanted));
  const marks = readCopy(database, (copy) => marksOf(copy, wanted));
  const found = await keysFor(marks, { ...keys, browser, root }).catch((error: unknown) => {
    if (error instanceof Declined) throw `the system did not give ${browser.name}'s key, so nothing was imported. Try again and allow it when asked`;
    throw error;
  });
  return readCopy(database, (copy) => readChromium(copy, wanted, found));
}

/** What to say when not one cookie could be carried over. */
function nothing(name: string, missed: ReadonlyMap<MissedReason, number>): string {
  if (missed.has("bound")) return `${name} has bound its cookies to itself, and no other program can open them. Nothing was imported`;
  if (missed.has("no-key")) return `the system's keyring has no key of ${name}'s, and its cookies cannot be opened without it. Nothing was imported`;
  if (missed.has("unreadable")) return `none of ${name}'s cookies could be opened. Nothing was imported`;
  return "there is nothing to import: these sites have no cookies that are still valid";
}

const urlOf = (host: string, path: string, secure: boolean) =>
  `${secure ? "https" : "http"}://${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}${path.startsWith("/") ? path : "/"}`;

/** Takes the cookies of `sites` out of the jar, so that a sign-out in the other browser arrives here too. */
async function clearSites(jar: Jar, sites: ReadonlySet<string>): Promise<void> {
  for (const { name, domain = "", path = "/" } of await jar.get({})) {
    if (sites.has(siteOfHost(domain))) await jar.remove(urlOf(bareHost(domain), path, true), name);
  }
}

function put(jar: Jar, { host, hostOnly, name, value, path, secure, httpOnly, sameSite, expires }: FoundCookie): Promise<void> {
  return jar.set({
    url: urlOf(host, "/", secure),
    // Named, it would be sent to the hosts under it as well.
    ...(!hostOnly && { domain: `.${host}` }),
    name,
    value,
    path,
    secure,
    httpOnly,
    // Always said: Electron takes silence for `lax`.
    sameSite: sameSiteFor(sameSite, secure),
    ...(expires !== null && { expirationDate: expires }),
  });
}

/**
 * Reads everything first, so that the jar is as it was when that fails. Resolves to what came over
 * and which sites it was; `open` gives the jar once there is something to put in.
 */
export async function importCookies(
  profile: Profile,
  chosen: Chosen,
  keys: Omit<KeySource, "browser" | "root">,
  open: () => Jar,
): Promise<{ report: Omit<ImportReport, "profile">; sites: ReadonlySet<string> }> {
  const { cookies, missed } = await read(profile, chosen, keys);
  const reasons = new Map<MissedReason, number>();
  const miss = (reason: MissedReason) => reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  for (const { reason } of missed) miss(reason);
  if (cookies.length === 0) throw nothing(profile.browser.name, reasons);

  const jar = open();
  const found = new Set(cookies.map(({ host }) => siteOfHost(host)));
  // A site whose cookies are there but closed to us keeps what it has here.
  const closed = new Set(missed.filter(({ reason }) => reason !== "expired" && reason !== "apart").map(({ host }) => siteOfHost(host)));
  const signedOut = chosen === "all" ? missed.map(({ host }) => siteOfHost(host)) : chosen;
  await clearSites(jar, new Set([...found, ...signedOut.filter((site) => !closed.has(site))]));

  const sites = new Set<string>();
  let count = 0;
  let session = 0;
  for (const cookie of cookies) {
    try {
      await put(jar, cookie);
      sites.add(siteOfHost(cookie.host));
      count++;
      if (cookie.expires === null) session++;
    } catch {
      miss("refused");
    }
  }
  await jar.flushStore();
  if (count === 0) throw nothing(profile.browser.name, reasons);
  return { report: { sites: sites.size, cookies: count, session, missed: [...reasons].map(([reason, number]) => ({ reason, count: number })) }, sites };
}

/** How many sites have cookies in a jar. */
export async function sitesKept(jar: Jar): Promise<number> {
  return new Set((await jar.get({})).map(({ domain = "" }) => siteOfHost(domain))).size;
}
