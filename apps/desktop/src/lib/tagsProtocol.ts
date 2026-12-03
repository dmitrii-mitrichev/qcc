// Kept apart from `tags.ts` so the window has these types without loading tree-sitter.

/** Lines count from 1, columns are UTF-16 offsets. */
export type Tag = {
  name: string;
  /** The query's kind (`function`, `struct`, …), refined where the node says more. */
  kind: string;
  /** Where its name stands (one line). */
  line: number;
  start: number;
  end: number;
  /** The lines the whole definition spans, body included. */
  first: number;
  last: number;
  /** A method in a class is 1 deep. */
  depth: number;
  /** Shown when its name alone says too little (an `impl` block). */
  label?: string;
};

/** Hold others in an outline but are not definitions of their name to go to. */
export const CONTAINER_ONLY = new Set(["impl"]);

/** `grammar` as returned by `grammarOf`. */
export type TagsAsk = { id: number; grammar: string; text: string };

/** `tags` is null when the text could not be parsed. */
export type TagsAnswer = { id: number; tags: Tag[] | null };
