import { stepScale } from "./scale";

/** The interface scale: the whole webview, like a browser's zoom. */
export const zoomScale = stepScale([0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2], "qcc.zoom");

/**
 * The size of the timeline's text on top of the interface scale, so the conversation can be
 * read larger while the rest of the window stays compact.
 */
export const timelineTextScale = stepScale([0.85, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5], "qcc.timeline-text");
