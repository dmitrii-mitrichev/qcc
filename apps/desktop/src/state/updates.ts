// Whether a newer qcc is out than the one running, from GitHub's answer for the latest release.

export type Version = {
  major: number;
  minor: number;
  patch: number;
  /** Dot-separated identifiers after `-`; empty for a final release. */
  pre: readonly (string | number)[];
};

const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

/** `1.2.3`, `v1.2.3-rc.1`; build metadata is read and ignored. Null when it is not SemVer. */
export function parseVersion(text: string): Version | null {
  const match = SEMVER.exec(text.trim());
  if (!match) return null;
  const pre = match[4]?.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part)) ?? [];
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre };
}

/** SemVer precedence: negative when `a` comes before `b`. */
export function compareVersions(a: Version, b: Version): number {
  const core = a.major - b.major || a.minor - b.minor || a.patch - b.patch;
  if (core !== 0) return Math.sign(core);
  // A pre-release comes before the final release of the same version.
  if (a.pre.length === 0 || b.pre.length === 0) return Math.sign(b.pre.length - a.pre.length);
  for (const [index, identifier] of a.pre.entries()) {
    const other = b.pre[index];
    if (other === undefined) return 1;
    const order = compareIdentifiers(identifier, other);
    if (order !== 0) return order;
  }
  return a.pre.length < b.pre.length ? -1 : 0;
}

function compareIdentifiers(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") return Math.sign(a - b);
  if (typeof a === "number") return -1;
  if (typeof b === "number") return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export type Release = {
  /** Without the `v`: `0.3.0`. */
  version: string;
  /** The release's page. */
  url: string;
};

const RELEASE_PAGE = "https://github.com/";

/**
 * GitHub's `releases/latest` object, or null when it is not a usable release. Only a page on
 * github.com is taken, since the window opens it in the browser.
 */
export function releaseOf(body: unknown): Release | null {
  if (typeof body !== "object" || body === null) return null;
  const { tag_name: tag, html_url: url, draft, prerelease } = body as Record<string, unknown>;
  if (draft === true || prerelease === true) return null;
  if (typeof tag !== "string" || typeof url !== "string" || !url.startsWith(RELEASE_PAGE)) return null;
  if (!parseVersion(tag)) return null;
  return { version: tag.trim().replace(/^v/, ""), url };
}

/** The release to offer, or null when the running version is as new or cannot be read. */
export function newerRelease(current: string, release: Release | null): Release | null {
  if (!release) return null;
  const running = parseVersion(current);
  const latest = parseVersion(release.version);
  if (!running || !latest) return null;
  return compareVersions(latest, running) > 0 ? release : null;
}
