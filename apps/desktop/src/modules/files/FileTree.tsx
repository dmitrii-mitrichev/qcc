import { ChevronRightIcon, FileIcon, FolderIcon, FolderOpenIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ChangeKind, DirEntry, Thread } from "../../api/protocol.gen";
import { openTabId, tabsOf } from "../../state/openTabs";
import { changesShown } from "../../state/selectors";
import { store, useApp } from "../../state/store";
import { FILE_TAB, openFile, useChanges } from "../../ui/kit";
import type { ThreadContext } from "../../ui/registry";
import { errorMessage } from "../../util/format";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Dir = { state: "reading"; entries?: readonly DirEntry[] } | { state: "read"; entries: readonly DirEntry[]; incomplete: boolean } | { state: "failed"; error: string };

type Tree = { expanded: ReadonlySet<string>; dirs: ReadonlyMap<string, Dir> };

/** Each thread's tree as it was left, so the panel coming back shows it at once. */
const memory = new Map<string, Tree>();

const NO_CHANGES: ReadonlyMap<string, ChangeKind> = new Map();

const kindMark: Record<ChangeKind, string> = { added: "A", modified: "M", deleted: "D", untracked: "N" };
const kindColor: Record<ChangeKind, string> = {
  added: "text-(--green)",
  untracked: "text-(--green)",
  modified: "text-(--orange)",
  deleted: "text-destructive",
};

/**
 * The files of the thread's directory as git sees them, a folder read when it is
 * unfolded; a click on a file opens it in a tab. Files the thread changed are
 * marked, and so are the folders they are in.
 */
export function FileTree(context: ThreadContext) {
  const plugins = useApp((state) => state.allPlugins);
  return changesShown(context.thread, plugins) ? <TreeWithChanges thread={context.thread} /> : <TreeView thread={context.thread} changed={NO_CHANGES} />;
}

function TreeWithChanges({ thread }: { thread: Thread }) {
  const { changes } = useChanges(thread);
  const changed = useMemo(
    () => new Map((changes?.files ?? []).map((file) => [file.path, file.kind] as const)),
    [changes],
  );
  return <TreeView thread={thread} changed={changed} />;
}

function TreeView({ thread, changed }: { thread: Thread; changed: ReadonlyMap<string, ChangeKind> }) {
  const [tree, setTree] = useState<Tree>(() => memory.get(thread.id) ?? { expanded: new Set(), dirs: new Map() });
  const latest = useRef(tree);
  latest.current = tree;
  useEffect(() => {
    memory.set(thread.id, tree);
  }, [thread.id, tree]);

  const read = useCallback(
    (path: string) => {
      setTree((before) => {
        const known = before.dirs.get(path);
        const entries = known && known.state !== "failed" ? known.entries : undefined;
        return { ...before, dirs: new Map(before.dirs).set(path, { state: "reading", entries }) };
      });
      store()
        .api.call("thread.list_dir", { thread_id: thread.id, path })
        .then(
          (result): Dir => ({ state: "read", entries: result.entries, incomplete: result.incomplete ?? false }),
          (error: unknown): Dir => ({ state: "failed", error: errorMessage(error) }),
        )
        .then((dir) => setTree((before) => ({ ...before, dirs: new Map(before.dirs).set(path, dir) })));
    },
    [thread.id],
  );

  // Every folder in view read again: on a click, and when the agent ends a turn.
  const readAll = useCallback(() => {
    read("");
    for (const path of latest.current.expanded) read(path);
  }, [read]);
  // Once the agent stops; a turn too quick to be seen working still moves `last_seq`.
  const settled = thread.status === "active" ? null : thread.last_seq;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      if (!latest.current.dirs.has("")) read("");
      return;
    }
    if (settled !== null) readAll();
  }, [settled, read, readAll]);

  const toggle = (path: string) => {
    const expanded = new Set(tree.expanded);
    if (!expanded.delete(path)) {
      expanded.add(path);
      if (tree.dirs.get(path)?.state !== "read") read(path);
    }
    setTree({ ...tree, expanded });
  };

  // Folders with a changed file somewhere under them.
  const changedDirs = useMemo(() => {
    const dirs = new Set<string>();
    for (const path of changed.keys()) {
      for (let at = path.indexOf("/"); at > 0; at = path.indexOf("/", at + 1)) dirs.add(path.slice(0, at));
    }
    return dirs;
  }, [changed]);
  const active = useApp((state) => tabsOf(state.threadTabs, thread.id).active);
  const root = tree.dirs.get("");
  const busy = [...tree.dirs.values()].some((dir) => dir.state === "reading");

  const rows = (path: string, depth: number): React.ReactNode[] => {
    const dir = tree.dirs.get(path);
    if (!dir) return [];
    if (dir.state === "failed") {
      return [
        <li key={`${path}:error`} className="truncate py-0.5 text-xs text-destructive" style={{ paddingLeft: indent(depth) }} title={dir.error}>
          {dir.error}
        </li>,
      ];
    }
    const entries = dir.entries ?? [];
    if (dir.state === "reading" && entries.length === 0) {
      return [
        <li key={`${path}:reading`} className="py-0.5 text-xs text-muted-foreground" style={{ paddingLeft: indent(depth) }}>
          Reading…
        </li>,
      ];
    }
    const out: React.ReactNode[] = [];
    for (const entry of entries) {
      const open = entry.dir && tree.expanded.has(entry.path);
      const kind = changed.get(entry.path);
      const marked = entry.dir && changedDirs.has(entry.path);
      const shown = !entry.dir && active === openTabId(FILE_TAB, entry.path);
      const Icon = entry.dir ? (open ? FolderOpenIcon : FolderIcon) : FileIcon;
      out.push(
        <li key={entry.path}>
          <button
            type="button"
            data-slot="tree-row"
            className={cn(
              "flex w-full items-center gap-1.5 rounded-sm py-0.5 pr-2 text-left text-[13px] hover:bg-background",
              shown && "bg-background font-medium",
            )}
            style={{ paddingLeft: indent(depth) }}
            title={entry.link ? `${entry.path} (a link)` : entry.path}
            aria-expanded={entry.dir ? open : undefined}
            onClick={() => (entry.dir ? toggle(entry.path) : openFile(thread.id, { path: entry.path }))}
          >
            <ChevronRightIcon
              className={cn("size-3 flex-none text-muted-foreground transition-transform", open && "rotate-90", !entry.dir && "invisible")}
            />
            <Icon className="size-3.5 flex-none text-muted-foreground" />
            <span className={cn("min-w-0 flex-1 truncate", entry.link && "italic", kind && kindColor[kind])}>{entry.name}</span>
            {kind && <span className={cn("flex-none font-mono text-[11px] font-semibold", kindColor[kind])}>{kindMark[kind]}</span>}
            {marked && <span className="size-1.5 flex-none rounded-full bg-(--orange)" title="Changed files inside" />}
          </button>
        </li>,
      );
      if (open) out.push(...rows(entry.path, depth + 1));
    }
    if (dir.state === "read" && dir.incomplete) {
      out.push(
        <li key={`${path}:more`} className="py-0.5 text-xs text-muted-foreground" style={{ paddingLeft: indent(depth) }}>
          More entries are not listed.
        </li>,
      );
    }
    return out;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-none items-center gap-2 border-b bg-muted py-1.5 pr-2 pl-4 text-sm">
        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={thread.cwd}>
          {thread.cwd.split("/").filter(Boolean).at(-1) ?? thread.cwd}
        </span>
        <Button variant="ghost" size="icon-xs" disabled={busy} title="Read the files again" onClick={readAll}>
          <RefreshCwIcon className={busy ? "animate-spin" : undefined} />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-1 py-1">
        {root?.state === "read" && root.entries.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">The directory is empty.</p>
        ) : (
          <ul className="flex flex-col">{rows("", 0)}</ul>
        )}
      </div>
    </div>
  );
}

function indent(depth: number): number {
  return 6 + depth * 14;
}
