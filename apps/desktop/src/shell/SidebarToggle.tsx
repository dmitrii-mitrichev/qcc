import { PanelLeftIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";

import { store } from "../state/store";
import { useUi } from "../ui/registry";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** The expanded sidebar and the rail each draw their own button; the focus passes between them. */
let handedFocus = false;

export function SidebarToggle({ expanded }: { expanded: boolean }) {
  const shortcut = useUi((snapshot) => snapshot.commands.find((command) => command.id === "view.sidebar")?.shortcut);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = button.current;
    if (handedFocus) element?.focus();
    return () => {
      if (document.activeElement !== element) return;
      handedFocus = true;
      // The other button mounts in this same commit, or none does.
      queueMicrotask(() => (handedFocus = false));
    };
  }, []);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            ref={button}
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground hover:bg-card hover:text-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-card aria-expanded:hover:text-foreground"
            aria-label="Thread list"
            aria-expanded={expanded}
            onClick={store().toggleSidebar}
          />
        }
      >
        <PanelLeftIcon />
      </TooltipTrigger>
      <TooltipContent side={expanded ? "bottom" : "right"}>
        {expanded ? "Hide" : "Show"} the thread list
        {shortcut && <Kbd>{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}
