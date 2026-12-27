import { useMemo } from "react";

import { useApp } from "../state/store";
import { useSlot } from "../ui/blocks";
import { isAppBlock } from "../ui/views";

/** The screens the sidebar has buttons for, and which of them is shown. */
export function useScreens() {
  const topSlot = useSlot("views");
  const footSlot = useSlot("views.foot");
  const top = useMemo(() => topSlot.filter(isAppBlock), [topSlot]);
  const bottom = useMemo(() => footSlot.filter(isAppBlock), [footSlot]);
  const viewId = useApp((state) => state.view) ?? (top[0] ?? bottom[0])?.id;
  // A view is current only while no thread covers it.
  const current = useApp((state) => state.selected) === null ? viewId : undefined;
  return { top, bottom, current };
}
