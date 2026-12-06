import { describe, expect, it } from "vitest";

import { initialDialogFocus } from "./dialogFocus";

const popup = { id: "popup" } as unknown as HTMLElement;
const field = { id: "field" } as unknown as HTMLElement;

describe("initialDialogFocus", () => {
  it("focuses the dialog itself on a touch screen, even when a field is asked for", () => {
    expect(initialDialogFocus({ current: field }, popup, "", true)).toBe(popup);
    expect(initialDialogFocus(() => field, popup, "mouse", true)).toBe(popup);
    expect(initialDialogFocus(undefined, popup, "", true)).toBe(popup);
  });

  it("focuses the dialog itself when it was opened by a tap", () => {
    expect(initialDialogFocus({ current: field }, popup, "touch", false)).toBe(popup);
  });

  it("keeps the dialog's own choice with a mouse", () => {
    expect(initialDialogFocus({ current: field }, popup, "", false)).toBe(field);
    expect(initialDialogFocus((type) => (type === "keyboard" ? field : false), popup, "keyboard", false)).toBe(field);
    expect(initialDialogFocus(false, popup, "mouse", false)).toBe(false);
    expect(initialDialogFocus(undefined, popup, "mouse", false)).toBe(true);
  });
});
