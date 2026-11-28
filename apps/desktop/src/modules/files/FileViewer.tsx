import { FileTextIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import type { FileContent, Thread } from "../../api/protocol.gen";
import { languageOfPath } from "../../state/languages";
import { fileLines, splitLines } from "../../state/sourceLines";
import { utf16Offset, wordAt, wordChars } from "../../state/sourceText";
import { settledEdits } from "../../state/stats";
import { store, useApp } from "../../state/store";
import { CopyButton, FileBase, Markdown } from "../../ui/kit";
import { type SourceDocument, type TabProps, useTabPosition, useUi } from "../../ui/registry";
import { errorMessage } from "../../util/format";
import { Button } from "@/components/ui/button";
import { SourceStatusList } from "../../ui/kit/SourceCode";
import { type SourceSurface, useSourceSurface } from "../../ui/kit/sourceSessions";
import { filePosition } from "./position";
import { SourceLines } from "./SourceLines";

/**
 * `column` (from 1, in characters, as `path:line:column` is read; only with `line`)
 * puts the caret there once the file is read: the source decorators get it as a
 * click, so the word there is marked as if the user had clicked it.
 */
export type FileTabParams = { path: string; line?: number; column?: number };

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
 * Put the caret at `line`:`column` once each time the tab is asked for (`opened`)
 * with one, as soon as the file is read: a click there for the decorators. Says
 * whether there is a caret to put, for the view to take the focus (keys go to it).
 */
function useCaret(
  document: SourceDocument | null,
  surface: SourceSurface,
  line: number | undefined,
  column: number | undefined,
  opened: number,
): boolean {
  const placed = useRef<number | null>(null);
  const wanted = line !== undefined && column !== undefined;
  useEffect(() => {
    if (!wanted || !document || placed.current === opened) return;
    placed.current = opened;
    const text = document.lines[line - 1];
    if (text === undefined) return;
    const at = utf16Offset(text, column - 1);
    surface.sessions.click(document.id, {
      document,
      position: { line, column: at },
      origin: document.origin(line),
      word: wordAt(text, at, document.wordChars),
      event: new MouseEvent("click"),
    });
  }, [wanted, document, surface.sessions, line, column, opened]);
  return wanted;
}

/**
 * Tell back and forward where the user is in the file, should they go elsewhere
 * (`filePosition`); only clicks since the tab was last asked for count. Call before
 * `useCaret`, whose click is one since then.
 */
function usePosition(
  props: Pick<TabProps<FileTabParams>, "thread" | "params" | "tab">,
  document: SourceDocument | null,
  surface: SourceSurface,
) {
  const { params, tab } = props;
  const { sessions } = surface;
  const clicksBefore = useRef(0);
  useEffect(() => {
    clicksBefore.current = sessions.clicks;
  }, [sessions, tab.opened]);
  useTabPosition(props, () => {
    if (!document) return params;
    const click = sessions.lastClick;
    const since = click && click.id === document.id && sessions.clicks > clicksBefore.current ? click : null;
    return filePosition(params, document.lines, since, sessions.visible?.(document.id) ?? null);
  });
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
  const asSource = !markdown || !rendered;
  const text = shown?.content.kind === "text" ? shown.content.text : null;
  const lines = useMemo(() => (text === null ? null : fileLines(splitLines(text))), [text]);
  const document = useMemo<SourceDocument | null>(() => {
    if (!lines || !asSource) return null;
    const language = languageOfPath(path);
    return { id: path, view: "file", thread, path, language, ...lines, wordChars: wordChars(language) };
  }, [thread, path, lines, asSource]);
  const context = { thread, path, ...(line ? { line } : {}), ...(document ? { document } : {}) };
  const documents = useMemo(() => (document ? [document] : []), [document]);
  const surface = useSourceSurface(documents);
  usePosition({ thread, params, tab }, document, surface);
  const caret = useCaret(document, surface, line, params.column, tab.opened);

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
        {document && <SourceStatusList status={surface.status(document.id)} />}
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
          focus={caret}
          source={asSource}
          document={document}
          surface={surface}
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
  focus: boolean;
  source: boolean;
  document: SourceDocument | null;
  surface: SourceSurface;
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
      if (!props.document) return null;
      return (
        <SourceLines
          document={props.document}
          line={props.line}
          opened={props.opened}
          focus={props.focus}
          surface={props.surface}
        />
      );
  }
}
