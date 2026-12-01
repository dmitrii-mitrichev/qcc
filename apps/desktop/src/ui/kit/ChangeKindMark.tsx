// How a changed file is marked wherever changes are listed (the Changes tab, the file
// tree), so that the views agree on the letter and the colour of each kind.

import type { ChangeKind } from "../../api/protocol.gen";
import { cn } from "@/lib/utils";

const MARK: Record<ChangeKind, string> = { added: "A", modified: "M", deleted: "D", untracked: "N" };

const TITLE: Record<ChangeKind, string> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  untracked: "New, not yet tracked",
};

/** The text colour of a kind of change: new files green, edits blue, deletions red. */
export const changeKindColor: Record<ChangeKind, string> = {
  added: "text-(--green)",
  untracked: "text-(--green)",
  modified: "text-(--blue)",
  deleted: "text-destructive",
};

/** The letter of a kind of change in its colour; `className` sets its size. */
export function ChangeKindMark({ kind, className }: { kind: ChangeKind; className?: string }) {
  return (
    <span className={cn("flex-none font-mono font-semibold", changeKindColor[kind], className)} title={TITLE[kind]}>
      {MARK[kind]}
    </span>
  );
}
