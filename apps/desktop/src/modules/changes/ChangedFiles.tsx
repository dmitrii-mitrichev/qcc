import type { ReactNode } from "react";

import type { ChangeKind, ChangedFile, EnvironmentChanges } from "../../api/protocol.gen";
import { DiffStat } from "../../ui/kit";

const kindMark: Record<ChangeKind, string> = { added: "A", modified: "M", deleted: "D", untracked: "N" };
const kindTitle: Record<ChangeKind, string> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  untracked: "New, not yet tracked",
};

/** The changed files, each a link to its diff, with the buttons `actions` adds at its end. */
export function ChangedFiles({
  changes,
  open,
  actions,
}: {
  changes: EnvironmentChanges;
  open: (path: string) => void;
  actions?: (path: string, file: ChangedFile) => ReactNode;
}) {
  return (
    <ul className="changed-files">
      {changes.files.map((file) => (
        <li key={file.path} className="flex items-center pr-1">
          <button className="min-w-0 flex-1" onClick={() => open(file.path)} title={file.path}>
            <span className={`kind ${file.kind}`} title={kindTitle[file.kind]}>
              {kindMark[file.kind]}
            </span>
            <span className="diff-path">{file.path}</span>
            {file.additions !== undefined && file.additions !== null && (
              <DiffStat additions={file.additions} deletions={file.deletions ?? 0} />
            )}
          </button>
          {actions?.(file.path, file)}
        </li>
      ))}
    </ul>
  );
}
