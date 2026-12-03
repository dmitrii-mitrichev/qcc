// Opening or closing something in a scrolled list changes the height of what is
// around it. WebKit has no scroll anchoring, and a list that follows its end moves
// everything up as it grows, so what the reader clicked could leave the screen.

import { type ReactNode, createContext, useCallback, useContext, useLayoutEffect, useRef } from "react";

export type Place = {
  viewport: () => HTMLElement | null;
  /** Keep the view still, instead of following the end, until the reader scrolls. */
  pin: () => void;
};

const PlaceContext = createContext<Place | null>(null);

export function KeepInPlace(props: { place: Place; children: ReactNode }) {
  return <PlaceContext value={props.place}>{props.children}</PlaceContext>;
}

/**
 * `keep(element)`, called right before a change this component draws, keeps `element` where
 * it is on screen once the change is drawn, in the same frame. A no-op outside `KeepInPlace`.
 */
export function useKeepInPlace(): (element: Element | null) => void {
  const place = useContext(PlaceContext);
  const kept = useRef<{ element: Element; top: number } | null>(null);
  // After every commit of the component, so after the one the change made.
  useLayoutEffect(() => {
    const current = kept.current;
    kept.current = null;
    const viewport = place?.viewport();
    if (!current || !viewport || !current.element.isConnected) return;
    const moved = current.element.getBoundingClientRect().top - current.top;
    if (Math.abs(moved) > 0.5) viewport.scrollTop += moved;
  });
  return useCallback(
    (element: Element | null) => {
      if (!place || !element) return;
      place.pin();
      kept.current = { element, top: element.getBoundingClientRect().top };
    },
    [place],
  );
}
