// One choice for every thread, a setting of the app.

import { store, useApp } from "../../state/store";

export function getShowIgnored(): boolean {
  return store().getState().desktop.show_ignored_files ?? false;
}

export function setShowIgnored(show: boolean): void {
  if (show !== getShowIgnored()) store().setDesktop({ show_ignored_files: show || null });
}

export function useShowIgnored(): boolean {
  return useApp((state) => state.desktop.show_ignored_files ?? false);
}
