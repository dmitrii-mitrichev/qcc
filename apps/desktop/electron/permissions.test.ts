import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Permissions, isFree } from "./permissions.cjs";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qcc-sites-"));
  file = join(dir, "profile", "browser-permissions.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("sites", () => {
  it("lets agents use this machine's pages freely and no others", () => {
    for (const url of ["http://localhost:5173/a", "http://127.0.0.1/", "http://[::1]:3000/", "https://app.localhost/", "about:blank", ""]) {
      expect(isFree(url), url).toBe(true);
    }
    for (const url of ["https://gitlab.com/", "http://192.168.1.5/", "http://localhost.evil.com/", "http://127.0.0.1.nip.io/", "file:///etc/passwd", "data:text/html,x", "nonsense"]) {
      expect(isFree(url), url).toBe(false);
    }
  });

  it("allows an origin, not its neighbours", () => {
    const sites = new Permissions(file);
    sites.allow("t1", "p1", "https://gitlab.com", "thread");
    expect(sites.allows("t1", "p1", "https://gitlab.com/a?b")).toBe(true);
    for (const url of ["http://gitlab.com/", "https://gitlab.com:8443/", "https://docs.gitlab.com/", "https://gitlab.com.evil.io/", "https://evil.io/https://gitlab.com/", "https://gitlab.com@evil.io/"]) {
      expect(sites.allows("t1", "p1", url), url).toBe(false);
    }
    expect(sites.allows("t2", "p1", "https://gitlab.com/")).toBe(false);
  });

  it("follows a site to TLS on the same host, never away from it", () => {
    const sites = new Permissions(file);
    sites.allow("t1", "p1", "http://example.com", "thread");
    expect(sites.allows("t1", "p1", "https://example.com/")).toBe(true);
    expect(sites.allows("t1", "p1", "https://www.example.com/")).toBe(false);
    sites.allow("t1", "p1", "http://10.0.0.1:8080", "thread");
    expect(sites.allows("t1", "p1", "https://10.0.0.1:8080/")).toBe(false);
  });

  it("remembers for a project what was allowed for good, and forgets what is taken back", () => {
    const first = new Permissions(file);
    first.allow("t1", "p1", "https://gitlab.com", "always");
    first.allow("t1", "p1", "https://once.com", "thread");
    expect(statSync(file).mode & 0o077).toBe(0);
    expect(readFileSync(file, "utf8")).not.toContain("once.com");

    const second = new Permissions(file);
    expect(second.allows("t9", "p1", "https://gitlab.com/")).toBe(true);
    expect(second.allows("t9", "p2", "https://gitlab.com/")).toBe(false);
    expect(second.allows("t1", "p1", "https://once.com/")).toBe(false);
    expect(first.list("t1", "p1")).toEqual([
      { site: "https://gitlab.com", scope: "always" },
      { site: "https://once.com", scope: "thread" },
    ]);
    second.revoke("t9", "p1", { site: "https://gitlab.com", scope: "always" });
    expect(second.allows("t9", "p1", "https://gitlab.com/")).toBe(false);
    expect(new Permissions(file).list("t9", "p1")).toEqual([]);
  });

  it("allows nothing from a file it cannot make sense of", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = join(dir, "broken.json");
    writeFileSync(broken, "{");
    expect(new Permissions(broken).allows("t", "p", "https://a.com/")).toBe(false);
    writeFileSync(broken, JSON.stringify({ always: { p: ["https://a.com", "https://b.com/path", "*", 5] } }));
    expect(new Permissions(broken).list("t", "p")).toEqual([{ site: "https://a.com", scope: "always" }]);
    quiet.mockRestore();
  });
});
