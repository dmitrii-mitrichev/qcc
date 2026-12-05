// The project is never carried over from the last thread: the dialog is in a project only when
// opened from one. Directories are remembered apart for threads outside projects and per project.

import type { ModelInfo, Project, ProjectId, ProviderId, Settings } from "../api/protocol.gen";
import { effortFor } from "./models";

/** What was chosen for one agent; a model or effort means nothing to another agent. */
export type AgentChoice = {
  model: string | null;
  effort: string | null;
  /** Empty: the agent's default. */
  mode: string;
};

export type NewThreadMemory = {
  provider?: string;
  /** The last choice made for each agent. */
  agents?: Record<ProviderId, AgentChoice>;
  /** The directory of the last thread started outside a project. */
  cwd?: string;
  /** The folder last used in each project. */
  folders?: Record<ProjectId, string>;
};

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/**
 * Earlier versions saved the last project and its directory under `cwd`; that directory becomes
 * the project's folder rather than the one for threads outside projects.
 */
export function readNewThreadMemory(raw: unknown): NewThreadMemory {
  if (!raw || typeof raw !== "object") return {};
  const value = raw as Record<string, unknown>;
  const memory: NewThreadMemory = { provider: text(value.provider) };
  const agents: Record<ProviderId, AgentChoice> = {};
  if (value.agents && typeof value.agents === "object") {
    for (const [agent, choice] of Object.entries(value.agents as Record<string, unknown>)) {
      if (choice && typeof choice === "object") agents[agent] = readChoice(choice as Record<string, unknown>);
    }
  }
  // Earlier versions kept one flat choice, made for the last thread's agent.
  if (memory.provider && !(memory.provider in agents) && (value.model || value.effort || value.mode)) {
    agents[memory.provider] = readChoice(value);
  }
  if (Object.keys(agents).length > 0) memory.agents = agents;
  const folders: Record<ProjectId, string> = {};
  if (value.folders && typeof value.folders === "object") {
    for (const [project, folder] of Object.entries(value.folders as Record<string, unknown>)) {
      if (typeof folder === "string") folders[project] = folder;
    }
  }
  const legacyProject = text(value.project);
  const cwd = text(value.cwd);
  if (legacyProject) {
    if (cwd && !(legacyProject in folders)) folders[legacyProject] = cwd;
  } else if (cwd) {
    memory.cwd = cwd;
  }
  if (Object.keys(folders).length > 0) memory.folders = folders;
  return memory;
}

function readChoice(value: Record<string, unknown>): AgentChoice {
  return { model: text(value.model) || null, effort: text(value.effort) || null, mode: text(value.mode) ?? "" };
}

/** The agent the dialog starts with: the default from the settings, else the last one used. */
export function startingProvider(
  memory: NewThreadMemory,
  settings: Settings | undefined,
  pickable: readonly { id: ProviderId }[],
): ProviderId | undefined {
  const wanted = settings?.default_provider ?? memory.provider;
  return (pickable.find((candidate) => candidate.id === wanted) ?? pickable[0])?.id;
}

/**
 * What the dialog offers for an agent: the last choice made for it, else its defaults from the
 * settings. A remembered model the agent no longer lists is dropped once its list is known, so
 * a thread does not fail to start on it; a model typed in the dialog is sent as it is.
 */
export function agentChoice(
  memory: NewThreadMemory,
  settings: Settings | undefined,
  provider: ProviderId,
  models: { loading: boolean; items: readonly ModelInfo[]; error: string | null } | undefined,
): AgentChoice {
  const remembered = memory.agents?.[provider];
  if (!remembered) {
    const defaults = settings?.providers?.[provider];
    return { model: defaults?.model ?? null, effort: defaults?.effort ?? null, mode: defaults?.permission_mode ?? "" };
  }
  const listed = models && !models.loading && !models.error && models.items.length > 0;
  if (!listed || !remembered.model || models.items.some((model) => model.id === remembered.model)) return remembered;
  return { ...remembered, model: null, effort: effortFor(models.items, null, remembered.effort) };
}

export function newThreadStart(
  memory: NewThreadMemory,
  preset: ProjectId | undefined,
  projects: readonly Project[],
): { project: ProjectId | null; cwd: string } {
  const project = preset ? projects.find((candidate) => candidate.id === preset) : undefined;
  if (!project) return { project: null, cwd: memory.cwd ?? "" };
  const folder = memory.folders?.[project.id];
  return {
    project: project.id,
    cwd: folder && project.folders.includes(folder) ? folder : (project.folders[0] ?? ""),
  };
}

export function rememberNewThread(
  previous: NewThreadMemory,
  started: AgentChoice & {
    provider: ProviderId;
    project: Project | undefined;
    cwd: string;
  },
): NewThreadMemory {
  const next: NewThreadMemory = {
    ...previous,
    provider: started.provider,
    agents: {
      ...previous.agents,
      [started.provider]: { model: started.model, effort: started.effort, mode: started.mode },
    },
  };
  if (!started.project) {
    next.cwd = started.cwd;
  } else if (started.project.folders.includes(started.cwd)) {
    next.folders = { ...previous.folders, [started.project.id]: started.cwd };
  }
  // A one-off directory picked inside a project ("Another directory…") is neither the
  // project's folder nor a choice for threads outside projects, so it is not remembered.
  return next;
}
