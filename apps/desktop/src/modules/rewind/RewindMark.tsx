import { HistoryIcon } from "lucide-react";

import type { Thread } from "../../api/protocol.gen";
import type { RewindEntry } from "../../state/timeline";
import { ui } from "../../ui/registry";
import { Button } from "@/components/ui/button";
import { RewindDialog } from "./RewindDialog";

/**
 * Where the thread was rewound: what to, how many turns the agent forgot (folded above it until
 * shown), and while nothing has happened since, the way back.
 */
export function RewindMark(props: {
  thread: Thread;
  entry: RewindEntry;
  /** Turns the rewind took away that are still away. */
  turns: number;
  shown: boolean;
  toggle: () => void;
  undoable: boolean;
}) {
  const { thread, entry, turns, shown, toggle, undoable } = props;
  const files = entry.files;
  return (
    <div
      role="separator"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-dashed border-border px-3 py-1.5 text-xs text-muted-foreground"
    >
      <HistoryIcon className="size-3.5 flex-none" />
      <span className="text-foreground">
        Rewound to turn {entry.number}
        {files ? `, with the files (${files.changed} changed)` : ""}
      </span>
      {entry.undone ? (
        <span>· undone</span>
      ) : (
        turns > 0 && (
          <span>· the agent forgot {turns === 1 ? "the turn" : `${turns} turns`} after it</span>
        )
      )}
      <span className="flex-1" />
      {!entry.undone && turns > 0 && (
        <Button variant="ghost" size="xs" onClick={toggle}>
          {shown ? "Fold the rewound turns" : "Show the rewound turns"}
        </Button>
      )}
      {undoable && (
        <Button
          variant="outline"
          size="xs"
          onClick={() => ui.showDialog(({ close }) => <RewindDialog thread={thread} undo close={close} />)}
        >
          Undo rewind
        </Button>
      )}
    </div>
  );
}
