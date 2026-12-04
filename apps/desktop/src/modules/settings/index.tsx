import { SettingsIcon } from "lucide-react";

import { defaultLayout } from "../../state/blocks";
import { store } from "../../state/store";
import type { UiModule } from "../../ui/registry";
import { SettingsView } from "./SettingsView";
import { LAYOUT_TAB, SETTINGS, openPluginSettings, openSettings } from "./tabs";
import { timelineText, zoom } from "./scales";

export { SETTINGS, openSettings } from "./tabs";

export const settingsModule: UiModule = {
  id: "core.settings",
  activate(ui) {
    zoom.restore();
    timelineText.restore();
    ui.block({
      id: SETTINGS,
      title: "Settings",
      scope: "app",
      placement: { slot: "views.foot", order: 100 },
      icon: SettingsIcon,
      render: SettingsView,
    });
    ui.command({ id: "view.settings", title: "Open settings", shortcut: "Ctrl+,", run: () => store().openView(SETTINGS) });
    // Browser shortcuts. Ctrl+0 already opens the overview, so resetting the scale is
    // left to the palette and the settings screen.
    ui.command({ id: "zoom.in", title: "Zoom in", shortcut: "Ctrl+Plus", run: () => zoom.set(zoom.scale.up(zoom.get())) });
    ui.command({ id: "zoom.out", title: "Zoom out", shortcut: "Ctrl+Minus", run: () => zoom.set(zoom.scale.down(zoom.get())) });
    ui.command({ id: "zoom.reset", title: "Reset zoom to 100%", run: () => zoom.set(1) });
    // No shortcuts: Ctrl+Plus is often typed with Shift, so Ctrl+Shift+Plus would clash with zoom.
    ui.command({
      id: "timeline-text.larger",
      title: "Larger timeline text",
      run: () => timelineText.set(timelineText.scale.up(timelineText.get())),
    });
    ui.command({
      id: "timeline-text.smaller",
      title: "Smaller timeline text",
      run: () => timelineText.set(timelineText.scale.down(timelineText.get())),
    });
    ui.command({ id: "timeline-text.reset", title: "Reset timeline text size", run: () => timelineText.set(1) });
    // Reached from the menu of any block, so a block hidden or moved by mistake is always
    // one step from coming back, settings included.
    ui.command({
      id: "layout.edit",
      title: "Arrange blocks",
      run: () => openSettings(LAYOUT_TAB),
    });
    ui.pluginSettingsOpener(openPluginSettings);
    ui.command({ id: "layout.reset", title: "Reset the layout of blocks", run: () => store().setBlockLayout(defaultLayout) });
  },
};
