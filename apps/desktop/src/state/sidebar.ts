// The sidebar collapsed to a rail of icons. Like the side panel's being open this is the
// window's own, kept in local storage; the width chosen for the list is a setting.

import { readJson, saveJson } from "../util/storage";
import { RAIL_WIDTH } from "./layout";

const COLLAPSED = "qcc.sidebar-collapsed";

export function readSidebarCollapsed(): boolean {
  return readJson(COLLAPSED) === true;
}

export function saveSidebarCollapsed(collapsed: boolean): void {
  saveJson(COLLAPSED, collapsed);
}

/** The width the sidebar takes from the window. */
export function sidebarColumn(collapsed: boolean, width: number): number {
  return collapsed ? RAIL_WIDTH : width;
}
