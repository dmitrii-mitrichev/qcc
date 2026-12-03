import type { Virtualizer } from "@tanstack/react-virtual";

/** Private virtualizer internals this reaches into; a test pins them. */
type Internals = { _canWriteScroll: () => boolean; _reportedOverscroll: boolean };

/**
 * As entries above the view are measured, the virtualizer moves the scroll position to
 * make up for their guessed heights. WebKit ends a wheel step's smooth scrolling at any
 * such write, so scrolling up through small entries lost about half of each step. The
 * virtualizer already defers writes during iOS momentum scrolling (shifting the drawn
 * rows instead); this makes it do the same while `busy` holds.
 */
export function deferScrollWrites<T extends Element>(virtualizer: Virtualizer<T, Element>, busy: () => boolean) {
  const internals = virtualizer as unknown as Internals;
  internals._canWriteScroll = () => !busy() && !internals._reportedOverscroll;
}
