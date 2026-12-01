// Whether the file tree shows what git ignores: one choice for every thread,
// kept in this window's local storage.

import { useSyncExternalStore } from "react";

import { readJson, saveJson } from "../../util/storage";

const STORAGE_KEY = "qcc.files.showIgnored";

let current = readJson(STORAGE_KEY) === true;
const listeners = new Set<() => void>();

export function getShowIgnored(): boolean {
  return current;
}

export function setShowIgnored(show: boolean): void {
  if (show === current) return;
  current = show;
  saveJson(STORAGE_KEY, show);
  for (const listener of listeners) listener();
}

export function useShowIgnored(): boolean {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, getShowIgnored);
}
