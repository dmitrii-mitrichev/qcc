// The in-app browser as the window keeps it: one page per thread, how large it is drawn, which
// pages stay loaded, and what the address field makes of what was typed.

import { EACH_PROJECT, isLoopbackHost, toAddress } from "../../electron/shared.mjs";
import type { BrowserProfiles, ColorScheme, LinkRule } from "../../electron/bridge.cjs";
import type { Thread } from "../api/protocol.gen";
import type { ThreadOutputs } from "./liveOutput";
import { folderOf, rootOf } from "./selectors";
import type { Timeline } from "./timeline";

export { EACH_PROJECT, toAddress };
export { chosenProfile, cookieJar } from "../../electron/shared.mjs";

/** Until the main process has said what there is. */
export const NO_PROFILES: BrowserProfiles = {
  named: [],
  default: EACH_PROJECT,
  projects: {},
  threads: {},
  agents: true,
  links: "local",
  size: "desktop",
};

/** `fit`: as wide as there is room. The others have a width of their own and are scaled down to it. */
export type PageSize = "fit" | "desktop" | "tablet" | "phone";

export const PAGE_SIZES: readonly { id: PageSize; title: string; width: number | null }[] = [
  { id: "fit", title: "Fit", width: null },
  { id: "desktop", title: "Desktop", width: 1280 },
  { id: "tablet", title: "Tablet", width: 768 },
  { id: "phone", title: "Phone", width: 390 },
];

/** What a restart brings back. */
export type SavedPage = {
  url: string;
  /** Null until one is chosen: the size the settings name. */
  chosenSize: PageSize | null;
  /** The size while the page fills the thread's view. */
  expandedSize: PageSize;
  scheme: ColorScheme;
};

export type SavedPages = Readonly<Record<string, SavedPage>>;

export const NEW_PAGE: SavedPage = { url: "", chosenSize: null, expandedSize: "fit", scheme: "system" };

const isSize = (value: unknown): value is PageSize => PAGE_SIZES.some((size) => size.id === value);

/** Anything malformed is left out rather than trusted. */
export function parsePages(value: unknown): SavedPages {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const pages: Record<string, SavedPage> = {};
  for (const [thread, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const { url, chosenSize, size, expandedSize, scheme } = entry as Record<string, unknown>;
    // Kept as `size` before it could be set for all: then `desktop` was what nobody had chosen.
    const chosen = chosenSize === undefined && size !== "desktop" ? size : chosenSize;
    pages[thread] = {
      url: typeof url === "string" && toAddress(url) === url ? url : "",
      chosenSize: isSize(chosen) ? chosen : null,
      expandedSize: isSize(expandedSize) ? expandedSize : NEW_PAGE.expandedSize,
      scheme: scheme === "light" || scheme === "dark" ? scheme : "system",
    };
  }
  return pages;
}

export function isLoopback(url: string): boolean {
  return /^https?:\/\//i.test(url) && URL.canParse(url) && isLoopbackHost(new URL(url).hostname);
}

/** Whether a click on a link of a thread opens it beside the thread. */
export function opensBeside(url: string, rule: LinkRule): boolean {
  return rule === "all" ? /^https?:\/\//i.test(url) && URL.canParse(url) : rule === "local" && isLoopback(url);
}

/** As the address field shows it while nobody types there. */
export function shortAddress(url: string): string {
  if (url === "about:blank") return "";
  return url.replace(/^https?:\/\//i, "").replace(/^([^/?#]+)\/$/, "$1");
}

/** A site by its host, with the scheme where it is not encrypted: `gitlab.com`, `http://192.168.1.5`. */
export function siteName(site: string): string {
  return site.replace(/^https:\/\//, "");
}

/** `localhost:5173`. */
export function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host : url;
}

/** Without a profile of its own, a page shares cookies with the threads one sees together in the sidebar, and no others. */
export function projectKey(thread: Thread, threads: Readonly<Record<string, Thread>>): string {
  const root = rootOf(thread, threads);
  return root.project ?? `folder:${folderOf(root)}`;
}

export type Room = { width: number; height: number };

/** For a page that was never shown. */
export const UNSEEN_ROOM: Room = { width: 720, height: 800 };

/** Where a page stands in the room it has: its own size, how much it is scaled, and its corner. */
export type Fitted = { width: number; height: number; scale: number; left: number; top: number; framed: boolean };

const FRAME = 12;

export function fitPage(size: PageSize, room: Room): Fitted {
  const own = PAGE_SIZES.find((each) => each.id === size)?.width ?? null;
  const whole = { width: Math.max(1, room.width), height: Math.max(1, room.height) };
  if (own === null) return { ...whole, scale: 1, left: 0, top: 0, framed: false };
  // A device smaller than a desktop stands in the room rather than filling it.
  const framed = size === "tablet" || size === "phone";
  const margin = framed ? Math.min(FRAME, whole.width / 8) : 0;
  const scale = Math.min(1, (whole.width - 2 * margin) / own);
  return {
    width: own,
    height: Math.max(1, Math.floor((whole.height - 2 * margin) / scale)),
    scale,
    left: Math.max(margin, (whole.width - own * scale) / 2),
    top: margin,
    framed,
  };
}

/**
 * How the page is scaled. Chromium draws it only in as many pixels as the scale leaves. It reckons
 * that scale with the depth too, which `preserve-3d` keeps and the screen does not show: `full` looks
 * the same and is drawn in all the page's pixels.
 */
export function pageTransform(scale: number, full: boolean): string | undefined {
  if (scale === 1) return undefined;
  if (!full) return `scale(${scale})`;
  const depth = Math.sqrt(1 - scale * scale);
  return `matrix3d(${scale}, 0, ${depth}, 0, 0, ${scale}, ${depth}, 0, 0, 0, 1, 0, 0, 0, 0, 1)`;
}

/** `1280 · 62%`, `Fit · 100%`. */
export function sizeLabel(size: PageSize, scale: number): string {
  const { title, width } = PAGE_SIZES.find((each) => each.id === size)!;
  return `${width ?? title} · ${Math.round(scale * 100)}%`;
}

/** How many pages stay loaded out of view; each is a process of its own. */
export const KEPT_PAGES = 4;

/**
 * The threads whose pages stay loaded: the one shown, those shown last, and those agents are at
 * work on, however many. `recent` is newest first.
 */
export function keptPages(
  loaded: readonly string[],
  recent: readonly string[],
  used: ReadonlySet<string> = new Set(),
  limit = KEPT_PAGES,
): ReadonlySet<string> {
  const rank = (thread: string) => {
    const at = recent.indexOf(thread);
    return at === -1 ? recent.length : at;
  };
  // One more than are hidden: the page shown.
  const kept = [...loaded].sort((a, b) => rank(a) - rank(b)).slice(0, limit + 1);
  return new Set([...kept, ...loaded.filter((thread) => used.has(thread))]);
}

const MENTIONED = 5;
/** So that a long thread does not make an empty panel slow. */
const ENTRIES_READ = 400;
const ESCAPES = /\u001b\[[0-9;]*m/g;
const LOOPBACK_ADDRESS =
  /(?<![\w.@/-])(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.localhost)(?::\d{2,5})?(?:\/[^\s"'`<>)\]}|\\*]*)?/gi;

/** Addresses of this machine named in a text, in order. */
export function loopbackAddresses(text: string): string[] {
  const found: string[] = [];
  for (const [match] of text.replace(ESCAPES, "").matchAll(LOOPBACK_ADDRESS)) {
    const clean = match.replace(/[.,;:!?…]+$/, "");
    // A bare `localhost` in prose names no page.
    if (!/^https?:/i.test(clean) && !/:\d/.test(clean)) continue;
    // A server that listens everywhere is reached as localhost.
    const url = toAddress(clean.replace(/0\.0\.0\.0|\[::\]/, "localhost"));
    if (url) found.push(url);
  }
  return found;
}

/** The pages a thread spoke of, the latest first. */
export function mentionedPages(timeline: Timeline | undefined): string[] {
  const pages = new Set<string>();
  const entries = timeline?.entries ?? [];
  for (let index = entries.length - 1; index >= Math.max(0, entries.length - ENTRIES_READ); index--) {
    const entry = entries[index]!;
    let text = "";
    if (entry.kind === "user") text = entry.text;
    else if (entry.kind === "item" && entry.item.type === "agentMessage") text = entry.item.text;
    else if (entry.kind === "item" && entry.item.type === "command") text = (entry.item.output ?? "").slice(-20_000);
    for (const url of loopbackAddresses(text).reverse()) pages.add(url);
    if (pages.size >= MENTIONED) break;
  }
  return [...pages].slice(0, MENTIONED);
}

/** Pages of this machine that commands running now say they serve. */
export function servedPages(outputs: ThreadOutputs | undefined): string[] {
  const texts = Object.values(outputs ?? {}).map(({ text }) => text.slice(-20_000));
  return [...new Set(texts.flatMap(loopbackAddresses))].slice(0, MENTIONED);
}

export type Rect = { left: number; top: number; width: number; height: number };

const GAP = 8;

/** Beside `target` and inside the room: under it, else over it, else at the bottom. */
export function placeNote(target: Rect, note: Room, room: Room): { left: number; top: number } {
  const under = target.top + target.height + GAP;
  const over = target.top - GAP - note.height;
  const last = room.height - note.height - GAP;
  const top = under <= last ? under : over >= GAP ? over : last;
  const left = Math.min(target.left + target.width - note.width, room.width - note.width - GAP);
  return { left: Math.max(GAP, left), top: Math.max(GAP, top) };
}
