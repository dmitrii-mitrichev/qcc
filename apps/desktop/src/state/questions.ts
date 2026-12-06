// Answers to questions an agent asked together, while the user is still giving them.
import type { InteractionResolution, Question, QuestionAnswer } from "../api/protocol.gen";

/** What the user has given for one question so far. */
export type Draft = { selected: string[]; text: string };

export const emptyDraft: Draft = { selected: [], text: "" };

export function drafts(questions: Question[]): Draft[] {
  return questions.map(() => emptyDraft);
}

export function isAnswered(question: Question, draft: Draft): boolean {
  return draft.selected.length > 0 || (question.allow_text === true && draft.text.trim() !== "");
}

export function allAnswered(questions: Question[], given: Draft[]): boolean {
  return questions.every((question, at) => isAnswered(question, given[at] ?? emptyDraft));
}

/** With one choice allowed, an option and the user's own words replace each other. */
export function choose(question: Question, draft: Draft, optionId: string): Draft {
  if (!question.multi_select) return { selected: [optionId], text: "" };
  const selected = draft.selected.includes(optionId)
    ? draft.selected.filter((id) => id !== optionId)
    : [...draft.selected, optionId];
  // In the order they were offered, so the answer reads like the question.
  const order = (question.options ?? []).map((option) => option.id);
  selected.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return { ...draft, selected };
}

export function write(question: Question, draft: Draft, text: string): Draft {
  if (question.multi_select || text.trim() === "") return { ...draft, text };
  return { selected: [], text };
}

export function resolution(given: Draft[]): InteractionResolution {
  return {
    type: "answers",
    answers: given.map((draft) => ({ selected: draft.selected, text: draft.text.trim() || null })),
  };
}

/** The labels of the chosen options, then the user's own words. */
export function answerText(question: Question, answer: QuestionAnswer): string {
  const labels = (answer.selected ?? []).map(
    (id) => (question.options ?? []).find((option) => option.id === id)?.label ?? id,
  );
  const text = answer.text?.trim();
  return [...labels, ...(text ? [text] : [])].join(", ");
}

/** A question's short name: its header, or else its text. */
export function questionName(question: Question): string {
  return question.header?.trim() || question.question;
}

/** One line for answered questions: each name with its answer. */
export function answersSummary(questions: Question[], answers: QuestionAnswer[]): string {
  const [only] = questions;
  if (only && questions.length === 1 && answers[0]) return answerText(only, answers[0]);
  return questions
    .map((question, at) => `${questionName(question)}: ${answers[at] ? answerText(question, answers[at]) : "—"}`)
    .join(" · ");
}

/**
 * The steps of the card: one per question and, when there are several, a last one
 * to look the answers over and send them.
 */
export function stepCount(questions: Question[]): number {
  return questions.length > 1 ? questions.length + 1 : questions.length;
}

/** Rows a question's list can highlight: its options, then the field for own words. */
export function rowCount(question: Question): number {
  return (question.options ?? []).length + (question.allow_text ? 1 : 0);
}

export type KeyAction =
  | { type: "move"; by: number }
  | { type: "step"; by: number }
  | { type: "pick"; row: number }
  | { type: "confirm" }
  | { type: "none" };

/**
 * What a key does on the card (not inside the field for own words): arrows move
 * through the options, ←/→ and Tab go between questions, a digit picks its row,
 * Space picks the highlighted row and Enter confirms.
 */
export function keyAction(key: string, shift: boolean, highlighted: number): KeyAction {
  switch (key) {
    case "ArrowDown":
      return { type: "move", by: 1 };
    case "ArrowUp":
      return { type: "move", by: -1 };
    case "ArrowRight":
      return { type: "step", by: 1 };
    case "ArrowLeft":
      return { type: "step", by: -1 };
    case "Tab":
      return { type: "step", by: shift ? -1 : 1 };
    case " ":
      return { type: "pick", row: highlighted };
    case "Enter":
      return { type: "confirm" };
  }
  if (/^[1-9]$/.test(key)) return { type: "pick", row: Number(key) - 1 };
  return { type: "none" };
}
