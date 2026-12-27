// The elements with the pages. They live here, in a layer of the window that is always drawn, as
// an element moved to another parent would load its page anew. The one to be seen is put where
// the browser's block is by CSS anchor positioning, so it moves with it in the same frame.

import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";

import { browser } from "../../api/browser";
import { type Fitted, type Room, UNSEEN_ROOM, fitPage, pageId, pageRef, pageTransform } from "../../state/browser";
import { useApp } from "../../state/store";
import { AgentPlate, AgentSheet } from "./AgentOverlay";
import { isAgentPressing } from "./agent";
import { PAGE_ANCHOR } from "./BrowserPanel";
import { ErrorList } from "./ErrorList";
import { FindBar } from "./FindBar";
import { PAGE, useBrowserKeys } from "./keys";
import { type LoadedPage, type Still, agentOf, bindPage, hasView, shownSize, toolsOf, usePages } from "./pages";
import { Picker } from "./Picker";
import { cn } from "@/lib/utils";

type WebviewElement = HTMLElement & { getWebContentsId(): number };

/**
 * Out of view a page stays in the window and keeps its size, so it is neither loaded again nor
 * laid out anew, but Chromium stops drawing it: it costs no frames, and a picture of it cannot be
 * taken either.
 */
const HIDDEN: CSSProperties = { visibility: "hidden", left: 0, top: 0, width: "100%", height: "100%" };

/**
 * Out of view while an agent works with it: one pixel of it is enough for Chromium to go on
 * drawing the whole page, if it is scaled down with `full` detail. At its own size it would be cut
 * where the window ends (see researches/in-app-browser.md).
 */
const AWAKE: CSSProperties = { left: 0, top: 0, width: 1, height: 1, zIndex: -1, opacity: 0.01 };
const AWAKE_SCALE = 0.3;

const ANCHORED = {
  positionAnchor: PAGE_ANCHOR,
  left: "anchor(left)",
  top: "anchor(top)",
  width: "anchor-size(width)",
  height: "anchor-size(height)",
} as CSSProperties;

export function PageLayer() {
  const loaded = usePages((state) => state.loaded);
  return loaded.flatMap((page) => (page.apart ? [] : [<PageFrame key={page.key} page={page} />]));
}

function PageFrame({ page }: { page: LoadedPage }) {
  const { id } = page;
  const { thread } = pageRef(id);
  const place = usePages((state) => (state.place?.id === id ? state.place : null));
  const status = usePages((state) => state.pages[id]);
  const tools = usePages((state) => toolsOf(state, id));
  const expanded = useApp((state) => state.expanded[thread] ?? false);
  const size = usePages((state) => shownSize(state, id, expanded));
  const drawing = usePages((state) => state.drawing[id]);
  const keys = useBrowserKeys(id);
  const agent = usePages((state) => agentOf(state, id));
  const awake = usePages((state) => state.awake.has(id));
  const [touched, setTouched] = useState(0);
  const last = useRef<Room | null>(null);
  if (place) last.current = place.room;
  const shown = place !== null && hasView(status);
  const unseen = awake && !shown;
  const own = fitPage(size, last.current ?? UNSEEN_ROOM);
  const fitted = unseen ? { ...own, left: 0, top: 0, scale: AWAKE_SCALE } : own;
  const full = unseen || (drawing?.full ?? false);
  return (
    <div
      data-slot="page-frame"
      className={cn("fixed z-25 overflow-hidden bg-background", !shown && "pointer-events-none")}
      style={shown ? ANCHORED : unseen ? AWAKE : HIDDEN}
      inert={!shown}
      onKeyDown={keys}
    >
      {/* On its own: the frame's `overflow` would flatten what `preserve-3d` keeps. */}
      <div className="absolute inset-0" style={{ transformStyle: full ? "preserve-3d" : undefined }}>
        <Webview page={page} fitted={fitted} full={full} />
      </div>
      {shown && status && (
        <>
          {agent && <AgentSheet agent={agent} fitted={fitted} onTouch={() => setTouched((times) => times + 1)} />}
          {tools.picking && <Picker id={id} fitted={fitted} room={place.room} url={status.url} />}
          {tools.finding && <FindBar id={id} found={status.found} />}
          {tools.errors && <ErrorList id={id} page={status} />}
          {agent && <AgentPlate thread={thread} id={id} agent={agent} touched={touched} />}
        </>
      )}
      {drawing?.still && <StillPicture still={drawing.still} />}
    </div>
  );
}

function StillPicture({ still }: { still: Still }) {
  const { url, ...box } = still;
  return <img src={url} alt="" className="pointer-events-none absolute max-w-none" style={box} />;
}

function Webview({ page, fitted, full }: { page: LoadedPage; fitted: Fitted; full: boolean }) {
  const element = useRef<WebviewElement | null>(null);
  const { id } = page;

  // In the same step as the element goes: without its page it has no id to give, and throws.
  useLayoutEffect(() => {
    const webview = element.current!;
    // At `did-attach` it has none yet. This comes at once, as the page begins blank whatever its server does.
    const bind = () => void bindPage(page, webview.getWebContentsId());
    // A click in the page does not reach this document, where menus wait for one to close.
    const focused = () => {
      if (isAgentPressing(id)) return;
      webview.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    };
    webview.addEventListener("dom-ready", bind);
    webview.addEventListener("focus", focused);
    return () => {
      webview.removeEventListener("dom-ready", bind);
      webview.removeEventListener("focus", focused);
    };
  }, [page]);

  // The window's own keys, given up by the page, act as if they were pressed on its element.
  useEffect(
    () =>
      browser.onKey((pressed) => {
        if (pageId(pressed) !== id) return;
        const { type, key, code, control, meta, shift, alt, repeat } = pressed;
        element.current?.dispatchEvent(
          new KeyboardEvent(type === "keyUp" ? "keyup" : "keydown", {
            key, code, ctrlKey: control, metaKey: meta, shiftKey: shift, altKey: alt, repeat, bubbles: true, cancelable: true,
          }),
        );
      }),
    [id],
  );

  const { width, height, scale, left, top, framed } = fitted;
  return (
    <webview
      ref={(node: HTMLElement | null) => {
        element.current = node as WebviewElement | null;
      }}
      {...{ [PAGE]: id }}
      partition={page.partition}
      src="about:blank"
      // So that the app hears of them; it decides about each (`electron/openings.cts`).
      allowpopups={"true" as unknown as boolean}
      className="absolute flex bg-white"
      style={{
        width,
        height,
        left,
        top,
        transformOrigin: "0 0",
        transform: pageTransform(scale, full),
        borderRadius: framed ? 12 / scale : undefined,
        overflow: "hidden",
      }}
    />
  );
}
