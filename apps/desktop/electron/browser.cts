// What the window's page may ask about the browser's profiles, imports and permissions. Agents have
// no way here: these commands come only from the app's own page.

import type { AgentRule, AllowedSite, ImportReport, ImportSource, SitePermission } from "./bridge.cjs";
import type { Guests } from "./guests.cjs";
import { type Place as BrowserPlace, findProfiles, sourceOf } from "./import/browsers.cjs";
import { type Chosen, importCookies, profileAt, sitesIn, sitesKept } from "./import/importer.cjs";
import { siteOfHost } from "./import/cookies.cjs";
import type { Permissions, Place } from "./permissions.cjs";
import { browserPartition } from "./policy.cjs";
import type { Profiles } from "./profiles.cjs";
import { EACH_PROJECT, cookieJar } from "./shared.mjs";

type Args = Record<string, unknown>;

/** No project is involved in a named profile's jar. */
const ownJar = (profile: string) => cookieJar(profile, "");

function text(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value === "") throw `${key} is not a text`;
  return value;
}

function chosenSites(value: unknown): Chosen {
  if (value === "all") return "all";
  if (Array.isArray(value) && value.length > 0 && value.every((site) => typeof site === "string")) return value as string[];
  throw "no sites are chosen";
}

/** What an agent is told that may not use pages with this profile; null if it may. */
export function closedText(profiles: Profiles, profile: string): string | null {
  const closed = profiles.closedTo(profile);
  if (closed === null) return null;
  const rest = "Do not try to go around that: check in another way, or say in your reply what you could not check";
  return closed === "all"
    ? `the user has turned the browser off for agents (Settings → Browser). ${rest}`
    : `this thread's page uses the browser profile “${profiles.nameOf(profile)}”, which the user has closed to agents, for every site ` +
        `and for this computer's pages too. Only the user can choose another profile for the page. ${rest}`;
}

export function profileCommands(
  profiles: Profiles,
  permissions: Permissions,
  guests: Guests,
  computer: BrowserPlace,
): Record<string, (args: Args) => unknown> {
  let importing = false;

  const placeOf = (args: Args): Place => {
    const [thread, project] = [text(args, "thread"), text(args, "project")];
    return { thread, project, profile: profiles.of(thread, project) };
  };

  async function eraseProfile(id: string): Promise<void> {
    profiles.remove(id, browserPartition(ownJar(id)));
    permissions.forget(id);
    await guests.erase(ownJar(id));
  }

  async function runImport(args: Args): Promise<ImportReport> {
    const profile = profileAt(computer, text(args, "browser"), text(args, "profile"));
    const chosen = chosenSites(args.sites);
    // `into`: a profile to be brought up to date; else a new one, there only once it has something in it.
    const into = args.into === null ? null : text(args, "into");
    if (into !== null) profiles.find(into);
    const name = into === null ? profiles.checkName(text(args, "name")) : "";
    const id = into ?? profiles.newId();
    if (id === EACH_PROJECT) throw "cookies are imported into a profile with a name";
    const jar = ownJar(id);
    let opened = false;
    try {
      const { report, sites } = await importCookies(profile, chosen, computer, () => {
        opened = true;
        return guests.session(jar).cookies;
      });
      if (into === null) profiles.add(name, id, { from: sourceOf(profile), sites: chosen, at: new Date().toISOString() });
      else profiles.setImported(id, sourceOf(profile), chosen);
      guests.reload(jar, (host) => sites.has(siteOfHost(host)));
      return { ...report, profile: id };
    } catch (error) {
      // Of no profile, or of one deleted meanwhile: nobody could ever erase it.
      if (opened && !profiles.all.named.some((each) => each.id === id)) await guests.erase(jar).catch(() => {});
      throw error;
    }
  }

  return {
    browser_profiles: () => profiles.all,
    browser_choose_profile: (args) => {
      const [thread, project, profile] = [text(args, "thread"), text(args, "project"), text(args, "profile")];
      if (args.scope === "project") profiles.chooseForProject(thread, project, profile);
      else profiles.choose(thread, project, profile);
    },
    browser_forget_threads: (args) => {
      if (Array.isArray(args.threads)) profiles.forgetThreads(args.threads.filter((thread) => typeof thread === "string"));
    },
    browser_new_profile: (args) => profiles.add(text(args, "name")),
    browser_rename_profile: (args) => profiles.rename(text(args, "profile"), text(args, "name")),
    browser_default_profile: (args) => profiles.setDefault(text(args, "profile")),
    browser_profile_agents: (args) => {
      const agents = text(args, "agents");
      if (agents !== "ask" && agents !== "never") throw "no such rule";
      profiles.setAgents(text(args, "profile"), agents satisfies AgentRule);
    },
    browser_delete_profile: (args) => eraseProfile(text(args, "profile")),
    browser_set: ({ agents, links, size }) => profiles.set({ agents, links, size }),
    /** By the profile's id, how many sites have cookies there. */
    browser_profile_sites: async (): Promise<Record<string, number>> =>
      Object.fromEntries(await Promise.all(profiles.all.named.map(async ({ id }) => [id, await sitesKept(guests.session(ownJar(id)).cookies)] as const))),

    browser_import_sources: (): ImportSource[] => findProfiles(computer).map(sourceOf),
    browser_import_sites: (args) => sitesIn(profileAt(computer, text(args, "browser"), text(args, "profile"))),
    browser_import: async (args) => {
      if (importing) throw "an import is running already";
      importing = true;
      try {
        return await runImport(args);
      } finally {
        importing = false;
      }
    },

    browser_sites: (args) => permissions.list(placeOf(args)),
    browser_revoke_site: (args) => {
      const scope: SitePermission["scope"] = args.scope === "always" ? "always" : "thread";
      permissions.revoke(placeOf(args), { site: text(args, "site"), scope });
    },
    browser_allowed_sites: (): AllowedSite[] => permissions.listAll(),
    browser_disallow_site: (args) =>
      permissions.revoke({ thread: "", project: text(args, "project"), profile: text(args, "profile") }, { site: text(args, "site"), scope: "always" }),
  };
}
