// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { type Inspected, callOf, inspectAt, scrollAt, sourceAt } from "./inspect.cjs";

/** jsdom lays nothing out: the element under every point is the one named. */
function pointAt(selector: string): void {
  document.elementFromPoint = () => document.querySelector(selector);
}

/** As the page runs it: only the text of the function goes there. */
const inPage = <T>(asked: (...args: number[]) => T): T => (0, eval)(callOf(asked, 0.5, 0.5)) as T;
const inspect = (selector: string): Inspected => {
  pointAt(selector);
  return inPage(inspectAt)!;
};

beforeEach(() => {
  // Not in jsdom; enough for the names here.
  Object.assign(globalThis, { CSS: { escape: (text: string) => text.replace(/[^\w-]/g, (sign) => `\\${sign}`) } });
  document.body.innerHTML = `
    <main><table><tbody>
      <tr><td>One</td><td><span class="status">Paid</span></td></tr>
      <tr><td>Two</td><td><span class="status late">Over
         due</span></td></tr>
    </tbody></table>
    <button class="new-invoice" style="color: rgb(1, 2, 3)">New invoice</button>
    <button id="save">Save</button>
    <input type="password" placeholder="Password" value="hunter2">
    </main>`;
});

describe("inspectAt", () => {
  it("gives a selector that finds the element and only it", () => {
    for (const target of ["tr:nth-of-type(2) .status", "tr:first-of-type td", ".new-invoice", "#save", "main", "body"]) {
      const { selector } = inspect(target);
      expect([...document.querySelectorAll(selector)], selector).toEqual([document.querySelector(target)]);
    }
    expect(inspect(".new-invoice").selector).toBe("button.new-invoice");
    expect(inspect("#save").selector).toBe("#save");
  });

  it("describes the element", () => {
    const found = inspect(".late");
    expect(found).toMatchObject({ label: "span.status.late", text: "Over due" });
    expect(inspect(".new-invoice").styles.color).toBe("rgb(1, 2, 3)");
  });

  it("does not tell what was typed", () => {
    const found = inspect("input");
    expect(found).toMatchObject({ text: "Password", field: true });
    expect(JSON.stringify(found)).not.toContain("hunter2");
  });

  it("cuts whatever the page makes long", () => {
    const button = document.querySelector(".new-invoice")!;
    button.textContent = "x".repeat(100_000);
    button.className = Array.from({ length: 50 }, (_, index) => `c${index}`).join(" ");
    button.id = "i".repeat(10_000);
    expect(JSON.stringify(inspect("main button")).length).toBeLessThan(2500);
  });

  it("finds nothing where there is nothing", () => {
    pointAt("video");
    expect(inPage(inspectAt)).toBeNull();
    expect(inPage(sourceAt)).toBeNull();
  });
});

describe("sourceAt", () => {
  const mark = (marks: Record<string, unknown>) => {
    Object.assign(document.querySelector(".new-invoice")!, marks);
    pointAt(".new-invoice");
    return inPage(sourceAt);
  };

  it("reads what development builds of the frameworks leave", () => {
    expect(mark({ __reactFiber$a1: { _debugSource: { fileName: "/w/src/Invoices.tsx" } } })).toBe("/w/src/Invoices.tsx");
    document.querySelector(".new-invoice")!.outerHTML = "<button class=new-invoice></button>";
    expect(mark({ __vueParentComponent: { type: { __file: "/w/src/Bar.vue" } } })).toBe("/w/src/Bar.vue");
    expect(mark({ __svelte_meta: { loc: { file: "src/Bar.svelte" } } })).toBe("src/Bar.svelte");
  });

  it("reads React 19's stack past the libraries", () => {
    const stack = [
      "Error: react-stack-top-frame",
      "    at exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react.js?v=1:2:3)",
      "    at Invoices (http://localhost:5173/src/pages/Invoices.tsx?t=17:20:5)",
    ].join("\n");
    expect(mark({ __reactFiber$a1: { _debugStack: { stack } } })).toBe("/src/pages/Invoices.tsx");
  });

  it("says nothing for a production build", () => {
    expect(mark({ __reactFiber$a1: { return: null } })).toBeNull();
  });
});

it("scrolls what holds the element", () => {
  const main = document.querySelector("main")!;
  main.style.overflowY = "auto";
  main.scrollBy = ((to: ScrollToOptions) => void (main.scrollTop += to.top ?? 0)) as typeof main.scrollBy;
  pointAt(".new-invoice");
  (0, eval)(callOf(scrollAt, 0, 0, 0, 40));
  expect(main.scrollTop).toBe(40);
});

it("sends only numbers to the page", () => {
  expect(() => callOf(inspectAt, Number.NaN, 0)).toThrow();
  expect(() => callOf(inspectAt, "1);alert(1" as never)).toThrow();
});
