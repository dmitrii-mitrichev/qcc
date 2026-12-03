import type { McpServerSettings, McpServerStatus, McpState, McpTransport, Settings, Thread } from "../api/protocol.gen";
import { type EnvRow, envOf, envRows } from "./settings";

export const mcpStateLabel: Record<McpState, string> = {
  starting: "Connecting",
  ready: "Ready",
  failed: "Failed",
  "needs-auth": "Needs sign-in",
  disabled: "Off",
};

export function mcpServersOf(settings: Settings | undefined): [string, McpServerSettings][] {
  return Object.entries(settings?.mcp_servers ?? {}).sort(([a], [b]) => a.localeCompare(b));
}

export function withMcpServer(settings: Settings, name: string, server: McpServerSettings | null): Settings {
  const servers = { ...settings.mcp_servers };
  if (server) servers[name] = server;
  else delete servers[name];
  return { ...settings, mcp_servers: servers };
}

export function renamedMcpServer(settings: Settings, from: string, to: string, server: McpServerSettings): Settings {
  return withMcpServer(from === to ? settings : withMcpServer(settings, from, null), to, server);
}

/** Mirrors the daemon's checks. */
export function mcpNameProblem(name: string, taken: readonly string[]): string | null {
  if (!name) return "Give the server a name";
  if (!/^[A-Za-z0-9_-]+$/.test(name)) return "Letters, digits, _ and - only: agents put the name in tool names";
  if (taken.includes(name)) return `There already is a server called ${name}`;
  return null;
}

export function transportSummary(transport: McpTransport): string {
  return transport.type === "stdio" ? joinArgs([transport.command, ...(transport.args ?? [])]) : transport.url;
}

export type McpDraft = {
  name: string;
  kind: "stdio" | "http";
  commandLine: string;
  env: EnvRow[];
  url: string;
  headers: EnvRow[];
  disabled: boolean;
};

export function draftOf(name: string, server: McpServerSettings | undefined): McpDraft {
  const transport = server?.transport;
  return {
    name,
    kind: transport?.type ?? "stdio",
    commandLine: transport?.type === "stdio" ? transportSummary(transport) : "",
    env: transport?.type === "stdio" ? envRows(transport.env) : [],
    url: transport?.type === "http" ? transport.url : "",
    headers: transport?.type === "http" ? envRows(transport.headers) : [],
    disabled: server?.disabled ?? false,
  };
}

export function serverOf(draft: McpDraft): McpServerSettings | { problem: string } {
  const disabled = draft.disabled || undefined;
  if (draft.kind === "http") {
    const url = draft.url.trim();
    if (!/^https?:\/\/./.test(url)) return { problem: "The URL must start with http:// or https://" };
    const headers = envOf(draft.headers);
    return { transport: { type: "http", url, ...(Object.keys(headers).length ? { headers } : {}) }, disabled };
  }
  const words = splitArgs(draft.commandLine);
  if (words === null) return { problem: "A quote is not closed" };
  const [command, ...args] = words;
  if (!command) return { problem: "Give the program that runs the server" };
  const env = envOf(draft.env);
  return {
    transport: {
      type: "stdio",
      command,
      ...(args.length ? { args } : {}),
      ...(Object.keys(env).length ? { env } : {}),
    },
    disabled,
  };
}

/** Plain shell quoting only; null when a quote is left open. */
export function splitArgs(line: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < line.length; index++) {
    const char = line.charAt(index);
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
    } else if (char === "\\" && index + 1 < line.length) {
      word += line.charAt(++index);
      inWord = true;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      inWord = true;
    } else if (/\s/.test(char)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      word += char;
      inWord = true;
    }
  }
  if (quote) return null;
  if (inWord) words.push(word);
  return words;
}

export function joinArgs(words: readonly string[]): string {
  return words.map((word) => (word && /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`)).join(" ");
}

export type McpUsage = {
  counts: Partial<Record<McpState, number>>;
  errors: string[];
};

export function mcpUsage(threads: readonly Thread[], name: string): McpUsage {
  const counts: Partial<Record<McpState, number>> = {};
  const errors = new Set<string>();
  for (const thread of threads) {
    if (thread.archived) continue;
    const server = thread.mcp_servers?.find((candidate) => candidate.name === name);
    if (!server) continue;
    counts[server.state] = (counts[server.state] ?? 0) + 1;
    if (server.error) errors.add(server.error);
  }
  return { counts, errors: [...errors] };
}

/** A server from an agent's own configuration, not given by qcc. */
export type AgentMcpServer = { name: string; providers: string[]; usage: McpUsage };

export function agentOwnMcpServers(threads: readonly Thread[], settings: Settings | undefined): AgentMcpServer[] {
  const ours = new Set(Object.keys(settings?.mcp_servers ?? {}));
  const providers = new Map<string, Set<string>>();
  for (const thread of threads) {
    if (thread.archived) continue;
    for (const server of thread.mcp_servers ?? []) {
      if (ours.has(server.name)) continue;
      const seen = providers.get(server.name) ?? new Set<string>();
      seen.add(thread.provider);
      providers.set(server.name, seen);
    }
  }
  return [...providers.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, seen]) => ({ name, providers: [...seen].sort(), usage: mcpUsage(threads, name) }));
}

export type ThreadMcpRow = {
  name: string;
  status: McpServerStatus | undefined;
  off: boolean;
  ours: boolean;
  /** Off for the thread, but the session has not taken the change yet. */
  pending: boolean;
  /** On for the thread, but the session has not taken the change yet. */
  pendingOn: boolean;
};

/** Every server the thread can switch stays in sight, even when the session does not report it. */
export function threadMcpRows(thread: Thread, settings: Settings | undefined): ThreadMcpRow[] {
  const ours = settings?.mcp_servers ?? {};
  const off = new Set(thread.mcp_disabled ?? []);
  const reported = thread.mcp_servers ?? [];
  // Only qcc's servers are the thread's to switch, so only theirs can wait for a
  // session to take a change; an agent's own may be off in its own settings.
  const rows: ThreadMcpRow[] = reported.map((status) => ({
    name: status.name,
    status,
    off: off.has(status.name),
    ours: status.name in ours,
    pending: status.name in ours && off.has(status.name) && status.state !== "disabled",
    pendingOn: status.name in ours && !off.has(status.name) && status.state === "disabled",
  }));
  const listed = (name: string) => rows.some((row) => row.name === name);
  for (const name of [...off].sort()) {
    if (!listed(name)) rows.push({ name, status: undefined, off: true, ours: name in ours, pending: false, pendingOn: false });
  }
  for (const [name, server] of mcpServersOf(settings)) {
    if (!server.disabled && !listed(name)) {
      rows.push({ name, status: undefined, off: false, ours: true, pending: false, pendingOn: false });
    }
  }
  return rows;
}
