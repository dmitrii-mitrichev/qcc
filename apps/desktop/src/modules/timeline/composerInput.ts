// The timeline puts text into the composer through this channel: a thread's composer
// listens while drawn, and whatever comes meanwhile waits in that thread's draft.

type Listener = (change: (text: string) => string) => void;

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

/** The composer takes the focus. */
export function changeComposer(threadId: string, change: (text: string) => string): void {
  const listener = listeners.get(threadId);
  if (listener) listener(change);
  else saveDraft(threadId, change(readDraft(threadId)));
}
