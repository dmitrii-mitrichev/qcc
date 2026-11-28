import { FileDiffIcon, FileTextIcon } from "lucide-react";

import type { ChangedFile, Thread } from "../../api/protocol.gen";
import { FILE_TAB } from "../../ui/kit";
import { ui, useUi } from "../../ui/registry";
import { Button } from "@/components/ui/button";

/** The kind of tab of a file's diff, this module's; a file itself opens in `FILE_TAB`, whoever draws it. */
export const DIFF_TAB = "diff";

/**
 * Buttons on a changed file: open its diff in a tab of its own, and open the file
 * as it is now, when some module draws files. Neither knows who draws the tab.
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
  /** Offer the diff's own tab; not inside that tab. */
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
    </>
  );
}
