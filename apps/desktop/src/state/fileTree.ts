// Reads of a folder may come back in any order; only the latest one counts. A row's
// path is built from the folder's path and the entry's name, not taken from the answer,
// and every path is shown once at most.

import type { DirEntry } from "../api/protocol.gen";

export type Dir =
  /** `entries`: what it held before, shown while it is read again. */
  | { state: "reading"; entries?: readonly DirEntry[] }
  | { state: "read"; entries: readonly DirEntry[]; incomplete: boolean }
  | { state: "failed"; error: string };

export type FileTree = {
  /** A folded folder keeps its unfolded ones inside, for when it opens again. */
  expanded: ReadonlySet<string>;
  /** `""` is the directory itself. */
  dirs: ReadonlyMap<string, Dir>;
  reads: ReadonlyMap<string, number>;
};

export const EMPTY_TREE: FileTree = { expanded: new Set(), dirs: new Map(), reads: new Map() };

export function childPath(dir: string, name: string): string {
  return dir === "" ? name : `${dir}/${name}`;
}

export function startRead(tree: FileTree, path: string, read: number): FileTree {
  const known = tree.dirs.get(path);
  const entries = known && known.state !== "failed" ? known.entries : undefined;
  return {
    ...tree,
    dirs: new Map(tree.dirs).set(path, { state: "reading", entries }),
    reads: new Map(tree.reads).set(path, read),
  };
}

/** Entries are kept under the folder's own path whatever paths the answer gives, once per name. */
export function finishRead(tree: FileTree, path: string, read: number, dir: Dir): FileTree {
  if (tree.reads.get(path) !== read) return tree;
  let settled = dir;
  if (dir.state === "read") {
    const seen = new Set<string>();
    const entries: DirEntry[] = [];
    for (const entry of dir.entries) {
      if (entry.name === "" || entry.name.includes("/") || seen.has(entry.name)) continue;
      seen.add(entry.name);
      const own = childPath(path, entry.name);
      entries.push(entry.path === own ? entry : { ...entry, path: own });
    }
    settled = { ...dir, entries };
  }
  const reads = new Map(tree.reads);
  reads.delete(path);
  return { ...tree, dirs: new Map(tree.dirs).set(path, settled), reads };
}

export function toggle(tree: FileTree, path: string): { tree: FileTree; read: boolean } {
  const expanded = new Set(tree.expanded);
  if (expanded.delete(path)) return { tree: { ...tree, expanded }, read: false };
  expanded.add(path);
  const dir = tree.dirs.get(path);
  return { tree: { ...tree, expanded }, read: dir === undefined || dir.state === "failed" };
}

export function shownDirs(tree: FileTree): string[] {
  const dirs = [""];
  const walk = (path: string) => {
    const dir = tree.dirs.get(path);
    if (!dir || dir.state === "failed") return;
    for (const entry of dir.entries ?? []) {
      const own = childPath(path, entry.name);
      if (entry.dir && tree.expanded.has(own)) {
        dirs.push(own);
        walk(own);
      }
    }
  };
  walk("");
  return dirs;
}

export type TreeRow =
  | { kind: "entry"; path: string; entry: DirEntry; depth: number; open: boolean }
  | { kind: "reading" | "more"; path: string; depth: number }
  | { kind: "failed"; path: string; depth: number; error: string };

export function treeRows(tree: FileTree): TreeRow[] {
  const rows: TreeRow[] = [];
  const shown = new Set<string>();
  const walk = (path: string, depth: number) => {
    const dir = tree.dirs.get(path);
    if (!dir) return;
    if (dir.state === "failed") {
      rows.push({ kind: "failed", path, depth, error: dir.error });
      return;
    }
    const entries = dir.entries ?? [];
    if (dir.state === "reading" && entries.length === 0) {
      rows.push({ kind: "reading", path, depth });
      return;
    }
    for (const entry of entries) {
      const own = childPath(path, entry.name);
      if (shown.has(own)) continue;
      shown.add(own);
      const open = entry.dir === true && tree.expanded.has(own);
      rows.push({ kind: "entry", path: own, entry, depth, open });
      if (open) walk(own, depth + 1);
    }
    if (dir.state === "read" && dir.incomplete) rows.push({ kind: "more", path, depth });
  };
  walk("", 0);
  return rows;
}

/** Drops ignored entries and folders under them, so the tree looks right before it is read again. */
export function withoutIgnored(tree: FileTree): FileTree {
  const gone: string[] = [];
  const dirs = new Map<string, Dir>();
  for (const [path, dir] of tree.dirs) {
    if (dir.state === "failed" || !dir.entries) {
      dirs.set(path, dir);
      continue;
    }
    const kept = dir.entries.filter((entry) => {
      if (entry.ignored) gone.push(childPath(path, entry.name));
      return !entry.ignored;
    });
    dirs.set(path, kept.length === dir.entries.length ? dir : { ...dir, entries: kept });
  }
  const under = (path: string) => gone.some((top) => path === top || path.startsWith(`${top}/`));
  for (const path of [...dirs.keys()]) if (under(path)) dirs.delete(path);
  const expanded = new Set([...tree.expanded].filter((path) => !under(path)));
  const reads = new Map([...tree.reads].filter(([path]) => !under(path)));
  return { expanded, dirs, reads };
}
