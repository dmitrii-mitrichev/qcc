import { store, useApp } from "../../state/store";

/** Empty means "find an editor". */
export function getEditor(): string {
  return store().getState().desktop.editor ?? "";
}

export function setEditor(command: string): void {
  const next = command.trim();
  if (next !== getEditor()) store().setDesktop({ editor: next || null });
}

export function useEditor(): string {
  return useApp((state) => state.desktop.editor ?? "");
}
