// Secrets the agents use without seeing them: global ones on a tab of the settings, a
// project's own on a tab of its dialog. Values are written here and never read back. An agent's
// request for one is drawn with the thread's other requests (`ui/kit/SecretPrompt`).

import { store } from "../../state/store";
import type { UiModule } from "../../ui/registry";
import { openProject } from "../projects/open";
import { openSettings } from "../settings";
import { openSecret, PROJECT_SECTION } from "./open";
import { ProjectSecrets } from "./ProjectSecrets";
import { SecretsSettings } from "./SecretsSettings";

const SECRETS_SECTION = "secrets";

function selectedProject() {
  const { selected, threads, projects } = store().getState();
  const id = selected ? threads[selected]?.project : null;
  return id ? projects.find((project) => project.id === id) : undefined;
}

export const secretsModule: UiModule = {
  id: "core.secrets",
  activate(registry) {
    const connected = () => store().getState().daemon.status === "connected";
    registry.settingsSection({
      id: SECRETS_SECTION,
      order: 50,
      title: "Secrets",
      hint: "Tokens and passwords agents use through qcc secret exec without seeing them. Global ones are set here, a project's own in its settings; a project's secret wins over a global one of the same name in the project's threads. Values are never shown again.",
      render: SecretsSettings,
    });
    registry.projectSection({ id: PROJECT_SECTION, order: 50, title: "Secrets", render: ProjectSecrets });
    registry.command({
      id: "secret.add",
      title: "Add a secret",
      enabled: connected,
      run: () => {
        const project = selectedProject();
        openSecret(project ? { kind: "project", project: project.id } : undefined);
      },
    });
    registry.command({ id: "secret.list", title: "Secrets", run: () => openSettings(SECRETS_SECTION) });
    registry.command({
      id: "secret.project",
      title: "Secrets of this thread's project",
      enabled: () => connected() && selectedProject() !== undefined,
      run: () => {
        const project = selectedProject();
        if (project) openProject(project, { section: PROJECT_SECTION });
      },
    });
  },
};
