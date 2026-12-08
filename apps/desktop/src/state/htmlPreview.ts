/**
 * The frame's sandbox. Without `allow-scripts` nothing in the page ever runs, and without
 * `allow-forms`, `allow-popups` or `allow-top-navigation` it cannot submit, open windows
 * or leave the app. `allow-same-origin` only lets the app read the page's height and stop
 * its links: with no scripts of its own, the page cannot use that origin.
 */
export const PREVIEW_SANDBOX = "allow-same-origin";

/**
 * Narrower than the app's policy the frame inherits: the page gets its inline styles and
 * `data:` pictures and fonts, nothing from the app or the network.
 */
const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:";

const DOCTYPE = /^\s*<!doctype[^>]*>/i;

/** The page as the frame gets it: under its own policy, in standards mode. */
export function previewDocument(html: string): string {
  const policy = `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">`;
  const doctype = DOCTYPE.exec(html);
  // A policy before the doctype would put the page in quirks mode.
  if (doctype) return doctype[0] + policy + html.slice(doctype[0].length);
  return `<!doctype html>${policy}${html}`;
}

export type PreviewWidth = "fit" | "mobile" | "tablet" | "desktop";

export const PREVIEW_WIDTHS: { id: PreviewWidth; label: string; px: number | null }[] = [
  { id: "fit", label: "Fit", px: null },
  { id: "mobile", label: "Mobile", px: 375 },
  { id: "tablet", label: "Tablet", px: 768 },
  { id: "desktop", label: "Desktop", px: 1280 },
];

/** A page wider than the column is shrunk to fit it rather than cut. */
export function previewScale(pagePx: number | null, columnPx: number): number {
  if (pagePx === null || columnPx <= 0 || pagePx <= columnPx) return 1;
  return columnPx / pagePx;
}

function languageNames(className: unknown): string[] {
  return Array.isArray(className) ? className.map(String) : String(className ?? "").split(" ");
}

export function isHtmlBlock(className: unknown): boolean {
  return languageNames(className).includes("language-html");
}

/**
 * How an ```html block opens. Any can be switched; a whole page (or one marked
 * ```html preview) opens drawn, a snippet as code: a fragment of markup in an
 * explanation is there to be read, and alone it draws as little.
 */
export function htmlBlockOpensAsPreview(source: string, meta: unknown): boolean {
  if (typeof meta === "string" && meta.split(/\s+/).includes("preview")) return true;
  return /^\s*(<!--[\s\S]*?-->\s*)*<(!doctype\s+html|html[\s>])/i.test(source);
}
