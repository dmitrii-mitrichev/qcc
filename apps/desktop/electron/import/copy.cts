// Another browser's database is read from a copy only: the browser may be running, and nothing of
// its own is ever opened. All of it is synchronous, so that nothing of ours comes between the copy
// and its removal.

import { chmodSync, copyFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** What is not in the database yet is in its log. */
const PARTS = ["", "-wal", "-shm"];
const ATTEMPTS = 5;

function stamp(path: string): string {
  return PARTS.map((part) => {
    const file = statSync(path + part, { throwIfNoEntry: false });
    return file ? `${file.ino} ${file.size} ${file.mtimeMs}` : "none";
  }).join("|");
}

function copyTo(dir: string, path: string): string {
  const target = join(dir, basename(path));
  for (const part of PARTS) {
    rmSync(target + part, { force: true });
    if (statSync(path + part, { throwIfNoEntry: false })) copyFileSync(path + part, target + part);
  }
  return target;
}

export function readCopy<T>(path: string, read: (database: DatabaseSync) => T, tempRoot = tmpdir()): T {
  const dir = mkdtempSync(join(tempRoot, "qcc-cookies-"));
  try {
    chmodSync(dir, 0o700);
    let target = "";
    for (let attempt = 1; ; attempt++) {
      const before = stamp(path);
      target = copyTo(dir, path);
      if (stamp(path) === before) break;
      // Written meanwhile: its parts may not belong together.
      if (attempt === ATTEMPTS) throw "the browser is writing its cookies right now. Try again in a moment";
    }
    const database = new DatabaseSync(target);
    try {
      return read(database);
    } finally {
      database.close();
    }
  } catch (error) {
    if (typeof error === "string") throw error;
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EBUSY" || code === "EPERM") throw "the browser keeps its cookies locked while it is open. Close it and try again";
    // SQLite's messages may quote what is in the database.
    throw `its cookies cannot be read (${code ?? "unknown error"})`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function columnsOf(database: DatabaseSync, table: string): ReadonlySet<string> {
  const rows = database.prepare("select name from pragma_table_info(?)").all(table) as { name: string }[];
  return new Set(rows.map(({ name }) => name));
}
