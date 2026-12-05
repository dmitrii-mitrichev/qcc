import { useLayoutEffect, useState } from "react";

import { flexItems, rowEnd } from "../../util/flexRow";

/**
 * Marks with `data-cut` each chip of the row that does not wholly fit in it, so the row can hide
 * the chip rather than show it cut in the middle. Only the mark changes, never a size, so the
 * observers settle. Returns the ref for the row, which may come and go with its chips.
 */
export function useWholeChips(): (row: HTMLElement | null) => void {
  const [element, setElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!element) return;
    const check = () => {
      const end = rowEnd(element);
      for (const item of flexItems(element)) item.toggleAttribute("data-cut", item.getBoundingClientRect().right > end + 0.5);
    };
    const resizes = new ResizeObserver(check);
    const watch = () => {
      resizes.disconnect();
      resizes.observe(element);
      for (const item of flexItems(element)) resizes.observe(item);
    };
    watch();
    const changes = new MutationObserver(() => {
      watch();
      check();
    });
    changes.observe(element, { childList: true, subtree: true });
    return () => {
      resizes.disconnect();
      changes.disconnect();
    };
  }, [element]);
  return setElement;
}
