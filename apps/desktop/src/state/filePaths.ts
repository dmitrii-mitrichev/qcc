// Paths to files in what agents write: `src/lib.rs:42`, `src/lib.rs#L42`, an
// absolute path in a tool's input. They become links to the file viewer when they
// lead to a file of the thread's working directory, and only then.

/** A path someone wrote, and the place in the file it points at. */
export type FileRef = { path: string; line?: number; column?: number };

/** Where a thread's files are: its working directory, and the one it was made from. */
export type FileRoots = {
  /** The working directory: the worktree, for a thread in one. */
  cwd: string;
  /** The directory a worktree was made from: its paths are the worktree's too. */
  source?: string | null;
  /**
   * The folder relative paths count from, relative to `cwd`: a markdown file's own,
   * for its links. Absent: `cwd` itself.
   */
  base?: string;
};

/** Longer than this, text is not a path anyone means. */
const MAX_LENGTH = 400;

/** Names of files that have no extension and are still plainly files. */
const BARE_NAMES = new Set([
  "Makefile",
  "Dockerfile",
  "Containerfile",
  "Justfile",
  "justfile",
  "LICENSE",
  "README",
  "CHANGELOG",
  "Gemfile",
  "Rakefile",
  "Procfile",
  "Vagrantfile",
  "Jenkinsfile",
  "CODEOWNERS",
  "AGENTS",
]);

/** Characters no path in prose has; text with one is something else (code, a command). */
const NOT_IN_PATHS = /[\s()[\]{}<>|;,"'`$*?!=&^\\]/;

/** `path:12`, `path:12:3`, `path:12-20` (a range: its start). */
const COLON_PLACE = /^(.+?):(\d+)(?:[:-](\d+))?$/;
/** `path#L12`, `path#L12-L20`, `path#L12C3`. */
const HASH_PLACE = /^(.+?)#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/;

/**
 * Read a path, perhaps with a line and column, from text such as inline code or a
 * link's target. Null when the text does not look like a path to a file: a URL,
 * code, a sentence, a folder (`src/`).
 */
export function parseFileRef(text: string): FileRef | null {
  let value = text.trim();
  if (value.length === 0 || value.length > MAX_LENGTH) return null;
  if (value.startsWith("file://")) {
    value = value.slice("file://".length);
    try {
      value = decodeURI(value);
    } catch {
      return null;
    }
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || value.startsWith("mailto:")) {
    return null;
  }
  let line: number | undefined;
  let column: number | undefined;
  const hash = HASH_PLACE.exec(value);
  const colon = hash ? null : COLON_PLACE.exec(value);
  const place = hash ?? colon;
  if (place) {
    value = place[1] as string;
    line = Number(place[2]);
    column = place[3] !== undefined ? Number(place[3]) : undefined;
  }
  if (!looksLikeFile(value)) return null;
  const ref: FileRef = { path: value };
  if (line !== undefined && line > 0) ref.line = line;
  if (column !== undefined && column > 0 && ref.line !== undefined) ref.column = column;
  return ref;
}

function looksLikeFile(path: string): boolean {
  if (NOT_IN_PATHS.test(path) || path.endsWith("/") || path.includes("://") || path.includes(":")) return false;
  if (path.startsWith("~") || path.startsWith("-") || path.startsWith("@")) return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (name === "" || name === "." || name === "..") return false;
  // A dotfile (`.gitignore`), a name with an extension that starts with a letter
  // (`lib.rs`, not `1.2.3`), or a well-known bare name.
  return /^\.[A-Za-z0-9]/.test(name) || /\.[A-Za-z][A-Za-z0-9_-]{0,15}$/.test(name) || BARE_NAMES.has(name);
}

/** `a/./b/../c` as `a/c`; null when it climbs above where it starts. */
function normalize(path: string): string | null {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}

function under(path: string, dir: string): string | null {
  const root = dir.replace(/\/+$/, "");
  if (root === "" || !path.startsWith(`${root}/`)) return null;
  return path.slice(root.length + 1);
}

/**
 * A path as the thread's working directory has it, relative and `/`-separated, or
 * null when it leads outside of it. An absolute path inside the directory the
 * thread's worktree was made from stands for the same file of the worktree.
 */
export function toThreadPath(path: string, roots: FileRoots): string | null {
  if (path.startsWith("/")) {
    const absolute = normalize(path);
    if (absolute === null) return null;
    const full = `/${absolute}`;
    const relative = under(full, roots.cwd) ?? (roots.source ? under(full, roots.source) : null);
    return relative === null ? null : normalize(relative) || null;
  }
  return normalize(roots.base ? `${roots.base}/${path}` : path) || null;
}

/** A reference resolved against a thread's directory: its path made relative, or null. */
export function resolveFileRef(text: string, roots: FileRoots): FileRef | null {
  const ref = parseFileRef(text);
  if (!ref) return null;
  const path = toThreadPath(ref.path, roots);
  return path === null ? null : { ...ref, path };
}

/** Keys of a tool's input that name the file it works on, as agents' tools call them. */
const PATH_KEYS = ["file_path", "filePath", "notebook_path", "path", "file", "filename"];

/**
 * The file a tool call works on, from its input, with the line it starts at when
 * the input says (a read from an `offset`, a `line`).
 */
export function toolFileRef(input: unknown): FileRef | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const fields = input as Record<string, unknown>;
  const key = PATH_KEYS.find((name) => typeof fields[name] === "string" && fields[name] !== "");
  if (!key) return null;
  const path = (fields[key] as string).trim();
  if (NOT_IN_PATHS.test(path.replace(/ /g, "")) || path.endsWith("/")) return null;
  const ref: FileRef = { path };
  const line = [fields.line, fields.offset, fields.start_line, fields.startLine].find(
    (value): value is number => typeof value === "number" && Number.isInteger(value) && value > 0,
  );
  if (line !== undefined) ref.line = line;
  return ref;
}
