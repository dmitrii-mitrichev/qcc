import { ExternalLinkIcon, CopyIcon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";

import { copyText } from "../../util/clipboard";
import { useUi } from "../registry";
import { useFileScope } from "./FileLinks";
import { openExternal } from "./openExternal";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";

/**
 * A web address in a text. In a thread it goes where a `ui.linkTarget` takes it, else to the
 * system browser; its right-click menu has the other ways.
 */
export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  const scope = useFileScope();
  const targets = useUi((snapshot) => snapshot.linkTargets);
  const open = () => {
    const target = scope && targets.find((each) => each.takes(href));
    if (target) target.open(scope.threadId, href);
    else openExternal(href);
  };
  const link = {
    href,
    title: href,
    onClick: (event: MouseEvent) => {
      event.preventDefault();
      open();
    },
  };
  if (!scope || targets.length === 0) return <a {...link}>{children}</a>;
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<a {...link} />}>{children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-52">
        {targets.map((target) => (
          <ContextMenuItem key={target.id} onClick={() => target.open(scope.threadId, href)}>
            {target.icon && <target.icon />}
            {target.title}
          </ContextMenuItem>
        ))}
        <ContextMenuItem onClick={() => openExternal(href)}>
          <ExternalLinkIcon /> Open in the system browser
        </ContextMenuItem>
        <ContextMenuItem onClick={() => void copyText(href)}>
          <CopyIcon /> Copy the address
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
