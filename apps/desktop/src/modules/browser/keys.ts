import type { KeyboardEvent } from "react";

import { pageOf } from "../../api/browser";
import { matchesShortcut } from "../../ui/registry";
import { setTools, toolsOf, usePages } from "./pages";

export const FIND_KEY = "Ctrl+F";
export const DEV_TOOLS_KEY = "F12";

/** What the keys do while the focus is in the browser: on its bar or in the page. */
const KEYS: Record<string, (thread: string) => void> = {
  "Ctrl+L": (thread) => focusAddress(thread),
  "Ctrl+R": (thread) => void pageOf(thread).go("reload"),
  F5: (thread) => void pageOf(thread).go("reload"),
  "Ctrl+Shift+R": (thread) => void pageOf(thread).go("reload-all"),
  [FIND_KEY]: (thread) => setTools(thread, { finding: true }),
  [DEV_TOOLS_KEY]: (thread) => void pageOf(thread).toggleDevTools(),
};

export const BROWSER_KEYS = Object.keys(KEYS);

export const ADDRESS_FIELD = "data-browser-address";

function focusAddress(thread: string): void {
  document.querySelector<HTMLInputElement>(`[${ADDRESS_FIELD}="${CSS.escape(thread)}"]`)?.focus();
}

export const PAGE = "data-browser-page";

/** Leaving a field of the browser, the focus stays in it, so that its keys go on working. */
export function focusPage(thread: string): void {
  document.querySelector<HTMLElement>(`[${PAGE}="${CSS.escape(thread)}"]`)?.focus();
}

/** For the elements around the page and its bar; the window does not see the keys it takes. */
export function useBrowserKeys(thread: string): (event: KeyboardEvent) => void {
  const { finding, picking } = usePages((state) => toolsOf(state, thread));
  return (event) => {
    if (event.key === "Escape" && (finding || picking)) {
      event.stopPropagation();
      setTools(thread, finding ? { finding: false } : { picking: false });
      focusPage(thread);
      return;
    }
    const shortcut = BROWSER_KEYS.find((key) => matchesShortcut(event.nativeEvent, key));
    if (!shortcut) return;
    event.preventDefault();
    event.stopPropagation();
    KEYS[shortcut]!(thread);
  };
}
