// What a page may open besides itself: a tab, or a window that goes on speaking with it. No
// Electron here, so that the rules can be tested.

/**
 * `tab`: a page of its own, which knows nothing of the one it was opened from. `window`: its opener
 * keeps a handle to it and it one to its opener, as signing in with another site needs.
 *
 * Only a window can have that: the `<webview>` of a tab is made by the app, and Chromium ties a page
 * to its opener only when it makes the page itself. A plain `window.open(url)` cannot be told from a
 * link with `target=_blank`, so it is a tab, and the script gets null. A size, a name or an empty
 * page to be filled say that the opener means to go on with it.
 */
export function openingOf(asked: { url: string; frameName: string; features: string }): "tab" | "window" | null {
  const apart = /\b(noopener|noreferrer)\b/i.test(asked.features);
  const blank = asked.url === "" || asked.url === "about:blank";
  if (apart) return blank ? null : "tab";
  return blank || asked.frameName !== "" || asked.features !== "" ? "window" : "tab";
}

/** As long as Chromium itself takes a click for the cause of what a script does. */
const ACTIVE_MS = 5000;

/** Every press of a key or a button is good for one tab or window, so that a page cannot open them on its own. */
export class Activation {
  private until = -Infinity;

  input({ type, modifiers }: { type: string; modifiers?: readonly string[] }): void {
    const pressed = type === "mouseDown" || type === "touchStart" || type === "gestureTap" || ((type === "rawKeyDown" || type === "keyDown") && !modifiers?.some((each) => /^isautorepeat$/i.test(each)));
    if (pressed) this.allow();
    // Held down for long and let go: the click comes with that.
    else if (type === "mouseUp" && this.until > -Infinity) this.allow();
  }

  allow(): void {
    this.until = performance.now() + ACTIVE_MS;
  }

  take(): boolean {
    const active = performance.now() < this.until;
    this.until = -Infinity;
    return active;
  }
}

/** Windows of pages of one thread at a time. */
export const MAX_WINDOWS = 4;

/** What a page asks for, kept to what can be seen and closed. */
export function windowSize({ width, height }: { width?: number; height?: number }, room: { width: number; height: number }): { width: number; height: number } {
  const within = (asked: number | undefined, usual: number, least: number, most: number) =>
    Math.round(Math.max(Math.min(least, most), Math.min(Number.isFinite(asked) && asked! > 0 ? asked! : usual, most)));
  return { width: within(width, 520, 320, room.width), height: within(height, 680, 240, room.height) };
}
