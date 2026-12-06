import type { LimitWindow, PluginInfo, ProviderId, ProviderLimits } from "../api/protocol.gen";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Older limits are marked as stale: the agents may have spent more since. */
export const STALE_AFTER = 15 * MINUTE;
/** Older limits are asked for again when the app connects or a view opens. */
export const REFRESH_AFTER = 5 * MINUTE;

export type LimitLevel = "ok" | "high" | "full";

export type WindowView = {
  id: string;
  short: string;
  name: string;
  /** 0 once the window started over since the report. */
  percent: number;
  level: LimitLevel;
  reset: string | null;
  scoped: boolean;
};

export function span(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / MINUTE));
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${Math.floor(minutes / (24 * 60))}d ${Math.floor((minutes % (24 * 60)) / 60)}h`;
}

export function age(updatedAt: number, now: number): string {
  const ms = Math.max(0, now - updatedAt);
  if (ms < MINUTE) return "just now";
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} min ago`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)} h ago`;
  return `${Math.floor(ms / DAY)} d ago`;
}

export function isStale(limits: ProviderLimits, now: number): boolean {
  return now - limits.updated_at > STALE_AFTER;
}

export function shortName(window: LimitWindow): string {
  switch (window.window_minutes) {
    case 300:
      return "5h";
    case 1440:
      return "day";
    case 10_080:
      return "week";
    default:
      return window.label;
  }
}

export function levelOf(percent: number, exceeded: boolean): LimitLevel {
  if (exceeded || percent >= 95) return "full";
  if (percent >= 80) return "high";
  return "ok";
}

export function windowView(window: LimitWindow, now: number): WindowView {
  const over = window.resets_at != null && window.resets_at <= now;
  const percent = over ? 0 : window.used_percent;
  const exceeded = !over && window.status === "exceeded";
  let reset: string | null = null;
  if (window.resets_at != null) reset = over ? "reset since the report" : `resets in ${span(window.resets_at - now)}`;
  return {
    id: window.id,
    short: window.scope ? `${shortName(window)} ${window.scope}` : shortName(window),
    name: window.scope ? `${window.label} · ${window.scope}` : window.label,
    percent,
    level: levelOf(percent, exceeded),
    reset,
    scoped: Boolean(window.scope),
  };
}

export function mainWindows(limits: ProviderLimits, now: number): WindowView[] {
  return limits.windows
    .filter((window) => !window.scope)
    .sort((a, b) => (a.window_minutes ?? Infinity) - (b.window_minutes ?? Infinity))
    .map((window) => windowView(window, now));
}

export function allWindows(limits: ProviderLimits, now: number): WindowView[] {
  const scoped = limits.windows.filter((window) => window.scope).map((window) => windowView(window, now));
  return [...mainWindows(limits, now), ...scoped];
}

const rank: Record<LimitLevel, number> = { ok: 0, high: 1, full: 2 };

export function worst(windows: readonly WindowView[]): LimitLevel {
  return windows.reduce<LimitLevel>((level, window) => (rank[window.level] > rank[level] ? window.level : level), "ok");
}

const FIVE_HOURS = 300;
const WEEK = 10_080;

/** What a one-line glance shows of an agent: its 5-hour window, else its week, else the first it has. */
export function glanceWindow(limits: ProviderLimits, now: number): WindowView | null {
  const main = limits.windows.filter((window) => !window.scope);
  const chosen =
    main.find((window) => window.window_minutes === FIVE_HOURS) ??
    main.find((window) => window.window_minutes === WEEK) ??
    [...main].sort((a, b) => (a.window_minutes ?? Infinity) - (b.window_minutes ?? Infinity))[0];
  return chosen ? windowView(chosen, now) : null;
}

export function glance(name: string, windows: readonly WindowView[]): string {
  if (windows.length === 0) return `${name}: no usage limits`;
  return `${name} ${windows.map((window) => `${window.short} ${window.percent}%`).join(" · ")}`;
}

export function limitProviders(plugins: readonly PluginInfo[]): { id: ProviderId; name: string }[] {
  return plugins.flatMap((plugin) =>
    plugin.providers.filter((provider) => provider.capabilities.rate_limits).map(({ id, name }) => ({ id, name })),
  );
}

export function shortProviderName(name: string): string {
  return name.replace(/ Code$/, "");
}

export function knownLimits(
  providers: readonly { id: ProviderId; name: string }[],
  limits: Readonly<Record<ProviderId, ProviderLimits>>,
): { id: ProviderId; name: string; limits: ProviderLimits }[] {
  return providers.flatMap((provider) => {
    const known = limits[provider.id];
    return known ? [{ ...provider, limits: known }] : [];
  });
}

export function wantsRefresh(
  providers: readonly { id: ProviderId }[],
  limits: Readonly<Record<ProviderId, ProviderLimits>>,
  now: number,
): boolean {
  return providers.some((provider) => {
    const known = limits[provider.id];
    return !known || now - known.updated_at > REFRESH_AFTER;
  });
}

/** Keeps the object when nothing changed. */
export function mergeLimits(
  current: Readonly<Record<ProviderId, ProviderLimits>>,
  incoming: readonly ProviderLimits[],
): Readonly<Record<ProviderId, ProviderLimits>> {
  let next: Record<ProviderId, ProviderLimits> | null = null;
  for (const limits of incoming) {
    const known = current[limits.provider];
    if (known && known.updated_at > limits.updated_at) continue;
    next ??= { ...current };
    next[limits.provider] = limits;
  }
  return next ?? current;
}
