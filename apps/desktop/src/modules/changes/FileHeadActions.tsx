import { FileDiffIcon, FileTextIcon } from "lucide-react";

import type { ChangedFile, Thread } from "../../api/protocol.gen";
import { FILE_TAB, OpenWithAppButton } from "../../ui/kit";
import { ui, useUi } from "../../ui/registry";
import { Button } from "@/components/ui/button";

/** A file itself opens in `FILE_TAB`, whoever draws it. */
export const DIFF_TAB = "diff";

/**
 * Opening the file as it is now is offered only when some module draws files; opening it in
 * the system's app, only in the desktop app.
 */
export function FileHeadActions({
  thread,
  path,
  changed,
  diffTab = true,
}: {
  thread: Thread;
  path: string;
  changed: ChangedFile | undefined;
  /** Not inside that tab itself. */
  diffTab?: boolean;
}) {
  const files = useUi((snapshot) => snapshot.tabKinds.has(FILE_TAB));
  const gone = changed?.kind === "deleted";
  return (
    <>
      {diffTab && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="text-muted-foreground"
          title="Open the diff in a tab"
          aria-label="Open the diff in a tab"
          onClick={() => ui.openTab(thread.id, { kind: DIFF_TAB, params: { path } })}
        >
          <FileDiffIcon />
        </Button>
      )}
      {files && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="text-muted-foreground"
          disabled={gone}
          title={gone ? "The file is deleted" : "Open the file"}
          aria-label="Open the file"
          onClick={() => ui.openTab(thread.id, { kind: FILE_TAB, params: { path } })}
        >
          <FileTextIcon />
        </Button>
      )}
      <OpenWithAppButton thread={thread} path={path} disabled={gone} />
    </>
  );
}
