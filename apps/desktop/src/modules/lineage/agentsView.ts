// How the Agents list is viewed is a setting of the app; what narrows it is this window's.

import { useSyncExternalStore } from "react";

import { type ChildFilter, ChildFilters } from "../../state/children";
import { store } from "../../state/store";

export const childFilters = new ChildFilters({
  load: () => {
    const { agents_archived, agents_depth, agents_sort } = store().getState().desktop;
    return { archived: agents_archived ?? undefined, depth: agents_depth ?? undefined, sort: agents_sort ?? undefined };
  },
  save: ({ archived, depth, sort }) =>
    store().setDesktop({
      agents_archived: archived || null,
      agents_depth: depth === "all" ? null : depth,
      agents_sort: sort === "started" ? null : sort,
    }),
});

function subscribe(listener: () => void): () => void {
  const stops = [childFilters.subscribe(listener), store().subscribe(listener)];
  return () => stops.forEach((stop) => stop());
}

export function useChildFilter(parent: string): [ChildFilter, (change: Partial<ChildFilter>) => void] {
  const filter = useSyncExternalStore(subscribe, () => childFilters.get(parent));
  return [filter, (change) => childFilters.set(parent, change)];
}
