// Which sites agents may use in the in-app browser. The answers come from the window's page only:
// neither the daemon nor the CLI has a way to give one, and they are kept apart from the settings
// agents can change. An agent with a shell could still edit the file: this keeps agents from
// mistakes and from what a page talks them into, not from a hostile process of the same user.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { SiteAnswer, SitePermission } from "./bridge.cjs";
import { isLoopbackHost } from "./shared.mjs";

/** `https://example.com`, `http://192.168.1.5:8080`; null for what is no site, such as `about:blank`. */
export function siteOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const { protocol, origin } = new URL(url);
  return protocol === "http:" || protocol === "https:" ? origin : null;
}

/** This machine's own pages, and a blank one. */
export function isFree(url: string): boolean {
  if (url === "" || url === "about:blank") return true;
  const site = siteOf(url);
  return site !== null && isLoopbackHost(new URL(site).hostname);
}

/** The site itself, or the same host over TLS: sites send who comes without it there. */
function covers(allowed: string, site: string): boolean {
  return allowed === site || (allowed.startsWith("http://") && !/:\d+$/.test(allowed) && site === allowed.replace("http:", "https:"));
}

type Rules = Record<string, string[]>;

function parse(text: string): Rules {
  const { always } = JSON.parse(text) as { always?: unknown };
  const rules: Rules = {};
  if (!always || typeof always !== "object") return rules;
  for (const [profile, sites] of Object.entries(always)) {
    if (!Array.isArray(sites)) continue;
    const known = sites.filter((site): site is string => typeof site === "string" && siteOf(site) === site);
    if (known.length > 0) rules[profile] = known;
  }
  return rules;
}

export class Permissions {
  private always: Rules = {};
  /** Until the app closes. */
  private readonly threads = new Map<string, Set<string>>();

  constructor(private readonly file: string) {
    try {
      this.always = parse(readFileSync(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`${file} is not readable, no site is allowed:`, error);
    }
  }

  allows(thread: string, profile: string, url: string): boolean {
    if (isFree(url)) return true;
    const site = siteOf(url);
    if (site === null) return false;
    return [...(this.always[profile] ?? []), ...(this.threads.get(thread) ?? [])].some((allowed) => covers(allowed, site));
  }

  allow(thread: string, profile: string, site: string, answer: Exclude<SiteAnswer, "deny">): void {
    if (siteOf(site) !== site) throw `not a site: ${site}`;
    if (answer === "thread") {
      this.threads.set(thread, new Set(this.threads.get(thread)).add(site));
      return;
    }
    this.always = { ...this.always, [profile]: [...new Set([...(this.always[profile] ?? []), site])].sort() };
    this.save();
  }

  /** What holds for a thread, for the user to see and take back. */
  list(thread: string, profile: string): SitePermission[] {
    return [
      ...(this.always[profile] ?? []).map((site) => ({ site, scope: "always" as const })),
      ...[...(this.threads.get(thread) ?? [])].sort().map((site) => ({ site, scope: "thread" as const })),
    ];
  }

  revoke(thread: string, profile: string, { site, scope }: SitePermission): void {
    if (scope === "thread") {
      this.threads.get(thread)?.delete(site);
      return;
    }
    const { [profile]: sites = [], ...others } = this.always;
    const kept = sites.filter((each) => each !== site);
    this.always = kept.length > 0 ? { ...others, [profile]: kept } : others;
    this.save();
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const written = `${this.file}.new`;
    writeFileSync(written, `${JSON.stringify({ always: this.always }, null, 2)}\n`, { mode: 0o600 });
    renameSync(written, this.file);
  }
}
