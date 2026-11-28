// Paths in what a thread shows (an agent's markdown, a tool's input) as links to
// the file viewer. The kit knows neither who draws files nor which thread it is
// in: the thread's view says that with `ThreadFiles`, and a link opens a tab of the
// `file` kind through the registry, whoever draws it. Outside a thread, or with no
// module drawing files, paths stay plain text.

import { FileTextIcon } from "lucide-react";
import { type ReactNode, createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";

import type { Thread } from "../../api/protocol.gen";
import { type Existence, FileExistence } from "../../state/fileExistence";
import { type FileRef, type FileRoots, resolveFileRef, toThreadPath } from "../../state/filePaths";
import { store } from "../../state/store";
import { ui, useUi } from "../registry";
import { Button } from "@/components/ui/button";

/** The kind of tab a file opens in. */
export const FILE_TAB = "file";

type Scope = { threadId: string; roots: FileRoots };

const FileScope = createContext<Scope | null>(null);

/** One cache for the window: what each thread's directory holds, asked in batches. */
const existence = new FileExistence((threadId, paths) =>
  store()
    .api.call("thread.stat", { thread_id: threadId, paths: [...paths] })
    .then((result) => result.found),
);

/**
 * Paths drawn under this lead to `thread`'s files. What was missing is looked for
 * again when the agent ends a turn: it may have made the file.
 */
export function ThreadFiles({ thread, children }: { thread: Thread; children: ReactNode }) {
  const source = thread.environment?.source_dir ?? null;
  const scope = useMemo<Scope>(
    () => ({ threadId: thread.id, roots: { cwd: thread.cwd, source } }),
    [thread.id, thread.cwd, source],
  );
  // Once the agent stops; a turn too quick to be seen working still moves `last_seq`.
  const settled = thread.status === "active" ? null : thread.last_seq;
  useEffect(() => {
    if (settled !== null) existence.forget(thread.id);
  }, [settled, thread.id]);
  return <FileScope.Provider value={scope}>{children}</FileScope.Provider>;
}

/** Relative paths drawn under this count from `dir`, a folder of the thread: a markdown file's links. */
export function FileBase({ dir, children }: { dir: string; children: ReactNode }) {
  const outer = useContext(FileScope);
  const scope = useMemo<Scope | null>(
    () => (outer ? { ...outer, roots: { ...outer.roots, base: dir } } : null),
    [outer, dir],
  );
  return <FileScope.Provider value={scope}>{children}</FileScope.Provider>;
}

/** Whether a module draws files now. */
function useFilesDrawn(): boolean {
  return useUi((snapshot) => snapshot.tabKinds.has(FILE_TAB));
}

/** Open a thread's file in the viewer, at a line (and column). Says whether anyone draws files. */
export function openFile(threadId: string, ref: FileRef): boolean {
  const params: { path: string; line?: number; column?: number } = { path: ref.path };
  if (ref.line !== undefined) params.line = ref.line;
  if (ref.line !== undefined && ref.column !== undefined) params.column = ref.column;
  return ui.openTab(threadId, { kind: FILE_TAB, params });
}

/** What is known of a path of the thread, asking for it if nothing is yet. */
function useExistence(threadId: string | undefined, path: string | undefined): Existence {
  useSyncExternalStore(existence.subscribe, existence.getVersion);
  useEffect(() => {
    if (threadId && path) existence.want(threadId, path);
  });
  return threadId && path ? existence.get(threadId, path) : undefined;
}

/**
 * Where `text` (as written: `src/a.rs:12`, an absolute path) leads in the thread
 * drawn around it: the file and the line, or null outside a thread, outside its
 * directory, or when the text is no path. `exists`: only a file known to be there.
 */
export function useFileRef(text: string, exists: boolean): FileRef | null {
  const scope = useContext(FileScope);
  const drawn = useFilesDrawn();
  const ref = useMemo(() => (scope && drawn ? resolveFileRef(text, scope.roots) : null), [scope, drawn, text]);
  const known = useExistence(exists && ref ? scope?.threadId : undefined, ref?.path);
  if (!ref) return null;
  if (exists && known !== "file") return null;
  return ref;
}

/** A link that opens a file of the thread drawn around it. */
export function FileLink({ target, children, className }: { target: FileRef; children: ReactNode; className?: string }) {
  const scope = useContext(FileScope);
  const where = target.line ? `${target.path}:${target.line}` : target.path;
  return (
    <a
      href={`#${where}`}
      title={`Open ${where}`}
      className={className}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (scope) openFile(scope.threadId, target);
      }}
    >
      {children}
    </a>
  );
}

/**
 * A button that opens the file at `path` (absolute or relative to the thread's
 * directory), for a step of the timeline that works on one. Nothing when the path
 * is outside the thread's directory or no module draws files.
 */
export function OpenFileButton({ path, line }: { path: string; line?: number }) {
  const scope = useContext(FileScope);
  const drawn = useFilesDrawn();
  const relative = scope && drawn ? toThreadPath(path, scope.roots) : null;
  if (!scope || relative === null) return null;
  const where = line ? `${relative}:${line}` : relative;
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      className="flex-none text-muted-foreground"
      title={`Open ${where}`}
      aria-label={`Open ${where}`}
      onClick={(event) => {
        event.stopPropagation();
        openFile(scope.threadId, line ? { path: relative, line } : { path: relative });
      }}
    >
      <FileTextIcon />
    </Button>
  );
}
