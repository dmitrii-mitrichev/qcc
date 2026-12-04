import { describe, expect, it } from "vitest";

import type { Project, SecretInfo, SecretScope } from "../api/protocol.gen";
import {
  inheritedBy,
  overriddenIn,
  projectsWithSecrets,
  sameScope,
  scopeLabel,
  secretNameProblem,
  secretsIn,
} from "./secrets";

const global: SecretScope = { kind: "global" };
const shop: SecretScope = { kind: "project", project: "p1" };
const secret = (name: string, scope: SecretScope): SecretInfo => ({ name, scope, created_at: 1, updated_at: 2 });
const project = (id: string, name: string): Project => ({ id, name, folders: [], created_at: 0 });

describe("secrets", () => {
  it("takes names the daemon takes", () => {
    expect(secretNameProblem("GITLAB_TOKEN")).toBeNull();
    expect(secretNameProblem("_x1")).toBeNull();
    expect(secretNameProblem("")).toMatch(/name/);
    expect(secretNameProblem("1X")).toMatch(/environment variable/);
    expect(secretNameProblem("A-B")).toMatch(/environment variable/);
    expect(secretNameProblem("A".repeat(129))).toMatch(/128/);
  });

  it("splits secrets by scope and tells which projects hide a global one", () => {
    const all = [secret("Z", global), secret("TOKEN", shop), secret("TOKEN", global), secret("A", global)];
    expect(secretsIn(all, global).map((s) => s.name)).toEqual(["A", "TOKEN", "Z"]);
    expect(secretsIn(all, shop).map((s) => s.name)).toEqual(["TOKEN"]);
    expect(secretsIn(all, { kind: "project", project: "p2" })).toEqual([]);
    const projects = [project("p1", "Shop"), project("p2", "Blog")];
    expect(overriddenIn(all, "TOKEN", projects).map((p) => p.name)).toEqual(["Shop"]);
    expect(overriddenIn(all, "Z", projects)).toEqual([]);
    expect(sameScope(shop, { kind: "project", project: "p1" })).toBe(true);
    expect(sameScope(shop, global)).toBe(false);
    expect(scopeLabel(shop, projects)).toBe("the project Shop");
    expect(scopeLabel(global, projects)).toBe("every project");
  });

  it("tells what a project inherits and which projects have their own", () => {
    const all = [secret("TOKEN", global), secret("A", global), secret("TOKEN", shop), secret("B", shop)];
    expect(inheritedBy(all, "p1").map(({ secret, overridden }) => [secret.name, overridden])).toEqual([
      ["A", false],
      ["TOKEN", true],
    ]);
    expect(inheritedBy(all, "p2").every(({ overridden }) => !overridden)).toBe(true);
    const projects = [project("p2", "Blog"), project("p1", "Shop")];
    expect(projectsWithSecrets(all, projects)).toEqual([{ project: projects[1], names: ["B", "TOKEN"] }]);
  });
});
