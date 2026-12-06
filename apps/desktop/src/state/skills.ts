import type { AgentCommand, AgentSkill, PluginInfo, Settings, SkillStatus, Thread } from "../api/protocol.gen";

export function skillOff(settings: Settings | undefined, name: string): boolean {
  return settings?.skills?.[name]?.disabled ?? false;
}

/** On is the default and is not kept. */
export function withSkillOff(settings: Settings, name: string, off: boolean): Settings {
  const skills = { ...settings.skills };
  if (off) skills[name] = { disabled: true };
  else delete skills[name];
  return { ...settings, skills };
}

export function visibleSkills(skills: readonly SkillStatus[], plugins: readonly PluginInfo[]): SkillStatus[] {
  const shown = new Set(plugins.map((plugin) => plugin.id));
  return skills.filter((skill) => shown.has(skill.plugin)).sort((a, b) => a.name.localeCompare(b.name));
}

export type ThreadSkill = {
  skill: SkillStatus;
  on: boolean;
  /** Off for every thread: the thread's choice does not count. */
  offForAll: boolean;
};

export function threadSkills(thread: Thread, skills: readonly SkillStatus[], settings: Settings | undefined): ThreadSkill[] {
  return skills.map((skill) => {
    const offForAll = skillOff(settings, skill.name);
    const chosen = skill.on_request
      ? (thread.skills_enabled ?? []).includes(skill.name)
      : !(thread.skills_disabled ?? []).includes(skill.name);
    return { skill, on: !offForAll && chosen, offForAll };
  });
}

export type OfferedSkill = {
  name: string;
  description: string;
  /** Where it is from: `qcc` for a plugin's, else as the agent says (`user`, `project`, …). */
  source: string | null;
};

/** qcc's skills the thread's sessions get, then the agent's own; each name once, qcc's first. */
export function offeredSkills(
  thread: Thread,
  skills: readonly SkillStatus[],
  settings: Settings | undefined,
  own: readonly AgentSkill[],
): OfferedSkill[] {
  const offered = new Map<string, OfferedSkill>();
  for (const { skill, on } of threadSkills(thread, skills, settings)) {
    if (on) offered.set(skill.name, { name: skill.name, description: skill.description, source: "qcc" });
  }
  for (const skill of own) {
    if (!offered.has(skill.name)) {
      offered.set(skill.name, { name: skill.name, description: skill.description, source: skill.source ?? null });
    }
  }
  return [...offered.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** An agent lists its skills among its commands too (Claude Code does); those are offered as skills. */
export function offeredCommands(commands: readonly AgentCommand[], skills: readonly OfferedSkill[]): AgentCommand[] {
  const taken = new Set(skills.map((skill) => skill.name));
  return commands.filter((command) => !taken.has(command.name)).sort((a, b) => a.name.localeCompare(b.name));
}

// ----- The Skills screen: groups, search, folds -----------------------------------------

/** The group of qcc's plugins' skills; every other group is a provider's id. */
export const QCC_GROUP = "qcc";

/** A row of the Skills screen: a plugin's skill or an agent's own. */
export type SkillEntry = {
  /** Unique in its group. */
  key: string;
  name: string;
  description: string;
  /** A plugin's skill: the plugin that offers it. */
  plugin?: string;
  /** An agent's skill: where it is from, in the agent's words (`user`, `project`, …). */
  source?: string;
  /** The skill's file, when known. */
  path: string | null;
  onRequest: boolean;
  /** Off for every thread; an agent's own are never off here. */
  off: boolean;
  /** One the agent comes with, as its provider says, not one the user has. */
  builtIn: boolean;
  /** Lowercased name, description and plugin or source, what a search looks in. */
  haystack: string;
};

function entryHaystack(...parts: (string | undefined | null)[]): string {
  return parts.filter(Boolean).join("\n").toLowerCase();
}

export function pluginSkillEntries(skills: readonly SkillStatus[], settings: Settings | undefined): SkillEntry[] {
  return skills.map((skill) => ({
    key: skill.name,
    name: skill.name,
    description: skill.description,
    plugin: skill.plugin,
    path: skill.path,
    onRequest: skill.on_request ?? false,
    off: skillOff(settings, skill.name),
    builtIn: false,
    haystack: entryHaystack(skill.name, skill.description, skill.plugin),
  }));
}

/**
 * The installed first, then the ones the agent comes with. Within each, the sources keep the
 * order the provider gave them in (the user's own first: the provider knows the agent's words for
 * where a skill is from), and the skills of one source go by name. An agent may list two skills
 * of one name from different places, so the key has the path.
 */
export function agentSkillEntries(skills: readonly AgentSkill[]): SkillEntry[] {
  const builtIn = (skill: AgentSkill) => (skill.origin === "built-in" ? 1 : 0);
  const sourceRank = new Map<string, number>();
  for (const skill of skills) {
    const source = skill.source ?? "";
    if (!sourceRank.has(source)) sourceRank.set(source, sourceRank.size);
  }
  const rank = (skill: AgentSkill) => sourceRank.get(skill.source ?? "") ?? 0;
  return [...skills]
    .sort((a, b) => builtIn(a) - builtIn(b) || rank(a) - rank(b) || a.name.localeCompare(b.name))
    .map((skill) => ({
      key: `${skill.name}\u0000${skill.path ?? ""}`,
      name: skill.name,
      description: skill.description,
      source: skill.source ?? undefined,
      path: skill.path ?? null,
      onRequest: false,
      off: false,
      builtIn: skill.origin === "built-in",
      haystack: entryHaystack(skill.name, skill.description, skill.source),
    }));
}

/** A group's rows in its two parts; `entries` keep their order, so the installed ones are first. */
export function byOrigin(entries: readonly SkillEntry[]): { installed: SkillEntry[]; builtIn: SkillEntry[] } {
  const installed: SkillEntry[] = [];
  const builtIn: SkillEntry[] = [];
  for (const entry of entries) (entry.builtIn ? builtIn : installed).push(entry);
  return { installed, builtIn };
}

/** Terms are matched each on its own, in any order. */
export function searchTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function matchingEntries(entries: readonly SkillEntry[], terms: readonly string[]): readonly SkillEntry[] {
  if (terms.length === 0) return entries;
  return entries.filter((entry) => terms.every((term) => entry.haystack.includes(term)));
}

/** While searching, a group is open when something in it matches; else as the user left it, qcc's open by default. */
export function groupOpen(id: string, folds: Readonly<Record<string, boolean>>, searching: boolean, matches: number): boolean {
  if (searching) return matches > 0;
  return folds[id] ?? id === QCC_GROUP;
}

/** A skill's file without its frontmatter, and the frontmatter's fields as written (top-level `key: value` lines). */
export function splitFrontmatter(text: string): { fields: [string, string][]; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { fields: [], body: text };
  const fields: [string, string][] = [];
  const lines = (match[1] ?? "").split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const field = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(lines[index] ?? "");
    if (!field) continue;
    let value = (field[2] ?? "").trim();
    // A folded or literal block (`>`, `|`), or a value on the indented lines under its key.
    if (/^[>|][+-]?$/.test(value) || value === "") {
      const block: string[] = [];
      while (index + 1 < lines.length && /^\s+\S/.test(lines[index + 1] ?? "")) block.push((lines[++index] ?? "").trim());
      value = block.join(value.startsWith("|") ? "\n" : " ");
    }
    fields.push([field[1] ?? "", unquote(value)]);
  }
  return { fields, body: text.slice(match[0].length).replace(/^\s*\n/, "") };
}

function unquote(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  return value;
}
