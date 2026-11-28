import { useVirtualizer } from "@tanstack/react-virtual";
import { FileTextIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import type { FileContent, Thread } from "../../api/protocol.gen";
import { languageOfPath } from "../../state/languages";
import { settledEdits } from "../../state/stats";
import { store, useApp } from "../../state/store";
import { CopyButton, FileBase, Markdown } from "../../ui/kit";
import { type TabProps, useUi } from "../../ui/registry";
import { errorMessage } from "../../util/format";
import { Button } from "@/components/ui/button";
import { loadHighlighter } from "@/lib/highlighter";

export type FileTabParams = { path: string; line?: number };

/** Past this many lines a file is shown plain: highlighting it would stall the window. */
const HIGHLIGHT_UP_TO = 5000;

/** The gutter of the line asked for: the line's tint over the page's color. */
const MARKED_GUTTER = {
  background:
    "linear-gradient(color-mix(in srgb, var(--brand) 15%, transparent), color-mix(in srgb, var(--brand) 15%, transparent)), var(--background)",
};

/** The height of a line of code, fixed so the list of lines can be virtualized. */
const LINE_HEIGHT = 20;

type Read =
  | { state: "reading"; previous?: Loaded }
  | { state: "failed"; error: string }
  | ({ state: "read" } & Loaded);
type Loaded = { size: number; content: FileContent };

/** `12 KB`, `3.4 MB`. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

function isMarkdown(path: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(path);
}

/**
 * Read a thread's file, again when the agent settles an edit or ends a turn (it may
 * have changed it) and on `reload`. What was shown stays while it is read again.
 */
function useFile(thread: Thread, path: string) {
  const [read, setRead] = useState<Read>({ state: "reading" });
  const [asked, setAsked] = useState(0);
  const entries = useApp((app) => app.timelines[thread.id]?.entries);
  const edits = useMemo(() => settledEdits(entries ?? []), [entries]);
  // While the agent works, each edit it settles; once it stops, anything that happened
  // (a turn too quick to be seen working ends with its events).
  const moment = thread.status === "active" ? `working:${edits}` : `still:${thread.last_seq}`;

  useEffect(() => {
    let current = true;
    setRead((before) => ({ state: "reading", previous: before.state === "read" ? before : before.state === "reading" ? before.previous : undefined }));
    store()
      .api.call("thread.read_file", { thread_id: thread.id, path })
      .then(
        (result) => current && setRead({ state: "read", size: result.size, content: result.content }),
        (error: unknown) => current && setRead({ state: "failed", error: errorMessage(error) }),
      );
    return () => {
      current = false;
    };
  }, [thread.id, path, moment, asked]);

  return { read, reload: () => setAsked((count) => count + 1) };
}

/**
 * A file of the thread's directory, read only: text with line numbers, highlighted
 * by its language, at a line when asked; markdown drawn or as source; a picture
 * as itself; anything else as its size.
 */
export function FileViewer({ thread, params, tab }: TabProps<FileTabParams>) {
  const { path, line } = params;
  const { read, reload } = useFile(thread, path);
  const shown = read.state === "read" ? read : read.state === "reading" ? read.previous : undefined;
  const markdown = isMarkdown(path);
  // Asked for at a line, it shows the source, where the lines are.
  const [rendered, setRendered] = useState(line === undefined);
  useEffect(() => {
    if (line !== undefined) setRendered(false);
  }, [line, tab.opened]);
  const actions = useUi((snapshot) => snapshot.fileActions);
  const context = { thread, path, ...(line ? { line } : {}) };
  const asSource = !markdown || !rendered;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-none items-center gap-1.5 border-b bg-muted py-1 pr-2 pl-4 text-sm">
        <FileTextIcon className="size-3.5 flex-none text-muted-foreground" />
        <span className="diff-path min-w-0 truncate" title={path}>
          {path}
        </span>
        {shown && <span className="flex-none text-xs text-muted-foreground">{formatSize(shown.size)}</span>}
        <CopyButton text={path} label="Copy the path" className="size-6" />
        <span className="flex-1" />
        {markdown && shown?.content.kind === "text" && (
          <span className="flex flex-none items-center rounded-md border bg-background p-0.5" role="group" aria-label="Show">
            {(["rendered", "source"] as const).map((mode) => (
              <Button
                key={mode}
                variant="ghost"
                size="xs"
                aria-pressed={(mode === "source") === asSource}
                className="h-5 px-2 text-xs text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                onClick={() => setRendered(mode === "rendered")}
              >
                {mode === "rendered" ? "Rendered" : "Source"}
              </Button>
            ))}
          </span>
        )}
        {actions
          .filter((action) => action.when?.(context) ?? true)
          .map((action) => (
            <action.render key={action.id} {...context} />
          ))}
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={read.state === "reading"}
          title="Read the file again"
          onClick={reload}
        >
          <RefreshCwIcon className={read.state === "reading" ? "animate-spin" : undefined} />
        </Button>
      </div>
      {read.state === "failed" ? (
        <div className="notice error m-3">{read.error}</div>
      ) : !shown ? (
        <p className="p-4 text-sm text-muted-foreground">Reading…</p>
      ) : (
        <Content
          content={shown.content}
          size={shown.size}
          path={path}
          line={line}
          opened={tab.opened}
          source={asSource}
        />
      )}
    </div>
  );
}

function Placeholder({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">{children}</div>;
}

function Content(props: {
  content: FileContent;
  size: number;
  path: string;
  line: number | undefined;
  opened: number;
  source: boolean;
}) {
  const { content, size, path } = props;
  switch (content.kind) {
    case "binary":
      return <Placeholder>A binary file of {formatSize(size)}: it is not shown.</Placeholder>;
    case "too_large":
      return (
        <Placeholder>
          {formatSize(size)} is more than the {formatSize(content.limit)} shown: open it in an editor.
        </Placeholder>
      );
    case "image":
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[repeating-conic-gradient(var(--panel)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-4">
          <img src={`data:${content.mime};base64,${content.data}`} alt={path} className="max-w-full object-contain" />
        </div>
      );
    case "text":
      if (!props.source) {
        const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
        return (
          <div className="min-h-0 flex-1 overflow-auto px-6 py-4">
            <div className="max-w-3xl">
              {/* Its links count from the file's own folder. */}
              <FileBase dir={dir}>
                <Markdown text={content.text} />
              </FileBase>
            </div>
          </div>
        );
      }
      return <Source text={content.text} path={path} line={props.line} opened={props.opened} />;
  }
}

type Highlighter = NonNullable<Awaited<ReturnType<typeof loadHighlighter>>>;

function useHighlighted(text: string, lines: number, path: string): ReactNode[][] | null {
  const language = lines > HIGHLIGHT_UP_TO ? null : languageOfPath(path);
  const [loaded, setLoaded] = useState<{ language: string; highlighter: Highlighter } | null>(null);
  useEffect(() => {
    if (!language) return;
    let stale = false;
    loadHighlighter(language)
      .then((highlighter) => {
        if (!stale && highlighter) setLoaded({ language, highlighter });
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [language]);
  const highlighter = loaded && loaded.language === language ? loaded.highlighter : null;
  return useMemo(() => (highlighter ? highlighter.highlight(text).lines : null), [highlighter, text]);
}

/** Text as numbered lines, only those in view drawn; `line` is brought into view and marked. */
function Source({ text, path, line, opened }: { text: string; path: string; line?: number; opened: number }) {
  const lines = useMemo(() => {
    const all = text.split("\n");
    if (all.length > 1 && all.at(-1) === "") all.pop();
    return all;
  }, [text]);
  const highlighted = useHighlighted(lines.join("\n"), lines.length, path);
  const scroller = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 20,
  });
  const width = String(lines.length).length;
  // The lines stand absolutely, so the widest of them sets the width to scroll across.
  const widest = useMemo(() => lines.reduce((most, text) => Math.max(most, text.length), 0), [lines]);
  const target = line !== undefined ? Math.min(Math.max(line, 1), lines.length) : undefined;

  // Asked for again (`opened`) at the same line, it scrolls there again.
  useEffect(() => {
    if (target !== undefined) virtualizer.scrollToIndex(target - 1, { align: "center" });
  }, [target, opened, virtualizer]);

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-auto font-[family-name:var(--mono)] text-[12.5px]">
      <div className="relative min-w-full" style={{ height: virtualizer.getTotalSize(), width: `${widest + width + 9}ch` }}>
        {virtualizer.getVirtualItems().map((item) => {
          const number = item.index + 1;
          return (
            <div
              key={item.key}
              className={`absolute left-0 flex w-full whitespace-pre ${number === target ? "bg-(--brand)/15" : ""}`}
              style={{ top: item.start, height: LINE_HEIGHT, lineHeight: `${LINE_HEIGHT}px` }}
            >
              <span
                className="sticky left-0 flex-none bg-background pr-3 pl-3 text-right text-muted-foreground/70 select-none"
                // Opaque over the code scrolled under it, and as marked as the rest of its line.
                style={{ width: `${width + 3}ch`, ...(number === target ? MARKED_GUTTER : {}) }}
              >
                {number}
              </span>
              <span className="pr-6">{highlighted?.[item.index] ?? lines[item.index]}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
