import { describe, expect, it } from "vitest";

import { compareVersions, newerRelease, parseVersion, releaseOf } from "./updates";

const order = (a: string, b: string) => compareVersions(parseVersion(a)!, parseVersion(b)!);

describe("parseVersion", () => {
  it("reads plain, tagged and pre-release versions", () => {
    expect(parseVersion("0.3.0")).toEqual({ major: 0, minor: 3, patch: 0, pre: [] });
    expect(parseVersion("v1.2.3")).toEqual({ major: 1, minor: 2, patch: 3, pre: [] });
    expect(parseVersion("0.3.0-rc.1")).toEqual({ major: 0, minor: 3, patch: 0, pre: ["rc", 1] });
    expect(parseVersion("1.0.0+build.5")).toEqual({ major: 1, minor: 0, patch: 0, pre: [] });
  });

  it("refuses what is not SemVer", () => {
    for (const text of ["", "1.2", "latest", "01.2.3", "1.2.3-", "v"]) expect(parseVersion(text)).toBeNull();
  });
});

describe("compareVersions", () => {
  it("orders by major, minor and patch as numbers", () => {
    expect(order("0.10.0", "0.9.9")).toBe(1);
    expect(order("1.0.0", "0.99.99")).toBe(1);
    expect(order("0.3.1", "0.3.2")).toBe(-1);
    expect(order("v0.3.0", "0.3.0")).toBe(0);
  });

  it("puts a pre-release before the final release of the same version", () => {
    expect(order("0.3.0-rc.1", "0.3.0")).toBe(-1);
    expect(order("0.3.0", "0.3.0-rc.1")).toBe(1);
    expect(order("0.3.0-rc.1", "0.2.9")).toBe(1);
  });

  it("follows SemVer among pre-releases", () => {
    const sorted = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0"];
    sorted.slice(1).forEach((later, index) => expect(order(sorted[index]!, later)).toBe(-1));
  });

  it("ignores build metadata", () => {
    expect(order("1.0.0+a", "1.0.0+b")).toBe(0);
  });
});

describe("releaseOf", () => {
  const github = { tag_name: "v0.4.0", html_url: "https://github.com/quantk/qcc/releases/tag/v0.4.0", draft: false, prerelease: false };

  it("takes the version without its v and the page", () => {
    expect(releaseOf(github)).toEqual({ version: "0.4.0", url: github.html_url });
  });

  it("refuses an answer that is not a usable release", () => {
    expect(releaseOf(null)).toBeNull();
    expect(releaseOf("v0.4.0")).toBeNull();
    expect(releaseOf({ message: "API rate limit exceeded" })).toBeNull();
    expect(releaseOf({ ...github, tag_name: "nightly" })).toBeNull();
    expect(releaseOf({ ...github, prerelease: true })).toBeNull();
    expect(releaseOf({ ...github, draft: true })).toBeNull();
  });

  it("opens only pages on github.com", () => {
    expect(releaseOf({ ...github, html_url: "https://evil.example/qcc" })).toBeNull();
    expect(releaseOf({ ...github, html_url: "file:///etc/passwd" })).toBeNull();
  });
});

describe("newerRelease", () => {
  const release = { version: "0.3.0", url: "https://github.com/quantk/qcc/releases/tag/v0.3.0" };

  it("offers a newer release", () => {
    expect(newerRelease("0.2.5", release)).toBe(release);
    expect(newerRelease("0.3.0-rc.2", release)).toBe(release);
  });

  it("offers nothing when the running version is as new", () => {
    expect(newerRelease("0.3.0", release)).toBeNull();
    expect(newerRelease("0.3.1-rc.1", release)).toBeNull();
    expect(newerRelease("0.4.0", release)).toBeNull();
  });

  it("offers nothing when either side is unknown", () => {
    expect(newerRelease("0.2.0", null)).toBeNull();
    expect(newerRelease("dev", release)).toBeNull();
  });
});
