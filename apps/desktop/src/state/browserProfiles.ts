// What the window says of the browser's profiles and of what an import left behind.

import type { BrowserProfile, BrowserProfiles, ImportReport, ImportSource, MissedReason } from "../../electron/bridge.cjs";
import type { Project } from "../api/protocol.gen";
import { baseName, exactNumber, plural } from "../util/format";
import { EACH_PROJECT } from "./browser";

export function profileName(profiles: BrowserProfiles, id: string): string {
  if (id === EACH_PROJECT) return "Separate for each project";
  return profiles.named.find((profile) => profile.id === id)?.name ?? "Removed profile";
}

/** Of `projectKey`: a project's name, or that of the folder of threads without one. */
export function projectName(projects: readonly Project[], key: string): string {
  const folder = /^folder:(.*)$/s.exec(key)?.[1];
  if (folder !== undefined) return baseName(folder);
  return projects.find((project) => project.id === key)?.name ?? "Removed project";
}

/** `212 sites, imported Dec 26`. `sites` is null until it is known. */
export function profileSummary({ imported }: BrowserProfile, sites: number | null): string {
  const count = sites === null ? null : sites === 0 ? "No sites yet" : countOf(sites, "site");
  const when = imported && new Date(imported.at).toLocaleDateString("en", { month: "short", day: "numeric" });
  return [count, when && `imported ${when}`].filter(Boolean).join(", ") || "…";
}

export const countOf = (count: number, what: string): string => (count < 1000 ? plural(count, what) : `${exactNumber(count)} ${what}s`);

export const sourceKey = ({ browser, profile }: ImportSource): string => `${browser} ${profile}`;

/** A name that is not taken: `Personal` for the first, then `Work`, then the browser's own. */
export function suggestedName(profiles: BrowserProfiles, source: ImportSource): string {
  const taken = new Set(profiles.named.map(({ name }) => name.toLowerCase()));
  const own = [`${source.browserName} ${source.profileName}`, source.browserName];
  const free = ["Personal", "Work", ...own].find((name) => !taken.has(name.toLowerCase()));
  if (free) return free;
  let number = 2;
  while (taken.has(`${source.browserName} ${number}`.toLowerCase())) number++;
  return `${source.browserName} ${number}`;
}

const MISSED: Record<MissedReason, (browser: string) => string> = {
  expired: () => "expired",
  apart: () => "of a container, or of a site embedded in another one",
  bound: (browser) => `bound to ${browser}, which alone can open them`,
  "no-key": (browser) => `locked with a key of ${browser} that the system keyring does not have`,
  unreadable: () => "damaged, or not to be decrypted",
  refused: () => "not valid",
};
const ORDER = Object.keys(MISSED) as MissedReason[];

/** What of an import did not come over and why, in one line each. */
export function missedLines({ missed }: ImportReport, browser: string): { count: string; text: string }[] {
  return [...missed]
    .sort((a, b) => ORDER.indexOf(a.reason) - ORDER.indexOf(b.reason))
    .map(({ reason, count }) => ({ count: exactNumber(count), text: MISSED[reason](browser) }));
}

/** Sites with what was typed in their names; those that begin with it first. */
export function filterSites(sites: readonly string[], typed: string): readonly string[] {
  const text = typed.trim().toLowerCase();
  if (text === "") return sites;
  const found = sites.filter((site) => site.includes(text));
  return [...found.filter((site) => site.startsWith(text)), ...found.filter((site) => !site.startsWith(text))];
}
