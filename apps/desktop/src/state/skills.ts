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
