import { FilePenIcon, FileTextIcon, ListTodoIcon, SearchIcon, WrenchIcon } from "lucide-react";

import { parseDiff } from "../../state/diff";
import { toolFileRef } from "../../state/filePaths";
import { relativePath } from "../../util/format";
import {
  CommandTrace,
  CopyButton,
  DiffView,
  Duration,
  ItemMenu,
  ItemTrace,
  Markdown,
  OpenFileButton,
  ReasoningTrace,
  StatusMark,
  ToolTrace,
} from "../../ui/kit";
import type { ItemRendererProps } from "../../ui/registry";
import { NotedText } from "./NoteMarks";
import { NoteButton } from "./Notes";

export const CORE_ITEM_TYPES = [
  "agentMessage",
  "reasoning",
  "plan",
  "command",
  "fileChange",
  "fileRead",
  "search",
  "tool",
] as const;

function summarize(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

/** Draws every built-in item type. Registered per type, so any one can be replaced. */
export function CoreItem({ item, thread, timing, turn }: ItemRendererProps) {
  switch (item.type) {
    case "agentMessage":
      return (
        <div className="message agent group/message">
          {item.text ? (
            <NotedText text={item.text}>
              <Markdown text={item.text} />
            </NotedText>
          ) : (
            <StatusMark status={item.status} />
          )}
          {item.text && item.status !== "pending" && (
            // The reply's own actions: faint until the pointer is over the reply, so a
            // long conversation does not read as a column of buttons.
            <div className="mt-1 flex items-center gap-1">
              <StatusMark status={item.status} />
              {/* How long the whole turn took, under its last reply. */}
              <Duration
                timing={turn}
                running={false}
                className="text-xs text-muted-foreground/70 tabular-nums"
              />
              {/* The buttons sit flush: each one's padding is the space around its icon, so
                  text-to-icon and icon-to-icon gaps come out equal. A 20px box keeps the hover
                  fill close to the 16px line of the duration instead of hanging below it. */}
              <div className="flex items-center">
                <CopyButton
                  text={item.text}
                  label="Copy the reply"
                  className="size-5 opacity-0 transition-opacity group-hover/message:opacity-100 focus-visible:opacity-100"
                />
                <NoteButton
                  text={item.text}
                  className="size-5 opacity-0 transition-opacity group-hover/message:opacity-100 focus-visible:opacity-100"
                />
                <ItemMenu
                  item={item}
                  thread={thread}
                  className="size-5 opacity-0 transition-opacity group-hover/message:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
                />
              </div>
            </div>
          )}
        </div>
      );
    case "reasoning":
      return <ReasoningTrace text={item.text} status={item.status} timing={timing} />;
    case "plan":
      return (
        <ItemTrace icon={<ListTodoIcon />} title="Plan" status={item.status} open>
          <div className="text-foreground">
            <Markdown text={item.text} />
          </div>
        </ItemTrace>
      );
    case "command":
      return (
        <CommandTrace
          command={item.command}
          output={item.output}
          exitCode={item.exit_code}
          status={item.status}
          timing={timing}
        />
      );
    case "fileChange": {
      const files = item.diff ? parseDiff(item.diff, item.path) : [];
      const additions = files.reduce((sum, file) => sum + file.additions, 0);
      const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
      const lines = files.reduce((sum, file) => sum + file.lines.length, 0);
      return (
        <ItemTrace
          icon={<FilePenIcon />}
          title={`Edit ${relativePath(item.path, thread.cwd)}`}
          hint={item.path}
          status={item.status}
          timing={timing}
          description={
            files.length > 0 && (
              <span className="diff-stat">
                <span className="add">+{additions}</span> <span className="del">−{deletions}</span>
              </span>
            )
          }
          open={lines > 0 && lines <= 30}
          actions={<OpenFileButton path={item.path} />}
        >
          {files.length > 0 ? <DiffView files={files} thread={thread} bare /> : null}
        </ItemTrace>
      );
    }
    case "fileRead":
      return (
        <ToolTrace
          icon={<FileTextIcon />}
          title={`Read ${relativePath(item.path, thread.cwd)}`}
          hint={item.path}
          status={item.status}
          timing={timing}
          actions={<OpenFileButton path={item.path} />}
        />
      );
    case "search":
      return <ToolTrace icon={<SearchIcon />} title={`Search ${item.query}`} hint={item.query} status={item.status} timing={timing} />;
    case "tool": {
      // The file a tool works on, whatever the agent calls the tool: a key of its input says.
      const file = toolFileRef(item.input);
      return (
        <ToolTrace
          icon={<WrenchIcon />}
          title={
            <>
              {item.name} <span className="font-mono text-xs opacity-70">{summarize(item.input)}</span>
            </>
          }
          hint={item.name}
          status={item.status}
          input={item.input}
          output={item.output}
          timing={timing}
          actions={file && <OpenFileButton path={file.path} line={file.line} />}
        />
      );
    }
    // The task list is the `todos` module's to draw; other kinds have renderers of their own.
    case "todos":
    case "extension":
      return null;
  }
}

