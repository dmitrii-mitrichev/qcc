import type { ContextCategory, ContextEntry, ContextKind, ContextUsage, Thread } from "../api/protocol.gen";
import { type ThreadStats, type UsagePoint, contextUsed } from "./stats";

/** A part keeps its group whatever else the window holds, so a color always means the same thing. */
export type Group = "messages" | "system" | "mcp" | "memory" | "other";

export const GROUPS: readonly { group: Exclude<Group, "other">; label: string }[] = [
  { group: "messages", label: "Conversation" },
  { group: "system", label: "System prompt and tools" },
  { group: "mcp", label: "MCP" },
  { group: "memory", label: "Memory, skills, agents" },
];

const GROUP_OF: Record<string, Group> = {
  messages: "messages",
  messages_since: "messages",
  system_prompt: "system",
  system_tools: "system",
  mcp_tools: "mcp",
  mcp_instructions: "mcp",
  memory_files: "memory",
  skills: "memory",
  custom_agents: "memory",
  // The reckoned start of a conversation is mostly the system prompt and tools.
  start: "system",
};

export const groupOf = (id: string): Group => GROUP_OF[id] ?? "other";

export type Part = ContextCategory & {
  group: Group;
  /** Its place among the used parts of its group: the first is drawn in the group's color, the rest lighter. */
  shade: number;
  /** Largest first. */
  entries: readonly ContextEntry[];
};

export type ContextView = {
  used: number;
  window: number | null;
  estimated: boolean;
  /** In the agent's order. */
  usedParts: readonly Part[];
  buffer: number;
  free: number | null;
  /** Loaded only when needed: not in the window. */
  deferred: readonly Part[];
};

function view(context: ContextUsage): ContextView {
  const entries = context.entries ?? [];
  const seen = new Map<Group, number>();
  const parts = context.categories.map((category): Part => {
    const group = groupOf(category.id);
    const shade = seen.get(group) ?? 0;
    if (category.kind === "used" && category.tokens > 0) seen.set(group, shade + 1);
    return { ...category, group, shade, entries: entries.filter((entry) => entry.category === category.id) };
  });
  const sum = (kind: ContextKind) =>
    parts.filter((part) => part.kind === kind).reduce((total, part) => total + part.tokens, 0);
  const window = context.window ?? null;
  const buffer = sum("buffer");
  const said = parts.some((part) => part.kind === "free");
  return {
    used: context.used,
    window,
    estimated: context.estimated ?? false,
    usedParts: parts.filter((part) => part.kind === "used" && part.tokens > 0),
    buffer,
    free: said ? sum("free") : window === null ? null : Math.max(0, window - context.used - buffer),
    deferred: parts.filter((part) => part.kind === "deferred" && part.tokens > 0),
  };
}

/**
 * The smallest request is taken as the start (system prompt, tools, first message) since
 * a compaction can empty the context below where it started; the rest is conversation.
 */
export function estimate(points: readonly UsagePoint[], window: number | null): ContextUsage | null {
  const last = points.at(-1);
  if (!last) return null;
  const used = contextUsed(last.usage);
  const start = Math.min(...points.map((point) => contextUsed(point.usage)));
  const categories: ContextCategory[] = [
    { id: "start", name: "Start: system, tools, first message", tokens: start, kind: "used" },
  ];
  if (used > start) categories.push({ id: "messages", name: "Conversation since", tokens: used - start, kind: "used" });
  return { used, window: window ?? last.usage.model_context_window ?? null, estimated: true, categories, entries: [] };
}

/**
 * The window from whichever source knows it: the breakdown, the latest report, any
 * earlier report, the projection. An agent may tell it in one and not the others.
 */
export function windowOf(thread: Thread, stats: ThreadStats | undefined): number | null {
  const said = stats?.context ?? thread.context;
  const reported = stats?.usage.findLast((point) => point.usage.model_context_window != null);
  return said?.window ?? reported?.usage.model_context_window ?? thread.usage?.context_window ?? null;
}

/**
 * The breakdown brought up to a report that came after it. An agent breaks its context
 * down between turns, while each request of a turn reports how full it is; what was added
 * since is a part of its own. A context that shrank since (a compaction) leaves the
 * breakdown nothing to say.
 */
function catchUp(said: ContextUsage, used: number): ContextUsage | null {
  const added = used - said.used;
  if (added === 0) return said;
  if (added < 0) return null;
  let left = added;
  const categories = said.categories.map((category) => {
    if (category.kind !== "free" || left === 0) return category;
    const taken = Math.min(left, category.tokens);
    left -= taken;
    return { ...category, tokens: category.tokens - taken };
  });
  const free = categories.findIndex((category) => category.kind === "free");
  const since: ContextCategory = { id: "messages_since", name: "Since the breakdown", tokens: added, kind: "used" };
  categories.splice(free < 0 ? categories.length : free, 0, since);
  return { ...said, used, categories };
}

/**
 * Prefers the timeline's breakdown (it has the entries), then the projection's while the
 * timeline loads, then a reckoning from usage. A report newer than the breakdown has the
 * last word on how full the context is, so the composer and the panel agree.
 */
export function contextOf(thread: Thread, stats: ThreadStats | undefined): ContextView | null {
  const window = windowOf(thread, stats);
  const said = stats?.context ?? thread.context;
  const latest = stats?.usage.at(-1);
  const newer = latest && stats?.context && latest.ts > (stats.contextAt ?? -Infinity) ? latest : undefined;
  if (said) {
    const current = newer ? catchUp(said, contextUsed(newer.usage)) : said;
    if (current) return view({ ...current, window });
  }
  const reckoned = estimate(stats?.usage ?? [], window);
  if (reckoned) return view(reckoned);
  const used = thread.usage?.context_used;
  if (used == null) return null;
  return view({
    used,
    window,
    estimated: true,
    categories: [{ id: "unknown", name: "Context", tokens: used, kind: "used" }],
  });
}

/** The parts of the window in three or four lines; what is in each is told by the full breakdown. */
const LINES: readonly { label: string; group: Group; ids: readonly string[] }[] = [
  { label: "Conversation", group: "messages", ids: ["messages", "messages_since"] },
  { label: "Tools and MCP", group: "mcp", ids: ["system_tools", "mcp_tools", "mcp_instructions"] },
  { label: "System", group: "system", ids: ["system_prompt"] },
  { label: "System and tools", group: "system", ids: ["start"] },
  { label: "Memory and skills", group: "memory", ids: ["memory_files", "skills", "custom_agents"] },
];

export type ContextLine = { label: string; group: Group; tokens: number };

export function contextLines({ usedParts }: ContextView): ContextLine[] {
  const sum = (has: (id: string) => boolean) =>
    usedParts.filter((part) => has(part.id)).reduce((total, part) => total + part.tokens, 0);
  const known = new Set(LINES.flatMap(({ ids }) => ids));
  const lines = LINES.map(({ label, group, ids }): ContextLine => ({ label, group, tokens: sum((id) => ids.includes(id)) }));
  const other: ContextLine = { label: "Other", group: "other", tokens: sum((id) => !known.has(id)) };
  return [...lines, other].filter(({ tokens }) => tokens > 0);
}

/** 0–100. */
export const share = (tokens: number, window: number | null): number | null =>
  window ? (tokens / window) * 100 : null;

/** `2.3` below 10%, whole numbers above; `<0.1` for a sliver. */
export function percentText(value: number): string {
  if (value > 0 && value < 0.1) return "<0.1";
  return value < 10 ? value.toFixed(1).replace(/\.0$/, "") : String(Math.round(value));
}

export type RequestChart = {
  /** Context per shown request, oldest first. */
  values: number[];
  /** The number of the first shown request, from 1. */
  first: number;
  /** What the full height stands for. */
  scale: number;
  /** A dashed line across the chart. */
  guide: { value: number; label: string } | null;
};

/**
 * The context of the latest `limit` requests. The bars fill the height rather than the window,
 * where they would be slivers; the line is where the agent compacts when that is in sight, or
 * else the average request.
 */
export function requestChart(points: readonly UsagePoint[], window: number | null, buffer: number, limit = 48): RequestChart {
  const shown = points.slice(-limit);
  const values = shown.map((point) => contextUsed(point.usage));
  const peak = Math.max(1, ...values);
  const compactsAt = window && buffer > 0 ? window - buffer : null;
  let guide: RequestChart["guide"] = null;
  if (compactsAt !== null && compactsAt > 0 && compactsAt <= peak * 1.5) {
    guide = { value: compactsAt, label: "Compacts at" };
  } else if (values.length > 1) {
    guide = { value: Math.round(values.reduce((sum, value) => sum + value, 0) / values.length), label: "Average" };
  }
  return {
    values,
    first: points.length - shown.length + 1,
    scale: Math.max(peak, guide?.value ?? 0) * 1.08,
    guide,
  };
}
