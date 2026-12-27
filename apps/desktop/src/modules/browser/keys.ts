import type { KeyboardEvent } from "react";

import { pageOf } from "../../api/browser";
import { matchesShortcut } from "../../ui/registry";
import { type PageId, pageRef } from "../../state/browser";
import { setTools, toolsOf, usePages } from "./pages";

export const FIND_KEY = "Ctrl+F";
export const DEV_TOOLS_KEY = "F12";

/** What the keys do while the focus is in the browser: on its bar or in the page. */
const KEYS: Record<string, (id: PageId) => void> = {
  "Ctrl+L": (id) => focusAddress(id),
  "Ctrl+R": (id) => void pageOf(pageRef(id)).go("reload"),
  F5: (id) => void pageOf(pageRef(id)).go("reload"),
  "Ctrl+Shift+R": (id) => void pageOf(pageRef(id)).go("reload-all"),
  [FIND_KEY]: (id) => setTools(id, { finding: true }),
  [DEV_TOOLS_KEY]: (id) => void pageOf(pageRef(id)).toggleDevTools(),
};

export const BROWSER_KEYS = Object.keys(KEYS);

export const ADDRESS_FIELD = "data-browser-address";

function focusAddress(id: PageId): void {
  document.querySelector<HTMLInputElement>(`[${ADDRESS_FIELD}="${CSS.escape(id)}"]`)?.focus();
}

export const PAGE = "data-browser-page";

/** Leaving a field of the browser, the focus stays in it, so that its keys go on working. */
export function focusPage(id: PageId): void {
  document.querySelector<HTMLElement>(`[${PAGE}="${CSS.escape(id)}"]`)?.focus();
}

/** For the elements around the page and its bar; the window does not see the keys it takes. */
export function useBrowserKeys(id: PageId): (event: KeyboardEvent) => void {
  const { finding, picking } = usePages((state) => toolsOf(state, id));
  return (event) => {
    if (event.key === "Escape" && (finding || picking)) {
      event.stopPropagation();
      setTools(id, finding ? { finding: false } : { picking: false });
      focusPage(id);
      return;
    }
    const shortcut = BROWSER_KEYS.find((key) => matchesShortcut(event.nativeEvent, key));
    if (!shortcut) return;
    event.preventDefault();
    event.stopPropagation();
    KEYS[shortcut]!(id);
  };
}
