import { useSyncExternalStore } from "react";

import { panelStandsBeside, roomForThread, useApp } from "../state/store";

function onResize(changed: () => void): () => void {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}

/** What the window leaves to a thread, and whether its side panel stands beside it there. */
export function useRoom(): { room: number; beside: boolean } {
  useSyncExternalStore(onResize, () => window.innerWidth);
  const sidebarCollapsed = useApp((state) => state.sidebarCollapsed);
  const sidebarWidth = useApp((state) => state.sidebarWidth);
  const list = { sidebarCollapsed, sidebarWidth };
  return { room: roomForThread(list) ?? window.innerWidth, beside: panelStandsBeside(list) };
}
