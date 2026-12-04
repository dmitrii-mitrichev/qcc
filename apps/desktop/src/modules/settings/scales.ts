import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useSyncExternalStore } from "react";

import type { Scale } from "../../state/scale";
import { timelineTextScale, zoomScale } from "../../state/zoom";

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export interface ScaleSetting {
  readonly scale: Scale;
  get(): number;
  set(value: number): void;
  /** Called once when the app starts. */
  restore(): void;
  use(): number;
}

function scaleSetting(scale: Scale, apply: (value: number) => void): ScaleSetting {
  let current = scale.load(storage());
  const listeners = new Set<() => void>();
  const get = () => current;
  return {
    scale,
    get,
    set(value) {
      const next = scale.clamp(value);
      if (next === current) return;
      current = next;
      scale.save(storage(), next);
      apply(next);
      for (const listener of listeners) listener();
    },
    restore() {
      if (current !== 1) apply(current);
    },
    use() {
      return useSyncExternalStore((listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }, get);
    },
  };
}

/**
 * Scales the whole webview like a browser's zoom, plugin frames included. Outside Tauri
 * the root element is scaled instead.
 */
export const zoom = scaleSetting(zoomScale, (value) => {
  if (isTauri()) {
    getCurrentWebview()
      .setZoom(value)
      .catch((error: unknown) => console.warn("cannot set the zoom", error));
  } else {
    document.documentElement.style.setProperty("zoom", String(value));
  }
});

/** Read by the `timeline-text` styles in `theme.css`. */
export const timelineText = scaleSetting(timelineTextScale, (value) => {
  document.documentElement.style.setProperty("--timeline-text", String(value));
});
