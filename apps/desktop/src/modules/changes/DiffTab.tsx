import { FoldVerticalIcon, RefreshCwIcon, UnfoldVerticalIcon } from "lucide-react";
import { useEffect, useMemo } from "react";

import { isBinary } from "../../state/changes";
import type { TabProps } from "../../ui/registry";
import { DiffStat, DiffView, diffDocument, diffDocumentId } from "../../ui/kit";
import { useSourceSurface } from "../../ui/kit/sourceSessions";
import { Button } from "@/components/ui/button";
import { FileHeadActions } from "./FileHeadActions";
import { useChanges } from "../../ui/kit/useChanges";

export type DiffTabParams = { path: string };

/**
 * The diff of one changed file in a tab of its own: read through the same reader as
 * the Changes tab, so it keeps up as the agent goes on editing it.
 */
export function DiffTab({ thread, params }: TabProps<DiffTabParams>) {
  const { path } = params;
  const { reader, state, changes, error, loading, reload } = useChanges(thread);
  const changed = changes?.files.find((file) => file.path === path);
  const diff = state.diffs.get(path);
  const file = diff && (diff.state === "read" || diff.state === "reading") ? diff.file : undefined;
  const whole = state.full.has(path);
  const canShowWhole = changed?.kind === "modified" && !isBinary(changed) && !file?.binary;
  // Its code is a source document here, so the decorators' status stands in this header.
  const id = file && diffDocumentId(file, 0);
  const documents = useMemo(() => (file && id && !file.binary ? [diffDocument(thread, file, id)] : []), [thread, file, id]);
  const surface = useSourceSurface(documents);

  // Asked again whenever the reader moves on: it reads the file when it is new or stale.
  useEffect(() => reader.want([path]), [reader, state, path]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-none items-center gap-2 border-b bg-muted py-1.5 pr-2 pl-4 text-sm">
        <span className="diff-path min-w-0 truncate" title={path}>
          {path}
        </span>
        {changed?.additions !== undefined && changed.additions !== null && (
          <DiffStat additions={changed.additions} deletions={changed.deletions ?? 0} />
        )}
        <span className="flex-1" />
        {id &&
          surface.status(id).map((said, index) => (
            <span key={index} className="flex-none font-[family-name:var(--mono)] text-xs text-muted-foreground tabular-nums">
              {said}
            </span>
          ))}
        <FileHeadActions thread={thread} path={path} changed={changed} diffTab={false} />
        {canShowWhole && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-pressed={whole}
            className="aria-pressed:bg-background"
            title={whole ? "Show only the changes" : "Show the whole file"}
            onClick={() => reader.setFull(path, !whole)}
          >
            {whole ? <FoldVerticalIcon /> : <UnfoldVerticalIcon />}
          </Button>
        )}
        <Button variant="ghost" size="icon-xs" disabled={loading} title="Read the changes again" onClick={reload}>
          <RefreshCwIcon className={loading ? "animate-spin" : undefined} />
        </Button>
      </div>
      {error && <div className="notice error m-3">{error}</div>}
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {!changes ? (
          <p className="text-sm text-muted-foreground">{loading ? "Reading changes…" : ""}</p>
        ) : !changed ? (
          <p className="text-sm text-muted-foreground">This file has no changes now.</p>
        ) : isBinary(changed) ? (
          <p className="text-sm text-muted-foreground">A binary file: there is no diff to show.</p>
        ) : diff?.state === "failed" ? (
          <div className="notice error">{diff.error}</div>
        ) : file ? (
          file.lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">No change in the text (its mode, perhaps).</p>
          ) : (
            <DiffView files={[file]} thread={thread} bare surface={surface} />
          )
        ) : (
          <p className="text-sm text-muted-foreground">Reading the diff…</p>
        )}
      </div>
    </div>
  );
}
