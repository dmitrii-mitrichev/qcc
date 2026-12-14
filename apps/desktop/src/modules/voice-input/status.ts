// Whether the daemon can turn speech into text now. Asked again whenever voice input may be
// wanted (a composer shows, the window gets the focus, plugins change), never kept for long:
// what it depends on, such as an agent's sign-in, changes without qcc knowing.

import { useSyncExternalStore } from "react";

import type { VoiceStatusResult } from "../../api/protocol.gen";
import { store } from "../../state/store";

/** Asking more often than this gives the same answer. */
const FRESH_MS = 10_000;

let status: VoiceStatusResult | null = null;
let askedAt = 0;
let asking = false;
const listeners = new Set<() => void>();

function set(next: VoiceStatusResult) {
  status = next;
  for (const listener of listeners) listener();
}

export function refreshVoiceStatus(force = false): void {
  if (asking || (!force && Date.now() - askedAt < FRESH_MS)) return;
  asking = true;
  askedAt = Date.now();
  store()
    .api.call("voice.status", {})
    .then(set, () => set({ ready: false, reason: "The daemon could not be asked." }))
    .finally(() => {
      asking = false;
    });
}

export function useVoiceStatus(): VoiceStatusResult | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => status,
  );
}
