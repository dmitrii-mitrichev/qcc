import { useSyncExternalStore } from "react";

import { store } from "../../state/store";

export const SETTINGS = "settings";

/** The built-in tabs; a section registered with `ui.settingsSection` is a tab under its own id. */
export const GENERAL_TAB = "general";
export const AGENTS_TAB = "agents";
export const PLUGINS_TAB = "plugins";
export const LAYOUT_TAB = "layout";

// Kept for the session only, so the screen opens where it was left.
let current: string = GENERAL_TAB;
const listeners = new Set<() => void>();

export function getSettingsTab(): string {
  return current;
}

export function selectSettingsTab(tab: string): void {
  if (tab === current) return;
  current = tab;
  for (const listener of listeners) listener();
}

export function useSettingsTab(): string {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSettingsTab,
  );
}

/** Opens the settings screen, on `tab` if given, otherwise where it was left. */
export function openSettings(tab?: string): void {
  if (tab !== undefined) selectSettingsTab(tab);
  store().openView(SETTINGS);
}

/** A remembered tab whose section has since gone falls back to the first one. */
export function shownTab(tab: string, tabs: readonly string[]): string {
  return tabs.includes(tab) ? tab : (tabs[0] ?? GENERAL_TAB);
}
