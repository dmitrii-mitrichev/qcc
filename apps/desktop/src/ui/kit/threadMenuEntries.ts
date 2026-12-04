import type { ThreadMenuItem } from "../registry";

export type ThreadMenuEntry =
  | { kind: "item"; item: ThreadMenuItem; group?: string }
  | { kind: "submenu"; title: string; items: ThreadMenuItem[]; group?: string };

/** Items of one submenu collapse into a single entry where the first of them stands. */
export function threadMenuEntries(items: readonly ThreadMenuItem[]): ThreadMenuEntry[] {
  const entries: ThreadMenuEntry[] = [];
  const submenus = new Map<string, ThreadMenuItem[]>();
  for (const item of items) {
    if (item.submenu === undefined) {
      entries.push({ kind: "item", item, group: item.group });
      continue;
    }
    const gathered = submenus.get(item.submenu);
    if (gathered) {
      gathered.push(item);
      continue;
    }
    const opened = [item];
    submenus.set(item.submenu, opened);
    entries.push({ kind: "submenu", title: item.submenu, items: opened, group: item.group });
  }
  return entries;
}
