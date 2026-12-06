import { describe, expect, it } from "vitest";

import type { Question } from "../api/protocol.gen";
import {
  allAnswered,
  answersSummary,
  choose,
  drafts,
  emptyDraft,
  keyAction,
  resolution,
  rowCount,
  stepCount,
  write,
} from "./questions";

const option = (id: string) => ({ id, label: id.toUpperCase() });
const single: Question = { header: "One", question: "Which one?", options: [option("a"), option("b")], allow_text: true };
const many: Question = {
  header: "Many",
  question: "Which ones?",
  options: [option("a"), option("b"), option("c")],
  multi_select: true,
  allow_text: true,
};
const strict: Question = { question: "Strict?", options: [option("y"), option("n")] };

describe("questions", () => {
  it("a single choice replaces the last one and the user's own words", () => {
    let draft = write(single, emptyDraft, "mine");
    draft = choose(single, draft, "a");
    expect(draft).toEqual({ selected: ["a"], text: "" });
    expect(choose(single, draft, "b")).toEqual({ selected: ["b"], text: "" });
    expect(write(single, draft, "other")).toEqual({ selected: [], text: "other" });
  });

  it("several choices toggle, keep the offered order and go along with words", () => {
    let draft = choose(many, emptyDraft, "c");
    draft = choose(many, draft, "a");
    draft = write(many, draft, "and d");
    expect(draft).toEqual({ selected: ["a", "c"], text: "and d" });
    expect(choose(many, draft, "c").selected).toEqual(["a"]);
  });

  it("can be sent once every question has an answer", () => {
    const questions = [single, many, strict];
    let given = drafts(questions);
    expect(allAnswered(questions, given)).toBe(false);
    given = [write(single, emptyDraft, "  "), choose(many, emptyDraft, "b"), choose(strict, emptyDraft, "y")];
    expect(allAnswered(questions, given)).toBe(false);
    given[0] = write(single, emptyDraft, " mine ");
    expect(allAnswered(questions, given)).toBe(true);
    // Words do not answer a question that takes only its options.
    expect(allAnswered([strict], [write(strict, emptyDraft, "maybe")])).toBe(false);

    expect(resolution(given)).toEqual({
      type: "answers",
      answers: [
        { selected: [], text: "mine" },
        { selected: ["b"], text: null },
        { selected: ["y"], text: null },
      ],
    });
  });

  it("sums up the answers by question", () => {
    const several = { selected: ["a", "c"], text: "d" };
    const answers = [{ selected: ["b"] }, several, { selected: ["n"] }];
    expect(answersSummary([single, many, strict], answers)).toBe("One: B · Many: A, C, d · Strict?: N");
    expect(answersSummary([many], [several])).toBe("A, C, d");
  });

  it("has a step to send from only when several questions are asked", () => {
    expect(stepCount([single])).toBe(1);
    expect(stepCount([single, many])).toBe(3);
    expect(rowCount(single)).toBe(3);
    expect(rowCount(strict)).toBe(2);
  });

  it("maps keys to what they do", () => {
    expect(keyAction("ArrowDown", false, 0)).toEqual({ type: "move", by: 1 });
    expect(keyAction("Tab", true, 0)).toEqual({ type: "step", by: -1 });
    expect(keyAction("ArrowRight", false, 0)).toEqual({ type: "step", by: 1 });
    expect(keyAction("3", false, 0)).toEqual({ type: "pick", row: 2 });
    expect(keyAction(" ", false, 1)).toEqual({ type: "pick", row: 1 });
    expect(keyAction("Enter", false, 0)).toEqual({ type: "confirm" });
    expect(keyAction("0", false, 0)).toEqual({ type: "none" });
  });
});
