// How modules put text into a thread's composer without knowing who draws it: the composer
// listens while drawn, and whatever comes meanwhile waits in that thread's draft.

/** `change` rewrites the whole text, the caret going to its end; `insert` goes in at the caret. */
export type ComposerEdit = { kind: "change"; change: (text: string) => string } | { kind: "insert"; text: string };

type Listener = (edit: ComposerEdit) => void;

const listeners = new Map<string, Listener>();
// Unsent text survives switching between threads.
const drafts = new Map<string, string>();

export function readDraft(threadId: string): string {
  return drafts.get(threadId) ?? "";
}

export function saveDraft(threadId: string, text: string): void {
  drafts.set(threadId, text);
}

export function listenComposer(threadId: string, listener: Listener): () => void {
  listeners.set(threadId, listener);
  return () => {
    if (listeners.get(threadId) === listener) listeners.delete(threadId);
  };
}

function edit(threadId: string, edit: ComposerEdit): void {
  const listener = listeners.get(threadId);
  if (listener) {
    listener(edit);
    return;
  }
  const draft = readDraft(threadId);
  saveDraft(threadId, edit.kind === "change" ? edit.change(draft) : insertAt(draft, draft.length, draft.length, edit.text).text);
}

/** The composer takes the focus. */
export function changeComposer(threadId: string, change: (text: string) => string): void {
  edit(threadId, { kind: "change", change });
}

/** At the caret, replacing what is selected; at the end of the draft while the composer is not drawn. */
export function insertIntoComposer(threadId: string, text: string): void {
  if (text !== "") edit(threadId, { kind: "insert", text });
}

/**
 * `insertion` put between `text[0, start)` and `text[end, …)`, with a space on either side
 * where it would otherwise run into a word. `caret` is right after it.
 */
export function insertAt(text: string, start: number, end: number, insertion: string): { text: string; caret: number } {
  const before = text.slice(0, Math.max(0, Math.min(start, text.length)));
  const after = text.slice(Math.max(before.length, Math.min(end, text.length)));
  const lead = before !== "" && !/\s$/.test(before) && !/^[\s.,;:!?)\]}]/.test(insertion) ? " " : "";
  const trail = after !== "" && !/^[\s.,;:!?)\]}]/.test(after) && !/\s$/.test(insertion) ? " " : "";
  const placed = `${lead}${insertion}${trail}`;
  return { text: before + placed + after, caret: before.length + lead.length + insertion.length };
}
