// Secrets the agents use without seeing them: a section of the settings to add, replace
// and delete them. Values are written here and never read back. An agent's request for
// one is drawn with the thread's other requests (`ui/kit/SecretPrompt`).

import { store } from "../../state/store";
import type { UiModule } from "../../ui/registry";
import { openSettings } from "../settings";
import { openSecret } from "./open";
import { SecretsSettings } from "./SecretsSettings";

const SECRETS_SECTION = "secrets";

export const secretsModule: UiModule = {
  id: "core.secrets",
  activate(registry) {
    const connected = () => store().getState().daemon.status === "connected";
    registry.settingsSection({
      id: SECRETS_SECTION,
      order: 50,
      title: "Secrets",
      hint: "Tokens and passwords agents use through qcc secret exec without seeing them. A project's secret wins over a global one of the same name in the project's threads. Values are never shown again.",
      render: SecretsSettings,
    });
    registry.command({ id: "secret.add", title: "Add a secret", enabled: connected, run: () => openSecret() });
    registry.command({ id: "secret.list", title: "Secrets", run: () => openSettings(SECRETS_SECTION) });
  },
};
