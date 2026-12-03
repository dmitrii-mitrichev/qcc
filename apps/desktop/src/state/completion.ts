// The completion lists themselves come from modules (`UiRegistry.composerCompletion`).

export type CompletionToken = {
  trigger: string;
  start: number;
  end: number;
  query: string;
};

/** The token must start the text or follow whitespace, and hold no whitespace itself. */
export function completionToken(text: string, caret: number, triggers: readonly string[]): CompletionToken | null {
  if (caret < 0 || caret > text.length) return null;
  let start = caret;
  while (start > 0 && !/\s/.test(text.charAt(start - 1))) start--;
  if (start === caret) return null;
  const trigger = text.charAt(start);
  if (!triggers.includes(trigger)) return null;
  return { trigger, start, end: caret, query: text.slice(start + 1, caret) };
}

export function applyCompletion(text: string, token: CompletionToken, insert: string): { text: string; caret: number } {
  // A space already after the token is not doubled.
  const after = text.slice(token.end);
  const insertion = insert.endsWith(" ") && /^\s/.test(after) ? insert.slice(0, -1) : insert;
  const caret = token.start + insertion.length + (insertion === insert ? 0 : 1);
  return { text: text.slice(0, token.start) + insertion + after, caret };
}

export function mentionPath(path: string, dir: boolean): string {
  const written = dir ? `${path}/` : path;
  return /\s/.test(written) ? `@"${written}"` : `@${written}`;
}
