// The notes waiting in each thread for its next message, and the one being written.
// Like the composer's draft they belong to the window: they survive switching
// threads, not a restart. What they are and how they make a message is
// `state/notes.ts`.

import { useCallback, useSyncExternalStore } from "react";

import { type Note, addNote, editNote, keepSent, removeNote } from "../../state/notes";

/** A note being written or changed under an entry: a new one (`noteId` null) or a saved one. */
export type NoteDraft = { entryKey: string; noteId: string | null; quote: string; fragment: boolean; at?: number };

/**
 * `sent`: the notes that went out with a message, kept to show where they were left,
 * read only. They are not stored with the message, so a restart forgets them.
 */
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

/** A thread's notes and the one being written, kept current. */
export function useThreadNotes(threadId: string): ThreadNotes {
  const get = useCallback(() => read(threadId), [threadId]);
  return useSyncExternalStore(watch, get);
}

export function threadNotes(threadId: string): readonly Note[] {
  return read(threadId).notes;
}

/** Open the editor for a new note on an entry, quoting `quote`. */
export function startNote(threadId: string, draft: Omit<NoteDraft, "noteId">): void {
  write(threadId, (current) => ({ ...current, draft: { ...draft, noteId: null } }));
}

/** Open the editor on a saved note. */
export function editSavedNote(threadId: string, note: Note): void {
  write(threadId, (current) => ({
    ...current,
    draft: { entryKey: note.entryKey, noteId: note.id, quote: note.quote, fragment: note.fragment, at: note.at },
  }));
}

export function closeDraft(threadId: string): void {
  write(threadId, (current) => (current.draft ? { ...current, draft: null } : current));
}

/** Save what the editor holds: a new note, or the changed text of one (removed when emptied). */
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

/** The notes went out with a message: from now on they are shown as sent. */
export function clearNotes(threadId: string): void {
  write(threadId, (current) =>
    current.notes.length === 0 ? current : { ...current, notes: [], sent: keepSent(current.sent, current.notes) },
  );
}

// Which notes of an entry its text shows where they were left: the text finds their
// passages once it is drawn, and the cards under the entry are for the rest.
const anchored = new Map<string, readonly string[]>();
const anchorWatchers = new Set<() => void>();
const NONE: readonly string[] = [];

function anchorKey(threadId: string, entryKey: string): string {
  return `${threadId}\n${entryKey}`;
}

/** Say which marks (note ids, or `DRAFT_MARK`) the text of an entry shows. */
export function setAnchored(threadId: string, entryKey: string, ids: readonly string[]): void {
  const key = anchorKey(threadId, entryKey);
  const current = anchored.get(key) ?? NONE;
  if (current.length === ids.length && current.every((id, index) => id === ids[index])) return;
  if (ids.length === 0) anchored.delete(key);
  else anchored.set(key, ids);
  for (const watcher of anchorWatchers) watcher();
}

/** The marks the text of an entry shows, kept current. */
export function useAnchored(threadId: string, entryKey: string): readonly string[] {
  const key = anchorKey(threadId, entryKey);
  const get = useCallback(() => anchored.get(key) ?? NONE, [key]);
  const subscribe = useCallback((watcher: () => void) => {
    anchorWatchers.add(watcher);
    return () => anchorWatchers.delete(watcher);
  }, []);
  return useSyncExternalStore(subscribe, get);
}

// Bringing the entry a note is on into view: the timeline of the thread listens
// while it is drawn.
type Revealer = (entryKey: string) => void;
const revealers = new Map<string, Revealer>();

export function listenReveal(threadId: string, revealer: Revealer): () => void {
  revealers.set(threadId, revealer);
  return () => {
    if (revealers.get(threadId) === revealer) revealers.delete(threadId);
  };
}

export function revealEntry(threadId: string, entryKey: string): void {
  revealers.get(threadId)?.(entryKey);
}
