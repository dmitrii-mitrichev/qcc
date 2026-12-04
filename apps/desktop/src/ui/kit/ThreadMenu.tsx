import { Fragment, type ReactElement, type ReactNode } from "react";

import type { Thread } from "../../api/protocol.gen";
import { useUi, type ThreadMenuItem } from "../registry";
import { threadMenuEntries } from "./threadMenuEntries";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

/** Entries are contributed (`ui.threadMenuItem`); the shell only draws them. */
export function ThreadMenu(props: { thread: Thread; render: ReactElement; children: ReactNode }) {
  const { thread } = props;
  const all = useUi((snapshot) => snapshot.menu);
  const entries = threadMenuEntries(all.filter((item) => item.when?.(thread) ?? true));
  return (
    <ContextMenu>
      <ContextMenuTrigger render={props.render}>{props.children}</ContextMenuTrigger>
      {entries.length > 0 && (
        <ContextMenuContent className="min-w-52">
          {entries.map((entry, index) => (
            <Fragment key={entry.kind === "item" ? entry.item.id : `submenu:${entry.title}`}>
              {index > 0 && entries[index - 1]?.group !== entry.group && <ContextMenuSeparator />}
              {entry.kind === "item" ? (
                <Entry item={entry.item} thread={thread} />
              ) : (
                <ContextMenuSub>
                  <ContextMenuSubTrigger>{entry.title}</ContextMenuSubTrigger>
                  <ContextMenuSubContent>
                    {entry.items.map((item) => (
                      <Entry key={item.id} item={item} thread={thread} />
                    ))}
                  </ContextMenuSubContent>
                </ContextMenuSub>
              )}
            </Fragment>
          ))}
        </ContextMenuContent>
      )}
    </ContextMenu>
  );
}

function Entry({ item, thread }: { item: ThreadMenuItem; thread: Thread }) {
  return (
    <ContextMenuItem variant={item.destructive ? "destructive" : "default"} onClick={() => item.run(thread)}>
      {typeof item.title === "function" ? item.title(thread) : item.title}
    </ContextMenuItem>
  );
}
