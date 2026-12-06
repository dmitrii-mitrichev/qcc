// Each tab of a thread's side panel keeps where it was scrolled to, so going back to a tab
// finds it as it was left. Kept for the window's lifetime only: after a restart the place is
// rarely worth finding again.

const LIMIT = 200;

export const panelScrollKey = (threadId: string, tab: string) => `${threadId}\u0000${tab}`;

/** The least recently used places are dropped past `limit`. */
export class ScrollMemory {
  private places = new Map<string, number>();

  constructor(private readonly limit = LIMIT) {}

  get(key: string): number {
    return this.places.get(key) ?? 0;
  }

  set(key: string, top: number) {
    this.places.delete(key);
    if (top <= 0) return;
    this.places.set(key, top);
    if (this.places.size > this.limit) this.places.delete(this.places.keys().next().value!);
  }
}

export const panelScroll = new ScrollMemory();
