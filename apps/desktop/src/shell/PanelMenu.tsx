import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { openTabId, tabsOf } from "../state/openTabs";
import { pressedLetter } from "../state/panelMenu";
import { store, useApp } from "../state/store";
import { showThreadBlock } from "../ui/blocks";
import type { Offered, Panel } from "../ui/panel";
import { type ThreadContext, useUi } from "../ui/registry";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";

/** What the side panel can open, each with its letter, and the tabs closed lately. */
export function PanelMenu({ context, panel }: { context: ThreadContext; panel: Panel }) {
  const [open, setOpen] = useState(false);
  const threadId = context.thread.id;
  const kinds = useUi((snapshot) => snapshot.tabKinds);
  const lately = useApp((state) => tabsOf(state.threadTabs, threadId).closed);
  const listed = new Set(panel.offered.map(({ block }) => tabIdOf(block)));
  const closed = lately.flatMap((tab) => {
    const kind = kinds.get(tab.kind);
    return kind && !listed.has(openTabId(tab.kind, tab.key)) ? [{ tab, kind }] : [];
  });
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="flex-none" title="Open in the side panel" aria-label="Open in the side panel" />}>
        <PlusIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-64"
        onKeyDownCapture={(event) => {
          const letter = pressedLetter(event.nativeEvent);
          if (letter === null) return;
          // The menu would look for an entry that begins with it.
          event.preventDefault();
          event.stopPropagation();
          const asked = panel.offered.find((entry) => entry.letter === letter);
          if (!asked) return;
          setOpen(false);
          showThreadBlock(asked.block.id, threadId);
        }}
      >
        {panel.offered.map((entry) => (
          <DropdownMenuItem key={entry.block.id} title={entry.block.hint} onClick={() => showThreadBlock(entry.block.id, threadId)}>
            {entry.block.icon && <entry.block.icon className="text-muted-foreground" />}
            <span className="min-w-0 flex-1 truncate">{entry.title}</span>
            <Brief entry={entry} context={context} />
            {entry.letter && <Kbd>{entry.letter}</Kbd>}
          </DropdownMenuItem>
        ))}
        {closed.length > 0 && (
          <DropdownMenuGroup>
            {panel.offered.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel>Closed lately</DropdownMenuLabel>
            {closed.map(({ tab, kind }) => (
              <DropdownMenuItem
                key={openTabId(tab.kind, tab.key)}
                title={kind.hint?.(tab.params)}
                onClick={() => store().openTab(threadId, tab)}
              >
                {kind.icon && <kind.icon className="text-muted-foreground" />}
                <span className="min-w-0 truncate">{kind.title(tab.params)}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function tabIdOf(block: Offered["block"]): string | null {
  const tab = block.scope === "thread" ? block.menu?.tab : undefined;
  return tab ? openTabId(tab.kind, tab.key) : null;
}

function Brief({ entry: { block }, context }: { entry: Offered; context: ThreadContext }) {
  const useBrief = block.scope === "thread" ? block.menu?.useBrief : undefined;
  return useBrief ? <BriefText useBrief={useBrief} context={context} /> : null;
}

function BriefText({ useBrief, context }: { useBrief: (context: ThreadContext) => string | null; context: ThreadContext }) {
  const brief = useBrief(context);
  return brief && <span className="flex-none text-xs text-muted-foreground tabular-nums">{brief}</span>;
}
