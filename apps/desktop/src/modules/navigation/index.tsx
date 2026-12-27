// Browser-like back and forward between visited threads and screens (Alt+Left/Right,
// mouse side buttons, palette), including the thread's right panel; Alt+1..9 for views
// in the order their buttons are drawn.

import { type Layout, arrange } from "../../state/blocks";
import { NARROW } from "../../state/layout";
import { store } from "../../state/store";
import type { Block, UiModule } from "../../ui/registry";
import { openViewCommand, viewShortcuts } from "../../ui/views";

/** `MouseEvent.button` of the side buttons most mice have. */
const MOUSE_BACK = 3;
const MOUSE_FORWARD = 4;

export const navigationModule: UiModule = {
  id: "core.navigation",
  activate(ui) {
    ui.command({ id: "nav.back", title: "Back", shortcut: "Alt+Left", run: () => store().navigate(-1) });
    ui.command({ id: "nav.forward", title: "Forward", shortcut: "Alt+Right", run: () => store().navigate(1) });
    ui.command({
      id: "view.side-panel",
      title: "Show or hide the side panel",
      shortcut: "Ctrl+B",
      run: () => store().toggleSidePanel(),
    });

    ui.command({
      id: "view.sidebar",
      title: "Show or hide the thread list",
      shortcut: "Ctrl+Shift+B",
      // A phone has no rail: its list is a screen of its own.
      enabled: () => !(globalThis.matchMedia?.(NARROW).matches ?? false),
      run: () => store().toggleSidebar(),
    });

    // Views, and so their shortcuts, come and go with modules, plugins and the layout.
    let seen: { blocks: readonly Block[]; layout: Layout } | null = null;
    let removeShortcuts: (() => void)[] = [];
    const syncShortcuts = () => {
      const blocks = ui.getSnapshot().blocks;
      const layout = store().getState().blockLayout;
      // Registering a command notifies this listener again; the blocks are the same then.
      if (seen?.blocks === blocks && seen.layout === layout) return;
      seen = { blocks, layout };
      const { slots } = arrange(blocks, layout);
      removeShortcuts.forEach((remove) => remove());
      removeShortcuts = viewShortcuts(slots.views, slots["views.foot"]).map(({ view, shortcut }) =>
        ui.command({ id: openViewCommand(view.id), title: `Open ${view.title}`, shortcut, run: () => store().openView(view.id) }),
      );
    };
    const stopUi = ui.subscribe(syncShortcuts);
    const stopStore = store().subscribe(syncShortcuts);
    syncShortcuts();

    // The webview would otherwise take the side buttons for its own history and reload
    // the page; swallow them in every phase of the click.
    const swallow = (event: MouseEvent) => {
      if (event.button === MOUSE_BACK || event.button === MOUSE_FORWARD) event.preventDefault();
    };
    const onUp = (event: MouseEvent) => {
      swallow(event);
      if (event.button === MOUSE_BACK) store().navigate(-1);
      if (event.button === MOUSE_FORWARD) store().navigate(1);
    };
    window.addEventListener("mousedown", swallow);
    window.addEventListener("auxclick", swallow);
    window.addEventListener("mouseup", onUp);
    return () => {
      stopUi();
      stopStore();
      removeShortcuts.forEach((remove) => remove());
      window.removeEventListener("mousedown", swallow);
      window.removeEventListener("auxclick", swallow);
      window.removeEventListener("mouseup", onUp);
    };
  },
};
