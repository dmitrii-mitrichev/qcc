import { type ReactNode, useEffect, useRef } from "react";

import { Tabs, TabsList } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

/**
 * A line of tabs that scrolls sideways, by the wheel too, and keeps the one shown in sight: beside
 * what is marked `data-strip-pinned`, which does not scroll away.
 */
export function TabStrip(props: {
  active: string | null;
  count: number;
  show: (id: string) => void;
  className?: string;
  /** Classes of the list itself. */
  list?: string;
  label?: string;
  children: ReactNode;
}) {
  const { active, count, show, className, list: listClass, label, children } = props;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const line = list.current;
    if (active === null || !line) return;
    line.style.scrollPaddingLeft = `${line.querySelector<HTMLElement>("[data-strip-pinned]")?.offsetWidth ?? 0}px`;
    const element = line.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(active)}"]`);
    element?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, count]);
  return (
    <Tabs value={active} onValueChange={(value) => show(String(value))} className={className}>
      {/* No scrollbar, which would cross the tabs. */}
      <TabsList
        ref={list}
        variant="line"
        aria-label={label}
        className={cn("justify-start! overflow-x-auto overflow-y-hidden [scrollbar-width:none]", listClass)}
        onWheel={(event) => {
          if (event.deltaY !== 0 && event.currentTarget.scrollWidth > event.currentTarget.clientWidth) {
            event.currentTarget.scrollLeft += event.deltaY;
          }
        }}
      >
        {children}
      </TabsList>
    </Tabs>
  );
}
