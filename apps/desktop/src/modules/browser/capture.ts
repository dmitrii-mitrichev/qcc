// Pictures of a page at its own size, however small the panel draws it.

import { type Box, type Picture, browser, pageOf } from "../../api/browser";
import { dataUrl } from "../../state/attachments";
import { PAGE } from "./keys";
import { type Still, drawnScale, setDrawing } from "./pages";

/** By thread: a picture waits for the one before it, as both change how the page is drawn. */
const last = new Map<string, Promise<unknown>>();

/** Of the page's viewport, or of a part of it. One out of view has to be awake. */
export function takePicture(thread: string, box?: Box): Promise<Picture> {
  const taken = (last.get(thread) ?? Promise.resolve()).then(() => take(thread, box));
  last.set(thread, taken.catch(() => {}));
  return taken;
}

/**
 * Chromium keeps a scaled page only as sharp as it is on the screen. For the picture it is drawn in
 * full, which makes small text on the screen twitch: a still of the window lies over it meanwhile.
 */
async function take(thread: string, box?: Box): Promise<Picture> {
  const page = pageOf(thread);
  if (drawnScale(thread) === 1) {
    await page.drawn();
    return page.capture(box);
  }
  const still = await stillOf(thread).catch(() => null);
  try {
    if (still) {
      setDrawing(thread, { still, full: false });
      await framesDrawn();
    }
    setDrawing(thread, { still, full: true });
    await framesDrawn();
    await page.drawn();
    return await page.capture(box);
  } finally {
    setDrawing(thread, { still, full: false });
    await framesDrawn();
    await page.drawn().catch(() => {});
    setDrawing(thread, null);
  }
}

/** Cut along the screen's pixels, so that it is drawn as it was taken. */
async function stillOf(thread: string): Promise<Still | null> {
  const frame = document.querySelector(`[${PAGE}="${CSS.escape(thread)}"]`)?.closest("[data-slot=page-frame]");
  if (!frame) return null;
  const ratio = window.devicePixelRatio;
  const { left, top, right, bottom } = frame.getBoundingClientRect();
  const x = Math.max(0, Math.floor(left * ratio));
  const y = Math.max(0, Math.floor(top * ratio));
  const part = { x, y, width: Math.ceil(right * ratio) - x, height: Math.ceil(bottom * ratio) - y };
  const { mime, data, width, height } = await browser.still(part);
  const url = dataUrl(mime, data);
  const image = new Image();
  image.src = url;
  await image.decode();
  return { url, left: x / ratio - left, top: y / ratio - top, width: width / ratio, height: height / ratio };
}

const FRAMES_MS = 300;

/** What was changed is drawn. A window out of sight draws nothing, so not for ever. */
export function framesDrawn(): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, FRAMES_MS);
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  });
}
