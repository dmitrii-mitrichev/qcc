// Tells the user when a newer qcc is released: the version in the settings, a button at the
// foot of the sidebar that opens the release's page. Nothing is installed from here.

import type { UiModule } from "../../ui/registry";
import { checkForUpdates, startChecking } from "./checker";
import { AboutSettings, UpdateButton } from "./views";

export const updatesModule: UiModule = {
  id: "core.updates",
  activate(ui) {
    ui.settingsSection({
      id: "about",
      order: 100,
      title: "About",
      hint: "The version of this app and whether a newer one is out.",
      render: AboutSettings,
    });
    ui.sidebarFootItem({ id: "updates.available", order: 10, render: UpdateButton });
    ui.command({ id: "updates.check", title: "Check for updates", run: () => void checkForUpdates() });
    return startChecking();
  },
};
