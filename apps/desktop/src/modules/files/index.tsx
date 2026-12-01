// The files of a thread's directory: a viewer that opens a file in a tab of the
// thread (kind `file`, from anywhere: a click in the tree, a path in the timeline,
// a changed file), and a tree of the directory in the side panel.

import { FileTextIcon } from "lucide-react";

import { FILE_TAB } from "../../ui/kit";
import { baseName } from "../../util/format";
import type { UiModule } from "../../ui/registry";
import { FileTree } from "./FileTree";
import { type FileTabParams, FileViewer } from "./FileViewer";

export const filesModule: UiModule = {
  id: "core.files",
  activate(ui) {
    ui.tabKind<FileTabParams>({
      kind: FILE_TAB,
      key: ({ path }) => path,
      title: ({ path }) => baseName(path),
      hint: ({ path }) => path,
      icon: FileTextIcon,
      render: FileViewer,
    });
    ui.block({
      id: "files.tree",
      title: "Files",
      hint: "The files of the thread's directory",
      scope: "thread",
      placement: { slot: "thread.panel", order: 7 },
      // Nothing to show before a worktree is made, or once it is gone.
      when: ({ thread }) => thread.environment?.state !== "pending" && thread.environment?.state !== "removed",
      render: FileTree,
    });
  },
};
