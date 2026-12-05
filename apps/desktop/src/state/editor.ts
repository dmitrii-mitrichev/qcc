import type { Thread } from "../api/protocol.gen";

export type EditorTarget = { dir: string } | { reason: string };

/**
 * Before the environment is ready, `cwd` is the folder it is made from, not where the thread
 * works, so it is not offered.
 */
export function editorTarget(thread: Thread, exists: boolean | undefined): EditorTarget {
  switch (thread.environment?.state) {
    case "pending":
      return { reason: "The thread's directory is not made yet" };
    case "failed":
      return { reason: "The thread's directory could not be made" };
    case "removed":
      return { reason: "The thread's directory was removed" };
  }
  if (exists === false) return { reason: `${thread.cwd} does not exist any more` };
  return { dir: thread.cwd };
}
