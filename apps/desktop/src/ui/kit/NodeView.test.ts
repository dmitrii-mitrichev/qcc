import { describe, expect, it } from "vitest";

import { fieldValues } from "./NodeView";

describe("plugin forms", () => {
  it("start from the values of their fields, nested ones too, but not another form's", () => {
    const tree = {
      type: "stack",
      children: [
        { type: "field", name: "title", value: "Port 8080" },
        { type: "row", children: [{ type: "field", name: "kind", value: "fact", options: [{ value: "fact" }] }] },
        { type: "field", name: "body" },
        { type: "form", children: [{ type: "field", name: "other", value: "x" }] },
        { type: "field", value: "no name" },
      ],
    };
    expect(fieldValues(tree)).toEqual({ title: "Port 8080", kind: "fact", body: "" });
  });
});
