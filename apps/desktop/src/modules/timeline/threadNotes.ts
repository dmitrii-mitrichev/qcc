// Notes waiting for each thread's next message. Like the composer's draft they belong
// to the window: they survive switching threads, not a restart. The model is `state/notes.ts`.

import { useCallback, useSyncExternalStore } from "react";

import { type Note, addNote, editNote, keepSent, removeNote } from "../../state/notes";

/** `noteId` is null for a new note. */
export type NoteDraft = { entryKey: string; noteId: string | null; quote: string; fragment: boolean; at?: number };

/** `sent` notes are shown read-only where they were left; not stored with the message, so a restart forgets them. */
type ThreadNotes = { notes: readonly Note[]; draft: NoteDraft | null; sent: readonly Note[] };

const EMPTY: ThreadNotes = { notes: [], draft: null, sent: [] };
const threads = new Map<string, ThreadNotes>();
const watchers = new Set<() => void>();
let counter = 0;

function read(threadId: string): ThreadNotes {
  return threads.get(threadId) ?? EMPTY;
}

function write(threadId: string, change: (current: ThreadNotes) => ThreadNotes): void {
  const current = read(threadId);
  const next = change(current);
  if (next === current) return;
  if (next.notes.length === 0 && next.draft === null && next.sent.length === 0) threads.delete(threadId);
  else threads.set(threadId, next);
  for (const watcher of watchers) watcher();
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}

export function useThreadNotes(threadId: string): ThreadNotes {
  const get = useCallback(() => read(threadId), [threadId]);
  return useSyncExternalStore(watch, get);
}

export function threadNotes(threadId: string): readonly Note[] {
  return read(threadId).notes;
}

export function startNote(threadId: string, draft: Omit<NoteDraft, "noteId">): void {
  write(threadId, (current) => ({ ...current, draft: { ...draft, noteId: null } }));
}

export function editSavedNote(threadId: string, note: Note): void {
  write(threadId, (current) => ({
    ...current,
    draft: { entryKey: note.entryKey, noteId: note.id, quote: note.quote, fragment: note.fragment, at: note.at },
  }));
}

export function closeDraft(threadId: string): void {
  write(threadId, (current) => (current.draft ? { ...current, draft: null } : current));
}

/** Removes a saved note when its text is emptied. */
export function saveDraftNote(threadId: string, text: string): void {
  write(threadId, (current) => {
    const draft = current.draft;
    if (!draft) return current;
    const notes =
      draft.noteId === null
        ? addNote(current.notes, {
            id: `note-${++counter}`,
            entryKey: draft.entryKey,
            quote: draft.quote,
            fragment: draft.fragment,
            at: draft.at,
            text,
          })
        : editNote(current.notes, draft.noteId, text);
    return { ...current, notes, draft: null };
  });
}

export function deleteNote(threadId: string, id: string): void {
  write(threadId, (current) => {
    const notes = removeNote(current.notes, id);
    const draft = current.draft?.noteId === id ? null : current.draft;
    return notes === current.notes && draft === current.draft ? current : { ...current, notes, draft };
  });
}

export function clearNotes(threadId: string): void {
  write(threadId, (current) =>
    current.notes.length === 0 ? current : { ...current, notes: [], sent: keepSent(current.sent, current.notes) },
  );
}

// Notes an entry's text shows in place; the cards under the entry are for the rest.
const anchored = new Map<string, readonly string[]>();
const anchorWatchers = new Set<() => void>();
const NONE: readonly string[] = [];

function anchorKey(threadId: string, entryKey: string): string {
  return `${threadId}\n${entryKey}`;
}

/** Ids are note ids or `DRAFT_MARK`. */
export function setAnchored(threadId: string, entryKey: string, ids: readonly string[]): void {
  const key = anchorKey(threadId, entryKey);
  const current = anchored.get(key) ?? NONE;
  if (current.length === ids.length && current.every((id, index) => id === ids[index])) return;
  if (ids.length === 0) anchored.delete(key);
  else anchored.set(key, ids);
  for (const watcher of anchorWatchers) watcher();
}

export function useAnchored(threadId: string, entryKey: string): readonly string[] {
  const key = anchorKey(threadId, entryKey);
  const get = useCallback(() => anchored.get(key) ?? NONE, [key]);
  const subscribe = useCallback((watcher: () => void) => {
    anchorWatchers.add(watcher);
    return () => anchorWatchers.delete(watcher);
  }, []);
  return useSyncExternalStore(subscribe, get);
}

// The thread's timeline listens while drawn, to bring a note's entry into view.
export type RevealOptions = {
  /** Unfold the entry, and the group of steps it is in. */
  open?: boolean;
};
type Revealer = (entryKey: string, options?: RevealOptions) => void;
const revealers = new Map<string, Revealer>();

export function listenReveal(threadId: string, revealer: Revealer): () => void {
  revealers.set(threadId, revealer);
  return () => {
    if (revealers.get(threadId) === revealer) revealers.delete(threadId);
  };
}

export function revealEntry(threadId: string, entryKey: string, options?: RevealOptions): void {
  revealers.get(threadId)?.(entryKey, options);
}
