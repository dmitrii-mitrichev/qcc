import { ArrowLeftIcon, CodeXmlIcon, CopyIcon, FileIcon, MoreHorizontalIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { native } from "../../api/platform";
import type { FileContent, SkillReadParams, SkillReadResult } from "../../api/protocol.gen";
import { openInEditor } from "../../api/editor";
import { languageOfPath } from "../../state/languages";
import { type SkillEntry, splitFrontmatter } from "../../state/skills";
import { store } from "../../state/store";
import { Markdown } from "../../ui/kit/Markdown";
import { copyText } from "../../util/clipboard";
import { baseName, errorMessage, formatSize } from "../../util/format";
import { getEditor } from "../open-in-editor/preference";
import { setSkillOn } from "./SkillList";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useHighlightedCode } from "@/hooks/use-highlighted-code";

/** Who the skill is of: "QCC" with its plugin, or the agent with where it has it from. */
export type SkillOwner = { label: string; detail?: string };

const TABS = [
  ["preview", "Preview"],
  ["source", "Source"],
  ["files", "Files"],
  ["details", "Details"],
] as const;

type Read = { state: "loading" } | { state: "done"; result: SkillReadResult } | { state: "failed"; error: string };

function readParams(entry: SkillEntry): SkillReadParams | null {
  if (entry.plugin !== undefined) return { name: entry.name };
  return entry.path ? { path: entry.path } : null;
}

/** Read again when the skill or the file asked for changes; an answer for an earlier one is dropped. */
function useSkillRead(params: SkillReadParams | null, file: string | null): Read | null {
  const key = params && JSON.stringify([params, file]);
  const [read, setRead] = useState<{ key: string; read: Read } | null>(null);
  useEffect(() => {
    if (!key || !params) return;
    let current = true;
    setRead({ key, read: { state: "loading" } });
    store()
      .api.call("skill.read", file ? { ...params, file } : params)
      .then(
        (result) => current && setRead({ key, read: { state: "done", result } }),
        (error: unknown) => current && setRead({ key, read: { state: "failed", error: errorMessage(error) } }),
      );
    return () => {
      current = false;
    };
    // `key` stands for `params` and `file`.
  }, [key]);
  if (!key) return null;
  return read?.key === key ? read.read : { state: "loading" };
}

async function copy(text: string, what: string) {
  if (await copyText(text)) store().notify(`Copied the ${what}`);
  else store().notify("Could not copy to the clipboard");
}

function openFile(path: string) {
  void openInEditor(path, getEditor()).catch((error: unknown) =>
    store().showError(`Cannot open ${path} in an editor: ${errorMessage(error)}`),
  );
}

export function SkillInspector(props: { entry: SkillEntry; owner: SkillOwner; close: () => void; narrow: boolean }) {
  const { entry, owner, close, narrow } = props;
  const params = useMemo(() => readParams(entry), [entry]);
  const read = useSkillRead(params, null);
  const [tab, setTab] = useState("preview");
  const path = read?.state === "done" ? read.result.path : entry.path;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-slot="skill-inspector">
      <header className="flex items-start gap-2 border-b px-4 pt-3 pb-3 narrow:px-gutter">
        {narrow && (
          <Button variant="ghost" size="icon-sm" className="-ml-1.5" aria-label="Back to the skills" onClick={close}>
            <ArrowLeftIcon />
          </Button>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="truncate text-base font-semibold" title={entry.name}>
            {entry.name}
          </h2>
          <p className="truncate text-meta text-muted-foreground">
            {owner.label}
            {owner.detail && <> · {owner.detail}</>}
          </p>
        </div>
        <InspectorMenu entry={entry} path={path} />
        {!narrow && (
          <Button variant="ghost" size="icon-sm" aria-label="Close (Escape)" title="Close (Escape)" onClick={close}>
            <XIcon />
          </Button>
        )}
      </header>

      {!params ? (
        <Unavailable entry={entry}>
          {entry.builtIn
            ? `Built into ${owner.label}, which does not give out its text.`
            : `${owner.label} does not say where this skill's file is, so qcc cannot show it.`}
        </Unavailable>
      ) : read?.state === "failed" ? (
        <Unavailable entry={entry}>Cannot read it: {read.error}</Unavailable>
      ) : (
        <Tabs value={tab} onValueChange={(value) => setTab(String(value))} className="min-h-0 flex-1 gap-0">
          <TabsList variant="line" className="w-full justify-start gap-3 border-b px-4 narrow:px-gutter">
            {TABS.map(([value, label]) => (
              <TabsTrigger
                key={value}
                value={value}
                className="flex-none px-0 after:bg-primary! data-active:text-primary! dark:data-active:text-primary!"
              >
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="min-h-0 flex-1 overflow-auto">
            {read?.state !== "done" ? (
              <p className="px-4 py-4 text-sm text-muted-foreground narrow:px-gutter">Reading…</p>
            ) : (
              <>
                <TabsContent value="preview" className="px-4 py-3 narrow:px-gutter">
                  <Preview content={read.result.file.content} />
                </TabsContent>
                <TabsContent value="source">
                  <Source content={read.result.file.content} path={read.result.file.path} />
                </TabsContent>
                <TabsContent value="files">
                  <Files params={params} result={read.result} />
                </TabsContent>
                <TabsContent value="details" className="px-4 py-3 narrow:px-gutter">
                  <Details entry={entry} owner={owner} result={read.result} />
                </TabsContent>
              </>
            )}
          </div>
        </Tabs>
      )}

      <footer className="flex items-center gap-item border-t px-4 py-2 text-meta text-muted-foreground narrow:px-gutter">
        <CodeXmlIcon className="size-3.5 flex-none" aria-hidden />
        <span className="min-w-0 flex-1 truncate" title={path ?? undefined}>
          {path ? baseName(path) : "SKILL.md"}
        </span>
        <Button variant="ghost" size="sm" onClick={() => void copy(entry.name, "name")}>
          <CopyIcon /> Copy name
        </Button>
      </footer>
    </div>
  );
}

function InspectorMenu({ entry, path }: { entry: SkillEntry; path: string | null }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`More for ${entry.name}`} title="More" />}>
        <MoreHorizontalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {entry.plugin !== undefined && (
          <>
            <DropdownMenuItem onClick={() => setSkillOn(entry.name, entry.off)}>
              {entry.off ? "Turn on for agents" : "Turn off for agents"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onClick={() => void copy(entry.name, "name")}>Copy name</DropdownMenuItem>
        {path && <DropdownMenuItem onClick={() => void copy(path, "path")}>Copy path</DropdownMenuItem>}
        {path && native && <DropdownMenuItem onClick={() => openFile(path)}>Open in editor</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Unavailable({ entry, children }: { entry: SkillEntry; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-group overflow-auto px-4 py-4 narrow:px-gutter">
      {entry.description && <p className="text-sm">{entry.description}</p>}
      <p className="rounded-card border border-dashed px-4 py-3 text-sm text-muted-foreground">{children}</p>
    </div>
  );
}

function NotText({ content }: { content: FileContent }) {
  const why =
    content.kind === "too_large"
      ? `It is larger than ${formatSize(content.limit)}, so it is not shown.`
      : content.kind === "image"
        ? "A picture."
        : "Not text, so it is not shown.";
  return <p className="px-4 py-4 text-sm text-muted-foreground narrow:px-gutter">{why}</p>;
}

function Preview({ content }: { content: FileContent }) {
  const body = useMemo(() => (content.kind === "text" ? splitFrontmatter(content.text).body : ""), [content]);
  if (content.kind !== "text") return <NotText content={content} />;
  return (
    <div className="text-sm">
      <Markdown text={body} />
    </div>
  );
}

function Source({ content, path }: { content: FileContent; path: string }) {
  if (content.kind === "image") {
    return <img className="m-4 max-w-full" alt={path} src={`data:${content.mime};base64,${content.data}`} />;
  }
  if (content.kind !== "text") return <NotText content={content} />;
  return <SourceText text={content.text} language={languageOfPath(path) ?? "text"} />;
}

function SourceText({ text, language }: { text: string; language: string }) {
  const lines = useHighlightedCode(text, language);
  return (
    <pre className="px-4 py-3 font-mono text-meta leading-5 whitespace-pre-wrap [overflow-wrap:anywhere] narrow:px-gutter">
      {lines.map((line, index) => (
        <div key={index}>{line}</div>
      ))}
    </pre>
  );
}

/** The folder's files; a click shows one under the list. */
function Files({ params, result }: { params: SkillReadParams; result: SkillReadResult }) {
  const [shown, setShown] = useState<string | null>(null);
  const read = useSkillRead(params, shown);
  if (shown) {
    return (
      <div className="flex flex-col">
        <div className="flex items-center gap-1 border-b px-2 py-1">
          <Button variant="ghost" size="sm" onClick={() => setShown(null)}>
            <ArrowLeftIcon /> Files
          </Button>
          <span className="min-w-0 truncate font-mono text-meta text-muted-foreground">{shown}</span>
        </div>
        {read?.state === "done" ? (
          <Source content={read.result.file.content} path={read.result.file.path} />
        ) : (
          <p className="px-4 py-4 text-sm text-muted-foreground">{read?.state === "failed" ? read.error : "Reading…"}</p>
        )}
      </div>
    );
  }
  return (
    <ul className="flex flex-col divide-y">
      {result.files.map((file) => (
        <li key={file.path}>
          <button
            type="button"
            data-slot="skill-file"
            className="flex min-h-touch w-full cursor-pointer items-center gap-2 px-4 py-2 text-left hover:bg-muted/50 narrow:px-gutter"
            onClick={() => setShown(file.path === result.file.path ? null : file.path)}
            disabled={file.path === result.file.path}
          >
            <FileIcon className="size-4 flex-none text-faint" aria-hidden />
            <span className="min-w-0 flex-1 truncate font-mono text-meta">{file.path}</span>
            <span className="flex-none text-meta text-faint tabular-nums">{formatSize(file.size)}</span>
          </button>
        </li>
      ))}
      {result.incomplete && <li className="px-4 py-2 text-meta text-muted-foreground">More files are not listed.</li>}
    </ul>
  );
}

function reach(entry: SkillEntry): string {
  if (entry.off) return "No thread: turned off";
  return entry.onRequest ? "Threads that ask for it (qcc thread spawn --skill)" : "Every thread";
}

function Details({ entry, owner, result }: { entry: SkillEntry; owner: SkillOwner; result: SkillReadResult }) {
  const fields = useMemo(
    () => (result.file.content.kind === "text" ? splitFrontmatter(result.file.content.text).fields : []),
    [result],
  );
  const shown = new Set(["name", "description"]);
  return (
    <dl className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-2 text-sm narrow:grid-cols-1 narrow:gap-y-0.5">
      <Detail term="Name">{entry.name}</Detail>
      <Detail term="Description">{entry.description || "—"}</Detail>
      {entry.plugin !== undefined ? (
        <>
          <Detail term="Plugin">{entry.plugin}</Detail>
          <Detail term="Offered">{entry.onRequest ? "On request" : "To every session"}</Detail>
          <Detail term="Reaches">{reach(entry)}</Detail>
        </>
      ) : (
        <>
          <Detail term="Agent">{owner.label}</Detail>
          {entry.source && <Detail term="Source">{entry.source}</Detail>}
          <Detail term="Kind">{entry.builtIn ? "Built into the agent" : "Installed"}</Detail>
          <Detail term="Switched">In the agent's own configuration</Detail>
        </>
      )}
      <Detail term="Path">
        <code className="font-mono text-meta [overflow-wrap:anywhere]">{result.path}</code>
      </Detail>
      {fields
        .filter(([key]) => !shown.has(key))
        .map(([key, value]) => (
          <Detail key={key} term={key}>
            <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</span>
          </Detail>
        ))}
    </dl>
  );
}

function Detail({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground narrow:mt-2 narrow:text-meta">{term}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}
