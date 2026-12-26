import { GlobeIcon } from "lucide-react";

import { browser } from "../../api/browser";
import { native } from "../../api/platform";
import { placementOf } from "../../state/blocks";
import { isLoopback } from "../../state/browser";
import { store } from "../../state/store";
import { type ThreadBlock, type UiModule, windowShortcuts } from "../../ui/registry";
import { BrowserChip, BrowserPanel } from "./BrowserPanel";
import { BROWSER_KEYS } from "./keys";
import { PageLayer } from "./PageLayer";
import { BROWSER_BLOCK, openLink, startPages } from "./pages";

/**
 * A page beside the chat, one per thread: the agent's dev server as it works on it. A click on an
 * element, a picture or an error of the page goes to the thread's next message.
 */
export const browserModule: UiModule = {
  id: "core.browser",
  activate(ui) {
    // Pages live in the app's own window; a phone or another browser has tabs for that.
    if (!native) return;
    const block: ThreadBlock = {
      id: BROWSER_BLOCK,
      title: "Browser",
      hint: "A page beside the thread, such as its dev server",
      scope: "thread",
      placement: { slot: "thread.panel", order: 40 },
      icon: GlobeIcon,
      when: ({ thread }) => !thread.archived,
      render: BrowserPanel,
      chip: BrowserChip,
    };
    ui.block(block);
    ui.layer({ id: "browser.pages", order: 0, render: PageLayer });
    ui.linkTarget({
      id: "browser",
      order: 0,
      title: "Open beside the thread",
      icon: GlobeIcon,
      // Who has hidden the browser has another one for links.
      takes: (url) => isLoopback(url) && placementOf(block, store().getState().blockLayout).slot !== null,
      open: openLink,
    });

    let told = "";
    const tellShortcuts = () => {
      const shortcuts = [...BROWSER_KEYS, ...windowShortcuts(ui.getSnapshot())];
      if (told === shortcuts.join()) return;
      told = shortcuts.join();
      browser.setShortcuts(shortcuts).catch((error) => console.error("the browser's keys:", error));
    };
    tellShortcuts();
    const stopUi = ui.subscribe(tellShortcuts);
    const stopPages = startPages();
    return () => {
      stopUi();
      stopPages();
    };
  },
};
