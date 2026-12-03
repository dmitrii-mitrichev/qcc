export type Preview = {
  text: string;
  lines: number;
  clipped: boolean;
};

/**
 * `chars` keeps one very long line from wrapping into a wall. An output only a little longer than
 * the limits is shown whole: a button revealing two more lines is not worth its place.
 */
export function previewText(text: string, limits: { lines: number; chars: number }): Preview {
  const whole = text.endsWith("\n") ? text.slice(0, -1) : text;
  const all = whole.split("\n");
  const total = all.length;
  if (total <= limits.lines + Math.ceil(limits.lines / 4) && whole.length <= limits.chars * 1.25) {
    return { text, lines: total, clipped: false };
  }
  const kept: string[] = [];
  let budget = limits.chars;
  for (const line of all) {
    if (kept.length === limits.lines || budget <= 0) break;
    kept.push(line.length > budget ? line.slice(0, budget) : line);
    budget -= line.length + 1;
  }
  return { text: kept.join("\n"), lines: total, clipped: true };
}
