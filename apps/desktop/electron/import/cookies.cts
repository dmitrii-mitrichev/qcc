// A cookie on its way from another browser into a profile of ours, and the sites they are chosen by.

import { getDomain } from "tldts";

import type { MissedReason } from "../bridge.cjs";

export type SameSite = "unspecified" | "no_restriction" | "lax" | "strict";

export type FoundCookie = {
  /** Without the dot of a domain cookie. */
  host: string;
  /** For this host alone, not for those under it. */
  hostOnly: boolean;
  name: string;
  value: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: SameSite;
  /** Seconds since 1970; null for one that ends with the browser. */
  expires: number | null;
};

/** What a browser's database gave: `missed` stays behind, by the host it was of. */
export type Found = { cookies: FoundCookie[]; missed: { host: string; reason: MissedReason }[] };

/** The hosts to be read. */
export type Wanted = (host: string) => boolean;

export const bareHost = (host: string): string => host.replace(/^\./, "").toLowerCase();

/** What one signs in to as a whole: `gitlab.com` of `docs.gitlab.com`; the host itself where there is no such domain. */
export function siteOfHost(host: string): string {
  const bare = bareHost(host);
  return getDomain(bare, { allowPrivateDomains: true }) ?? bare;
}

export const hasExpired = (expires: number | null, now = Date.now()): boolean => expires !== null && expires * 1000 <= now;

/** A site that says `SameSite=None` without `Secure` is refused by Chromium; left unsaid, it is kept to the site itself. */
export const sameSiteFor = (sameSite: SameSite, secure: boolean): SameSite =>
  sameSite === "no_restriction" && !secure ? "unspecified" : sameSite;
