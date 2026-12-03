/** Style carries both the light and the dark color. */
export type Token = [content: string, style: Record<string, string> | undefined];

export type HighlightAsk =
  | { type: "highlight"; id: number; lang: string; text: string }
  | { type: "cancel"; id: number };

/** Lines from `from` on of request `id`; `done` with its last lines. */
export type HighlightAnswer = { id: number; from: number; lines: Token[][]; done: boolean };
