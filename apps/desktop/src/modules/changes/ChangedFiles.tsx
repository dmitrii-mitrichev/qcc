import type { ReactNode } from "react";

import type { ChangedFile, EnvironmentChanges } from "../../api/protocol.gen";
import { ChangeKindMark, DiffStat } from "../../ui/kit";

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
            <ChangeKindMark kind={file.kind} className="w-3 text-[11.5px]" />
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
