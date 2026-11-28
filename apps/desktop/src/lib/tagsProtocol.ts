// What the window and the tags worker say to each other, and what they say it in:
// tags. Apart from `tags.ts`, so the window has them without loading tree-sitter.

/** A definition in a file. Lines count from 1, columns are UTF-16 offsets. */
export type Tag = {
  name: string;
  /** `function`, `method`, `struct`, `class`, `constant`, … : the query's word, made finer where the node says more. */
  kind: string;
  /** Where its name stands: a span of one line. */
  line: number;
  start: number;
  end: number;
  /** The lines the whole definition spans, its body with it. */
  first: number;
  last: number;
  /** How many definitions it is inside of: a method in a class is 1 deep. */
  depth: number;
  /** What a list of symbols calls it when its name alone says too little (an `impl` block). */
  label?: string;
};

/** Kinds that hold others in an outline but are not definitions of their name to go to. */
export const CONTAINER_ONLY = new Set(["impl"]);

/** Parse `text` in grammar `grammar` (`grammarOf`) and answer with its tags. */
export type TagsAsk = { id: number; grammar: string; text: string };

/** The tags of the text asked for as `id`; null when it could not be parsed. */
export type TagsAnswer = { id: number; tags: Tag[] | null };
