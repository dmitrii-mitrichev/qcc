export function quoteMarkdown(selection: string): string {
  const lines = selection
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd());
  // Blank lines at the edges of a selection are where the drag happened to start or
  // end, not part of what is quoted.
  while (lines.length > 0 && lines[0] === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((line) => (line === "" ? ">" : `> ${line}`)).join("\n");
}

/**
 * The quote goes a blank line apart from what was typed, with a blank line after it for the caret.
 * A whitespace-only selection leaves the text as it was.
 */
export function appendQuote(current: string, selection: string): string {
  const quote = quoteMarkdown(selection);
  if (quote === "") return current;
  const before = current.trimEnd();
  return `${before === "" ? "" : `${before}\n\n`}${quote}\n\n`;
}
