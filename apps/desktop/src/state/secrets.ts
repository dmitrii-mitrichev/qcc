// Secrets as the app shows them: names and scopes only. The daemon never sends a value
// here, and the app sends one only to store it.

import type { Project, ProjectId, SecretInfo, SecretScope } from "../api/protocol.gen";

export const SECRET_NAME_MAX = 128;

/** Why `name` cannot be a secret's name, or null if it can: the daemon checks the same. */
export function secretNameProblem(name: string): string | null {
  if (!name) return "Give it a name.";
  if (name.length > SECRET_NAME_MAX) return `At most ${SECRET_NAME_MAX} characters.`;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    return "Letters, digits and _, not starting with a digit: it becomes an environment variable.";
  }
  return null;
}

export function sameScope(a: SecretScope, b: SecretScope): boolean {
  return a.kind === "global" ? b.kind === "global" : b.kind === "project" && a.project === b.project;
}

/** The secrets of one scope, by name. */
export function secretsIn(secrets: readonly SecretInfo[], scope: SecretScope): SecretInfo[] {
  return secrets.filter((secret) => sameScope(secret.scope, scope)).sort((a, b) => a.name.localeCompare(b.name));
}

/** Projects with a secret of their own under this global secret's name: their threads get theirs. */
export function overriddenIn(secrets: readonly SecretInfo[], name: string, projects: readonly Project[]): Project[] {
  const owners = new Set(
    secrets.flatMap((secret) => (secret.scope.kind === "project" && secret.name === name ? [secret.scope.project] : [])),
  );
  return projects.filter((project) => owners.has(project.id));
}

export function scopeLabel(scope: SecretScope, projects: readonly Project[]): string {
  if (scope.kind === "global") return "every project";
  const project = projects.find((candidate) => candidate.id === scope.project);
  return project ? `the project ${project.name}` : `project ${scope.project}`;
}

/** The global secrets a project's threads see, and which of them the project's own hide. */
export function inheritedBy(
  secrets: readonly SecretInfo[],
  project: ProjectId,
): { secret: SecretInfo; overridden: boolean }[] {
  const own = new Set(secretsIn(secrets, { kind: "project", project }).map((secret) => secret.name));
  return secretsIn(secrets, { kind: "global" }).map((secret) => ({ secret, overridden: own.has(secret.name) }));
}

/** Projects with secrets of their own, with those secrets' names, in the projects' order. */
export function projectsWithSecrets(
  secrets: readonly SecretInfo[],
  projects: readonly Project[],
): { project: Project; names: string[] }[] {
  return projects.flatMap((project) => {
    const names = secretsIn(secrets, { kind: "project", project: project.id }).map((secret) => secret.name);
    return names.length > 0 ? [{ project, names }] : [];
  });
}
