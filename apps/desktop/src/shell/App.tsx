import { ArrowLeftIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { DaemonState } from "../api/api";
import { useMediaQuery } from "../hooks/use-media-query";
import { NARROW } from "../state/layout";
import { store, useApp } from "../state/store";
import { useSlot } from "../ui/blocks";
import { matchesShortcut, ui, useUi } from "../ui/registry";
import { isAppBlock } from "../ui/views";
import { CommandPalette } from "./CommandPalette";
import { Sidebar } from "./Sidebar";
import { ThreadView } from "./ThreadView";
import { Button } from "@/components/ui/button";

const PALETTE_SHORTCUT = "Ctrl+K";

function ConnectionBanner({ daemon }: { daemon: DaemonState }) {
  if (daemon.status === "connected") return null;
  return (
    <div className={`banner ${daemon.status}`} role="status">
      {daemon.status === "connecting" ? (
        <>Connecting to qccd…</>
      ) : (
        <>
          <strong>Not connected to qccd.</strong> {daemon.error}. Retrying…
        </>
      )}
    </div>
  );
}

export function App() {
  const daemon = useApp((state) => state.daemon);
  const selected = useApp((state) => state.selected);
  const error = useApp((state) => state.error);
  const notice = useApp((state) => state.notice);
  const commands = useUi((snapshot) => snapshot.commands);
  const Dialog = useUi((snapshot) => snapshot.dialog);
  const narrowBar = useUi((snapshot) => snapshot.narrowBar);
  const views = useSlot("views");
  const foot = useSlot("views.foot");
  const blocks = useUi((snapshot) => snapshot.blocks);
  const viewId = useApp((state) => state.view);
  // A screen opened by name (a command, a link) shows even when the user moved its block
  // out of the screens' list; only blocks that need nothing can fill the window.
  const View = (blocks.filter(isAppBlock).find((block) => block.id === viewId) ?? views.find(isAppBlock) ?? foot.find(isAppBlock))?.render;
  const [palette, setPalette] = useState(false);
  const sidebarWidth = useApp((state) => state.sidebarWidth);
  const narrow = useMediaQuery(NARROW);
  const listShown = useListShown(selected === null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (matchesShortcut(event, PALETTE_SHORTCUT)) {
        event.preventDefault();
        setPalette(true);
        return;
      }
      const command = commands.find((candidate) => candidate.shortcut && matchesShortcut(event, candidate.shortcut));
      if (!command) return;
      event.preventDefault();
      if (command.enabled?.() ?? true) command.run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commands]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(store().dismissNotice, 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  const content = selected ? (
    <ThreadView key={selected} threadId={selected} />
  ) : View ? (
    <View />
  ) : (
    <div className="empty">Pick a thread on the left.</div>
  );

  return (
    <div className="app" style={{ gridTemplateColumns: narrow ? "minmax(0, 1fr)" : `${sidebarWidth}px minmax(0, 1fr)` }}>
      {narrow ? (
        // One column on a phone: the list, or what was opened from it with a way back. Fields
        // smaller than 16px make mobile Safari zoom in on focus.
        <main className="main [&_input]:text-base [&_textarea]:text-base">
          <ConnectionBanner daemon={daemon} />
          {narrowBar.map((item) => (
            <item.render key={item.id} />
          ))}
          {listShown.shown ? (
            <div className="flex min-h-0 flex-1 flex-col *:flex-1 *:border-r-0">
              <Sidebar />
            </div>
          ) : (
            <>
              <div className="flex items-center border-b px-1 py-1">
                <Button variant="ghost" size="sm" onClick={listShown.show}>
                  <ArrowLeftIcon /> Threads
                </Button>
              </div>
              {content}
            </>
          )}
        </main>
      ) : (
        <>
          <Sidebar />
          <main className="main">
            <ConnectionBanner daemon={daemon} />
            {content}
          </main>
        </>
      )}
      {Dialog && <Dialog close={ui.closeDialog} />}
      {palette && <CommandPalette commands={commands} close={() => setPalette(false)} />}
      {notice && !error && (
        <div className="toast notice" role="status">
          <span>{notice}</span>
          <Button variant="outline" size="sm" onClick={store().dismissNotice}>
            Dismiss
          </Button>
        </div>
      )}
      {error && (
        <div className="toast" role="alert">
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={store().dismissError}>
            Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * On a narrow screen: whether the thread list fills it. Going anywhere (a thread, a
 * screen, back and forward) shows where it went; the back button shows the list again.
 */
function useListShown(initially: boolean): { shown: boolean; show: () => void } {
  const visits = useApp((state) => state.visits);
  const [shown, setShown] = useState(initially);
  const seen = useRef(visits);
  useEffect(() => {
    if (seen.current === visits) return;
    seen.current = visits;
    setShown(false);
  }, [visits]);
  return { shown, show: () => setShown(true) };
}
