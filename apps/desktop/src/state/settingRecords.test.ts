import { describe, expect, it } from "vitest";

import type { SettingColumn } from "../api/protocol.gen";
import { parseRecords, pluginSecretProblem, secretAllowed, serializeRecords } from "./settingRecords";

const columns: SettingColumn[] = [
  { id: "url", label: "URL", kind: { type: "text" } },
  { id: "token", label: "Token", kind: { type: "secret" }, default: "GITLAB_TOKEN" },
];

describe("records settings", () => {
  it("reads the JSON form and the short form alike", () => {
    const rows = [{ url: "https://gitlab.com" }, { url: "https://a.example", token: "GITLAB_A" }];
    expect(parseRecords(columns, JSON.stringify(rows))).toEqual(rows);
    expect(parseRecords(columns, "https://gitlab.com, https://a.example GITLAB_A")).toEqual(rows);
    expect(parseRecords(columns, "")).toEqual([]);
  });

  it("says what is wrong with a value it cannot read", () => {
    expect(parseRecords(columns, "https://a GITLAB_A extra")).toEqual({ error: expect.stringMatching(/3 cells/) });
    expect(parseRecords(columns, '[{"host":"a"}]')).toEqual({ error: 'no column "host"' });
    expect(parseRecords(columns, '[{"url":1}]')).toEqual({ error: expect.stringMatching(/text cells/) });
    expect(parseRecords(columns, "[oops")).toEqual({ error: "not a list of rows" });
  });

  it("keeps rows as JSON without empty cells", () => {
    expect(serializeRecords([{ url: "https://a.example", token: " " }, { url: "", token: "" }])).toBe(
      '[{"url":"https://a.example"},{}]',
    );
    expect(serializeRecords([])).toBe("[]");
  });
});

describe("secret settings", () => {
  it("allows names the plugin's permission names, exactly or by prefix", () => {
    expect(secretAllowed(["GITLAB_*"], "GITLAB_TOKEN")).toBe(true);
    expect(secretAllowed(["GITLAB_*"], "GITHUB_TOKEN")).toBe(false);
    expect(secretAllowed(["ONE"], "ONE")).toBe(true);
    expect(secretAllowed(["*"], "ANY")).toBe(false);
    expect(pluginSecretProblem(["GITLAB_*"], "OTHER")).toMatch(/only GITLAB_\*/);
    expect(pluginSecretProblem(["GITLAB_*"], "1X")).toMatch(/environment variable/);
    expect(pluginSecretProblem(["GITLAB_*"], "GITLAB_WORK")).toBeNull();
  });
});
