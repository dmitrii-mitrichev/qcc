// Plugin settings of the `records` and `secret` kinds: rows edited as a table, and
// names of secrets whose values live in the secret store, never in the settings.

import type { SettingColumn } from "../api/protocol.gen";
import { secretNameProblem } from "./secrets";

/** Cells by column id; an empty cell means the column's default. */
export type SettingRecord = Record<string, string>;

/**
 * The rows of a records setting, read the way the daemon reads them: its JSON form,
 * or the short form of the command line (rows separated by commas, semicolons or new
 * lines, cells by spaces, in the order of the columns).
 */
export function parseRecords(columns: readonly SettingColumn[], value: string): SettingRecord[] | { error: string } {
  const trimmed = value.trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { error: "not a list of rows" };
    }
    if (!Array.isArray(parsed)) return { error: "not a list of rows" };
    const rows: SettingRecord[] = [];
    for (const row of parsed) {
      if (typeof row !== "object" || row === null || Array.isArray(row)) return { error: "not a list of rows" };
      const cells: SettingRecord = {};
      for (const [key, cell] of Object.entries(row)) {
        if (typeof cell !== "string") return { error: "not a list of rows with text cells" };
        if (!columns.some((column) => column.id === key)) return { error: `no column "${key}"` };
        cells[key] = cell;
      }
      rows.push(cells);
    }
    return rows;
  }
  const rows: SettingRecord[] = [];
  for (const line of trimmed.split(/[,;\n]/).map((row) => row.trim()).filter(Boolean)) {
    const cells = line.split(/\s+/);
    if (cells.length > columns.length) return { error: `"${line}" has ${cells.length} cells, the rows have ${columns.length}` };
    const row: SettingRecord = {};
    cells.forEach((cell, index) => {
      const column = columns[index];
      if (column) row[column.id] = cell;
    });
    rows.push(row);
  }
  return rows;
}

/** The JSON form the daemon keeps, empty cells left out; no rows at all is `[]`. */
export function serializeRecords(rows: readonly SettingRecord[]): string {
  const kept = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([, cell]) => cell.trim() !== "")));
  return JSON.stringify(kept);
}

/** Whether a plugin's `secrets` permission lets it read `name`: exactly, or by a `PREFIX*` pattern. */
export function secretAllowed(patterns: readonly string[], name: string): boolean {
  return patterns.some((pattern) =>
    pattern.endsWith("*") ? pattern.length > 1 && name.startsWith(pattern.slice(0, -1)) : pattern === name,
  );
}

/** Why a plugin cannot be given this secret name, or null; the daemon checks the same. */
export function pluginSecretProblem(patterns: readonly string[], name: string): string | null {
  const problem = secretNameProblem(name);
  if (problem) return problem;
  if (!secretAllowed(patterns, name)) return `The plugin may read only ${patterns.join(", ") || "no secrets"}.`;
  return null;
}
