import { describe, expect, it } from "vitest";

import { type DiffFile, parseDiff } from "./diff";
import { EXPAND_STEP, type Expansion, expandFile, expandGap, gapActions, unchangedLines } from "./diffGaps";

/** A file of 100 lines `l1`…, line 30 changed and a line added after line 70. */
const before = Array.from({ length: 100 }, (_, at) => `l${at + 1}`);

function unified(context: number): DiffFile {
  const lines: string[] = ["diff --git a/f.ts b/f.ts", "--- a/f.ts", "+++ b/f.ts"];
  const hunk = (oldFrom: number, newFrom: number, body: string[]) => {
    const oldCount = body.filter((line) => !line.startsWith("+")).length;
    const newCount = body.filter((line) => !line.startsWith("-")).length;
    lines.push(`@@ -${oldFrom},${oldCount} +${newFrom},${newCount} @@`, ...body);
  };
  if (context >= 100) {
    const body = [
      ...before.slice(0, 29).map((line) => ` ${line}`),
      "-l30",
      "+changed",
      ...before.slice(30, 70).map((line) => ` ${line}`),
      "+added",
      ...before.slice(70).map((line) => ` ${line}`),
    ];
    hunk(1, 1, body);
  } else {
    hunk(27, 27, [" l27", " l28", " l29", "-l30", "+changed", " l31", " l32", " l33"]);
    hunk(68, 68, [" l68", " l69", " l70", "+added", " l71", " l72", " l73"]);
  }
  return parseDiff(lines.join("\n"))[0]!;
}

const diff = unified(3);
const whole = unchangedLines(unified(1000));

function view(file: DiffFile) {
  return file.lines.map((line, index) => {
    const gap = file.gaps?.get(index);
    if (gap) return `gap${gap.id}:${gap.hidden}`;
    if (line.kind === "hunk") return "hunk";
    return `${line.kind === "context" ? " " : line.kind === "add" ? "+" : "-"}${line.oldNo ?? ""}/${line.newNo ?? ""}`;
  });
}

describe("expandFile", () => {
  it("marks the gaps of a diff before the whole file is read", () => {
    const file = expandFile(diff);
    expect([...file.gaps!.values()]).toEqual([
      { id: 0, hidden: 26, down: false, up: true },
      { id: 1, hidden: 34, down: true, up: true },
      { id: 2, hidden: null, down: true, up: false },
    ]);
    // The lines are the diff's, with a header standing for the gap after the last hunk.
    expect(file.lines.slice(0, -1)).toEqual(diff.lines);
    expect(file.lines.at(-1)).toEqual({ kind: "hunk", text: "" });
  });

  it("knows how long the last gap is from the whole file", () => {
    const file = expandFile(diff, whole);
    expect(file.gaps!.get(file.lines.length - 1)).toEqual({ id: 2, hidden: 27, down: true, up: false });
  });

  it("shows lines downwards and upwards with their numbers on both sides", () => {
    let expansion: Expansion = expandGap(undefined, 1, "down");
    expansion = expandGap(expansion, 1, "up");
    const file = expandFile(diff, whole, expansion);
    const shown = view(file);
    const hunk1 = shown.indexOf(" 33/33");
    expect(shown.slice(hunk1, hunk1 + 3)).toEqual([" 33/33", " 34/34", " 35/35"]);
    // 34 hidden, 20 shown under the first hunk, and the 14 left all shown over the second.
    expect(shown[hunk1 + 20]).toBe(" 53/53");
    expect(shown[hunk1 + 21]).toBe(" 54/54");
    expect(shown).not.toContain("gap1:0");
    expect(shown.filter((line) => line.startsWith("gap") || line === "hunk")).toEqual(["gap0:26", "gap2:27"]);
    // Past the added line the old and new numbers differ by one.
    const tail = expandFile(diff, whole, expandGap(undefined, 2, "down"));
    expect(view(tail).slice(-21)).toEqual([...Array.from({ length: 20 }, (_, at) => ` ${74 + at}/${75 + at}`), "gap2:7"]);
  });

  it("shows a whole gap and drops its header", () => {
    const file = expandFile(diff, whole, expandGap(undefined, 0, "all"));
    const shown = view(file);
    expect(shown.slice(0, 3)).toEqual([" 1/1", " 2/2", " 3/3"]);
    expect(shown[25]).toBe(" 26/26");
    expect(shown[26]).toBe(" 27/27");
  });

  it("shows nothing it cannot read yet, and keeps the gap", () => {
    const file = expandFile(diff, undefined, expandGap(undefined, 0, "all"));
    expect(file.gaps!.get(0)).toEqual({ id: 0, hidden: 26, down: false, up: true });
  });

  it("returns the same file for the same inputs", () => {
    const expansion = expandGap(undefined, 0, "up");
    expect(expandFile(diff, whole, expansion)).toBe(expandFile(diff, whole, expansion));
  });

  it("leaves new, deleted and binary files alone", () => {
    const added = parseDiff("diff --git a/n b/n\nnew file mode 100644\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+x\n")[0]!;
    expect(expandFile(added)).toBe(added);
  });

  it("has no gap before a hunk at the top of the file", () => {
    const top = parseDiff("--- a/t\n+++ b/t\n@@ -1,2 +1,2 @@\n-a\n+b\n c\n")[0]!;
    const file = expandFile(top);
    expect(view(file)).toEqual(["hunk", "-1/", "+/1", " 2/2", "gap1:null"]);
  });
});

describe("gapActions", () => {
  it("offers both ways and all on a long gap, one button on a short one", () => {
    expect(gapActions({ id: 1, hidden: 40, down: true, up: true })).toEqual(["down", "up", "all"]);
    expect(gapActions({ id: 0, hidden: 40, down: false, up: true })).toEqual(["up", "all"]);
    expect(gapActions({ id: 2, hidden: null, down: true, up: false })).toEqual(["down", "all"]);
    expect(gapActions({ id: 1, hidden: EXPAND_STEP, down: true, up: true })).toEqual(["all"]);
  });
});
