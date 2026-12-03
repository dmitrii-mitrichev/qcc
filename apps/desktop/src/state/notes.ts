// Notes the user leaves on entries of the timeline while reading: each one quotes
// what it is about (a selected fragment, or the start of a reply) and says something
// about it. They are not sent on their own; they wait, per thread, and go out ahead
// of the next message the user sends.

import { quoteMarkdown } from "./quote";

export type Note = {
  id: string;
  /** The timeline entry the note is about (an item's entry key is the item's id). */
  entryKey: string;
  /** What the note quotes, as the user selected it or as the entry's text was. */
  quote: string;
  /** The quote is a fragment the user selected, not the whole entry. */
  fragment: boolean;
  /**
   * Where a fragment starts in the entry's text: how many visible characters come
   * before it (`visibleLength`). Tells apart passages that occur more than once.
   */
  at?: number;
  text: string;
};

/** How long a quote may be in the message, in lines and in characters. */
export const QUOTE_LINES = 4;
export const QUOTE_CHARS = 280;

/**
 * The part of `text` a note quotes: at most `lines` lines and `chars` characters,
 * cut at a word where it can be, with `…` where something was left out. Blank lines
 * at the edges are dropped, runs of blank lines inside become one.
 */
export function excerpt(text: string, lines = QUOTE_LINES, chars = QUOTE_CHARS): string {
  const all = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line, index, list) => line !== "" || (index > 0 && list[index - 1] !== ""));
  while (all.length > 0 && all[0] === "") all.shift();
  while (all.length > 0 && all[all.length - 1] === "") all.pop();
  const kept: string[] = [];
  let used = 0;
  let cut = false;
  for (const line of all) {
    if (kept.length === lines) {
      cut = true;
      break;
    }
    const room = chars - used;
    if (line.length > room) {
      const head = line.slice(0, room);
      const space = head.lastIndexOf(" ");
      // A word cut in half reads worse than a shorter line, unless the line has no break near.
      const short = (space > room / 2 ? head.slice(0, space) : head).trimEnd();
      if (short !== "") kept.push(short);
      cut = true;
      break;
    }
    kept.push(line);
    used += line.length + 1;
  }
  while (kept.length > 0 && kept[kept.length - 1] === "") kept.pop();
  if (cut && kept.length > 0) kept[kept.length - 1] = `${kept[kept.length - 1]} …`;
  return kept.join("\n");
}

/** One note as it goes into the message: its quote, then what the user said about it. */
export function noteMarkdown(note: Pick<Note, "quote" | "text">): string {
  const quote = quoteMarkdown(excerpt(note.quote));
  const text = note.text.trim();
  return [quote, text].filter((part) => part !== "").join("\n\n");
}

/**
 * The message sent: every note, in the order they were left, then what the user
 * typed, set apart from the notes by a rule. With no notes it is the text as it is.
 */
export function composeMessage(notes: readonly Note[], text: string): string {
  const typed = text.trim();
  if (notes.length === 0) return typed;
  const parts = notes.map(noteMarkdown).filter((part) => part !== "");
  if (typed !== "") parts.push("---", typed);
  return parts.join("\n\n");
}

/** The notes with `note` added after the others. A note that says nothing is not kept. */
export function addNote(notes: readonly Note[], note: Note): readonly Note[] {
  if (note.text.trim() === "") return notes;
  return [...notes, { ...note, text: note.text.trim() }];
}

/** The notes with the text of `id` changed; changed to nothing, the note is removed. */
export function editNote(notes: readonly Note[], id: string, text: string): readonly Note[] {
  const trimmed = text.trim();
  if (trimmed === "") return removeNote(notes, id);
  if (!notes.some((note) => note.id === id)) return notes;
  return notes.map((note) => (note.id === id ? { ...note, text: trimmed } : note));
}

export function removeNote(notes: readonly Note[], id: string): readonly Note[] {
  return notes.some((note) => note.id === id) ? notes.filter((note) => note.id !== id) : notes;
}

/** The notes about one entry, in the order they were left. */
export function notesOn(notes: readonly Note[], entryKey: string): readonly Note[] {
  return notes.filter((note) => note.entryKey === entryKey);
}

/** A note shown in the text of its entry: saved and waiting, being written, or sent. */
export type NoteMark = {
  /** The note's id; `draft` for a note being written that is not saved yet. */
  id: string;
  state: "pending" | "draft" | "sent";
  quote: string;
  fragment: boolean;
  at?: number;
  /** The saved note; null for a draft. */
  note: Note | null;
};

/** The id of the mark of a new note being written. */
export const DRAFT_MARK = "draft";

/** How many sent notes a thread remembers to show where they were left. */
export const SENT_KEPT = 200;

/**
 * What the text of one entry shows: the notes waiting, the passage of a new note being
 * written on it, and the notes already sent. A new note on the whole entry is written
 * under it, not in the text, so it has no mark until it is saved.
 */
export function marksOn(
  entryKey: string,
  notes: readonly Note[],
  sent: readonly Note[],
  draft: { entryKey: string; noteId: string | null; quote: string; fragment: boolean; at?: number } | null,
): NoteMark[] {
  const marks: NoteMark[] = notesOn(notes, entryKey).map((note) => mark(note, "pending"));
  if (draft && draft.entryKey === entryKey && draft.noteId === null && draft.fragment) {
    marks.push({ id: DRAFT_MARK, state: "draft", quote: draft.quote, fragment: true, at: draft.at, note: null });
  }
  for (const note of notesOn(sent, entryKey)) marks.push(mark(note, "sent"));
  return marks;
}

function mark(note: Note, state: NoteMark["state"]): NoteMark {
  return { id: note.id, state, quote: note.quote, fragment: note.fragment, at: note.at, note };
}

/** The sent notes with `notes` added, the oldest let go past `SENT_KEPT`. */
export function keepSent(sent: readonly Note[], notes: readonly Note[]): readonly Note[] {
  if (notes.length === 0) return sent;
  const all = [...sent, ...notes];
  return all.length > SENT_KEPT ? all.slice(all.length - SENT_KEPT) : all;
}
