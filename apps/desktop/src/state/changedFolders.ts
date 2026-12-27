import type { ChangedFile } from "../api/protocol.gen";

export type ChangedFolder = { folder: string; files: { name: string; file: ChangedFile }[] };

/** Changed files by their folder, both in the order of the diff; `""` is the thread's directory. */
export function changedFolders(files: readonly ChangedFile[]): ChangedFolder[] {
  const folders = new Map<string, ChangedFolder>();
  for (const file of files) {
    const cut = file.path.lastIndexOf("/");
    const folder = file.path.slice(0, Math.max(cut, 0));
    const known = folders.get(folder) ?? { folder, files: [] };
    known.files.push({ name: file.path.slice(cut + 1), file });
    folders.set(folder, known);
  }
  return [...folders.values()];
}
