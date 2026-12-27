// The browser's profiles and what the user has set for it. Only the window's page can change any of
// this: it is kept apart from the daemon's settings, which agents can reach.

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { AgentRule, BrowserProfile, BrowserProfiles, ImportSource, LinkRule } from "./bridge.cjs";
import { EACH_PROJECT, chosenProfile } from "./shared.mjs";

const MAX_NAME = 60;
const LINKS: readonly LinkRule[] = ["local", "all", "none"];
const SIZES: readonly BrowserProfiles["size"][] = ["fit", "desktop", "tablet", "phone"];

const FRESH: BrowserProfiles = { named: [], default: EACH_PROJECT, projects: {}, threads: {}, agents: true, links: "local", size: "desktop" };

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function parseImported(value: unknown): BrowserProfile["imported"] {
  if (!isObject(value) || !isObject(value.from) || !isText(value.at)) return null;
  const { browser, browserName, profile, profileName } = value.from;
  if (!isText(browser) || !isText(browserName) || !isText(profile) || !isText(profileName)) return null;
  const sites = Array.isArray(value.sites) ? value.sites.filter(isText) : "all";
  return { from: { browser, browserName, profile, profileName }, sites, at: value.at };
}

/** Whatever is malformed is left out; a rule that is not understood is the strict one. */
export function parseProfiles(value: unknown): BrowserProfiles {
  if (!isObject(value)) return FRESH;
  const named = (Array.isArray(value.named) ? value.named : []).flatMap((each: unknown): BrowserProfile[] => {
    if (!isObject(each) || !isText(each.id) || !/^[0-9a-f]{12}$/.test(each.id) || !isText(each.name)) return [];
    const look = typeof each.look === "number" ? each.look : 0;
    return [{ id: each.id, name: each.name, look, agents: each.agents === "ask" ? "ask" : "never", imported: parseImported(each.imported) }];
  });
  const known = new Set([EACH_PROJECT, ...named.map(({ id }) => id)]);
  const choices = (record: unknown) =>
    Object.fromEntries(Object.entries(isObject(record) ? record : {}).filter((entry): entry is [string, string] => known.has(entry[1] as string)));
  return {
    named,
    default: known.has(value.default as string) ? (value.default as string) : FRESH.default,
    projects: choices(value.projects),
    threads: choices(value.threads),
    agents: value.agents !== false,
    links: LINKS.find((each) => each === value.links) ?? FRESH.links,
    size: SIZES.find((each) => each === value.size) ?? FRESH.size,
  };
}

const without = <T,>(record: Readonly<Record<string, T>>, gone: (key: string, value: T) => boolean): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([key, value]) => !gone(key, value)));

export class Profiles {
  private kept: BrowserProfiles = FRESH;
  /** Partitions of removed profiles, whose files are deleted when nothing holds them any more. */
  private erase: string[] = [];

  /** `changed` hears of every change, once it is kept. */
  constructor(
    private readonly file: string,
    private readonly changed: () => void,
  ) {
    let written: string;
    try {
      written = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return;
    }
    try {
      const value = JSON.parse(written) as unknown;
      this.kept = parseProfiles(value);
      if (isObject(value) && Array.isArray(value.erase)) this.erase = value.erase.filter(isText);
    } catch {
      // Kept aside: the next change would write over the only list of the profiles there are.
      renameSync(file, `${file}.broken`);
      console.error(`${file} is not readable; it is ${file}.broken now`);
    }
  }

  get all(): BrowserProfiles {
    return this.kept;
  }

  of(thread: string | null, project: string): string {
    return chosenProfile(this.kept, thread, project);
  }

  /** Null for "Separate for each project". */
  find(id: string): BrowserProfile | null {
    if (id === EACH_PROJECT) return null;
    const profile = this.kept.named.find((each) => each.id === id);
    if (!profile) throw "there is no such profile any more";
    return profile;
  }

  nameOf(id: string): string {
    return id === EACH_PROJECT ? "Separate for each project" : (this.kept.named.find((each) => each.id === id)?.name ?? "a removed profile");
  }

  /** Why no agent may use a page with this profile, whatever its site; null if one may. */
  closedTo(id: string): "all" | "profile" | null {
    if (!this.kept.agents) return "all";
    return this.kept.named.find((each) => each.id === id)?.agents === "never" ? "profile" : null;
  }

  newId(): string {
    return randomBytes(6).toString("hex");
  }

  /** The name as it will be kept; throws when it cannot be given. */
  checkName(name: string, own: string | null = null): string {
    const clean = name.replace(/\s+/g, " ").trim();
    if (clean === "") throw "a profile needs a name";
    if (clean.length > MAX_NAME) throw `a name has at most ${MAX_NAME} characters`;
    const same = (other: string) => other.toLowerCase() === clean.toLowerCase();
    if (same(this.nameOf(EACH_PROJECT)) || this.kept.named.some((each) => each.id !== own && same(each.name))) {
      throw `there is a profile named “${clean}” already`;
    }
    return clean;
  }

  add(name: string, id = this.newId(), imported: BrowserProfile["imported"] = null): string {
    const looks = new Set(this.kept.named.map(({ look }) => look));
    let look = 0;
    while (looks.has(look)) look++;
    this.keep({ named: [...this.kept.named, { id, name: this.checkName(name), look, agents: "ask", imported }] });
    return id;
  }

  private change(id: string, patch: Partial<BrowserProfile>): void {
    this.find(id);
    if (id === EACH_PROJECT) throw "this profile cannot be changed";
    this.keep({ named: this.kept.named.map((each) => (each.id === id ? { ...each, ...patch } : each)) });
  }

  rename(id: string, name: string): void {
    this.change(id, { name: this.checkName(name, id) });
  }

  setAgents(id: string, agents: AgentRule): void {
    this.change(id, { agents });
  }

  setImported(id: string, from: ImportSource, sites: "all" | readonly string[]): void {
    this.change(id, { imported: { from, sites, at: new Date().toISOString() } });
  }

  setDefault(id: string): void {
    this.find(id);
    this.keep({ default: id });
  }

  /** For one thread. The profile it would have anyway is no choice: it goes on following the project. */
  choose(thread: string, project: string, id: string): void {
    this.find(id);
    const others = without(this.kept.threads, (key) => key === thread);
    const follows = chosenProfile(this.kept, null, project) === id;
    this.keep({ threads: follows ? others : { ...others, [thread]: id } });
  }

  /** For a project, and for the thread it was said in; other threads with a choice of their own keep it. */
  chooseForProject(thread: string, project: string, id: string): void {
    this.find(id);
    this.keep({ projects: { ...this.kept.projects, [project]: id }, threads: without(this.kept.threads, (key) => key === thread) });
  }

  forgetThreads(threads: readonly string[]): void {
    const gone = new Set(threads);
    if (threads.some((thread) => thread in this.kept.threads)) this.keep({ threads: without(this.kept.threads, (key) => gone.has(key)) });
  }

  set({ agents, links, size }: { agents?: unknown; links?: unknown; size?: unknown }): void {
    if (agents !== undefined && typeof agents !== "boolean") throw "agents is not a switch";
    const [link, wide] = [LINKS.find((each) => each === links), SIZES.find((each) => each === size)];
    if (links !== undefined && !link) throw "no such choice of links";
    if (size !== undefined && !wide) throw "no such size";
    this.keep({ ...(agents !== undefined && { agents }), ...(link && { links: link }), ...(wide && { size: wide }) });
  }

  /** Whoever used it goes back to what they would have without it. `partition` holds its cookies. */
  remove(id: string, partition: string): void {
    this.find(id);
    if (id === EACH_PROJECT) throw "this profile is always there";
    this.erase = [...this.erase, partition];
    this.keep({
      named: this.kept.named.filter((each) => each.id !== id),
      default: this.kept.default === id ? EACH_PROJECT : this.kept.default,
      projects: without(this.kept.projects, (_, chosen) => chosen === id),
      threads: without(this.kept.threads, (_, chosen) => chosen === id),
    });
  }

  /** Deletes what removed profiles left on the disk. Only before any of the sessions is opened. */
  sweep(folderOf: (partition: string) => string | null): void {
    if (this.erase.length === 0) return;
    const left = this.erase.filter((partition) => {
      const folder = folderOf(partition);
      if (folder === null) return false;
      try {
        rmSync(folder, { recursive: true, force: true });
        return false;
      } catch {
        return true;
      }
    });
    this.erase = left;
    this.write();
  }

  private keep(patch: Partial<BrowserProfiles>): void {
    const before = this.kept;
    this.kept = { ...before, ...patch };
    try {
      this.write();
    } catch (error) {
      this.kept = before;
      throw error;
    }
    this.changed();
  }

  private write(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const written = `${this.file}.new`;
    writeFileSync(written, `${JSON.stringify({ ...this.kept, erase: this.erase }, null, 2)}\n`, { mode: 0o600 });
    renameSync(written, this.file);
  }
}
