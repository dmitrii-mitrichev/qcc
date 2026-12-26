// The elements with the pages. They live here, in a layer of the window that is always drawn, as
// an element moved to another parent would load its page anew. The one to be seen is put where
// the browser's block is by CSS anchor positioning, so it moves with it in the same frame.

import { type CSSProperties, useEffect, useRef } from "react";

import { browser } from "../../api/browser";
import type { Fitted } from "../../state/browser";
import { useApp } from "../../state/store";
import { PAGE_ANCHOR } from "./BrowserPanel";
import { ErrorList } from "./ErrorList";
import { FindBar } from "./FindBar";
import { PAGE, useBrowserKeys } from "./keys";
import { BROWSER_BLOCK, type LoadedPage, bindPage, fittedIn, hasView, shownSize, toolsOf, usePages } from "./pages";
import { Picker } from "./Picker";
import { cn } from "@/lib/utils";

type WebviewElement = HTMLElement & { getWebContentsId(): number };

/**
 * Out of view a page stays in the window and keeps its size, so it is neither loaded again nor
 * laid out anew, but Chromium stops drawing it: it costs no frames, and a picture of it cannot be
 * taken either. For that it would have to be drawn: `width: 1px; height: 1px` instead of the
 * hidden visibility is enough (see researches/in-app-browser.md).
 */
const HIDDEN: CSSProperties = { visibility: "hidden", left: 0, top: 0, width: "100%", height: "100%" };

const ANCHORED = {
  positionAnchor: PAGE_ANCHOR,
  left: "anchor(left)",
  top: "anchor(top)",
  width: "anchor-size(width)",
  height: "anchor-size(height)",
} as CSSProperties;

export function PageLayer() {
  const loaded = usePages((state) => state.loaded);
  return loaded.map((page) => <PageFrame key={page.key} page={page} />);
}

function PageFrame({ page }: { page: LoadedPage }) {
  const { thread } = page;
  const place = usePages((state) => (state.place?.thread === thread ? state.place : null));
  const status = usePages((state) => state.pages[thread]);
  const tools = usePages((state) => toolsOf(state, thread));
  const expanded = useApp((state) => state.expanded[thread] === BROWSER_BLOCK);
  const size = usePages((state) => shownSize(state, thread, expanded));
  const keys = useBrowserKeys(thread);
  const last = useRef<Fitted | null>(null);
  if (place) last.current = fittedIn(place, size);
  const fitted = last.current ?? { width: 1280, height: 800, scale: 1, left: 0, top: 0, framed: false };
  const shown = place !== null && hasView(status);
  return (
    <div
      className={cn("fixed z-25 overflow-hidden bg-background", !shown && "pointer-events-none")}
      style={shown ? ANCHORED : HIDDEN}
      inert={!shown}
      onKeyDown={keys}
    >
      <Webview page={page} fitted={fitted} />
      {shown && status && (
        <>
          {tools.picking && <Picker thread={thread} fitted={fitted} room={place.room} url={status.url} />}
          {tools.finding && <FindBar thread={thread} found={status.found} />}
          {tools.errors && <ErrorList thread={thread} page={status} />}
        </>
      )}
    </div>
  );
}

function Webview({ page, fitted }: { page: LoadedPage; fitted: Fitted }) {
  const element = useRef<WebviewElement | null>(null);
  const { thread } = page;

  useEffect(() => {
    const webview = element.current!;
    // Not before the page is attached: the element has no id to give until then.
    const bind = () => void bindPage(page, webview.getWebContentsId());
    // A click in the page does not reach this document, where menus wait for one to close.
    const focused = () => webview.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    webview.addEventListener("did-attach", bind);
    webview.addEventListener("dom-ready", bind);
    webview.addEventListener("focus", focused);
    return () => {
      webview.removeEventListener("did-attach", bind);
      webview.removeEventListener("dom-ready", bind);
      webview.removeEventListener("focus", focused);
    };
  }, [page]);

  // The window's own keys, given up by the page, act as if they were pressed on its element.
  useEffect(
    () =>
      browser.onKey((pressed) => {
        if (pressed.thread !== thread) return;
        const { type, key, code, control, meta, shift, alt, repeat } = pressed;
        element.current?.dispatchEvent(
          new KeyboardEvent(type === "keyUp" ? "keyup" : "keydown", {
            key, code, ctrlKey: control, metaKey: meta, shiftKey: shift, altKey: alt, repeat, bubbles: true, cancelable: true,
          }),
        );
      }),
    [thread],
  );

  const { width, height, scale, left, top, framed } = fitted;
  return (
    <webview
      ref={(node: HTMLElement | null) => {
        element.current = node as WebviewElement | null;
      }}
      {...{ [PAGE]: thread }}
      partition={page.partition}
      src={page.first}
      // Only so that the app hears of them; it opens none (`electron/guests.cts`).
      allowpopups={"true" as unknown as boolean}
      className="absolute flex bg-white"
      style={{
        width,
        height,
        left,
        top,
        transformOrigin: "0 0",
        transform: scale === 1 ? undefined : `scale(${scale})`,
        borderRadius: framed ? 12 / scale : undefined,
        overflow: "hidden",
      }}
    />
  );
}
