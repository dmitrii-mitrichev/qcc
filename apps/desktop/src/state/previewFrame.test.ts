// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { FRAME_SHELL, isFrameShell, morphPage, parsePage } from "./previewFrame";

function shell(): Document {
  return new DOMParser().parseFromString(FRAME_SHELL, "text/html");
}

function policies(doc: Document): Element[] {
  return [...doc.querySelectorAll('meta[http-equiv="Content-Security-Policy"]')];
}

describe("parsePage", () => {
  it("drops what could act on the frame", () => {
    const page = parsePage(
      `<html><head><meta http-equiv="refresh" content="0;url=https://example.com">` +
        `<meta http-equiv="Content-Security-Policy" content="default-src *"><base href="https://example.com/">` +
        `<script>document.body.style.background = "red"</script><style>p { color: blue }</style></head>` +
        `<body onload="x()"><img src="x" onerror="document.body.style.background='red'"><p onclick="y()">hi</p>` +
        `<meta http-equiv="refresh" content="0"></body></html>`,
    );
    expect(page.querySelectorAll("script, base, meta[http-equiv]")).toHaveLength(0);
    expect([...page.querySelectorAll("*")].flatMap((element) => element.getAttributeNames()).filter((name) => name.startsWith("on"))).toEqual([]);
    expect(page.querySelector("style")?.textContent).toBe("p { color: blue }");
    expect(page.querySelector("p")?.textContent).toBe("hi");
  });
});

describe("morphPage", () => {
  it("keeps the frame's policy first and alone, whatever the page brings", () => {
    const doc = shell();
    const policy = doc.head.firstElementChild;
    morphPage(doc, `<head><meta http-equiv="Content-Security-Policy" content="default-src *"><meta charset="utf-8"></head><p>a</p>`, false);
    morphPage(doc, `<head><title>t</title><style>p{}</style></head><p>a</p><p>b</p>`, true);
    morphPage(doc, `<p>only body</p>`, true);
    expect(doc.head.firstElementChild).toBe(policy);
    expect(policies(doc)).toEqual([policy]);
    expect(isFrameShell(doc)).toBe(true);
  });

  it("brings the head's styles along with the body", () => {
    const doc = shell();
    morphPage(doc, `<html lang="en"><head><style>p { color: red }</style></head><body class="x"><p>a</p></body></html>`, false);
    expect(doc.documentElement.lang).toBe("en");
    expect(doc.body.className).toBe("x");
    expect([...doc.head.querySelectorAll("style:not([data-qcc-frame])")].map((style) => style.textContent)).toEqual(["p { color: red }"]);
    morphPage(doc, `<head><style>p { color: blue }</style></head><body><p>a</p></body>`, false);
    expect([...doc.head.querySelectorAll("style:not([data-qcc-frame])")].map((style) => style.textContent)).toEqual(["p { color: blue }"]);
    expect(doc.documentElement.hasAttribute("lang")).toBe(false);
  });

  it("keeps the nodes already shown as text streams in", () => {
    const doc = shell();
    morphPage(doc, `<h1>Title</h1><p>Hel`, false);
    const title = doc.querySelector("h1");
    const paragraph = doc.querySelector("p");
    morphPage(doc, `<h1>Title</h1><p>Hello</p><ul><li>one</li>`, true);
    expect(doc.querySelector("h1")).toBe(title);
    expect(doc.querySelector("p")).toBe(paragraph);
    expect(paragraph?.textContent).toBe("Hello");
    expect(doc.querySelectorAll("li")).toHaveLength(1);
  });

  it("lets only new nodes enter, each once and not inside another new one", () => {
    const doc = shell();
    morphPage(doc, `<h1>Title</h1>`, true);
    morphPage(doc, `<h1>Title</h1><ul><li>one</li><li>two</li></ul>`, true);
    expect(doc.querySelector("h1")?.hasAttribute("data-qcc-enter")).toBe(true);
    expect(doc.querySelector("ul")?.hasAttribute("data-qcc-enter")).toBe(true);
    expect(doc.querySelectorAll("li[data-qcc-enter]")).toHaveLength(0);
    morphPage(doc, `<h1>Title!</h1><ul><li>one</li><li>two</li></ul><p>three</p>`, false);
    expect(doc.querySelector("ul")?.hasAttribute("data-qcc-enter")).toBe(true);
    expect(doc.querySelector("p")?.hasAttribute("data-qcc-enter")).toBe(false);
  });

  it("inserts scripts and handlers of the page nowhere", () => {
    const doc = shell();
    morphPage(doc, `<p>a</p>`, false);
    morphPage(doc, `<p>a</p><script>alert(1)</script><img src="x" onerror="alert(1)"><div onmouseover="alert(1)">b</div>`, true);
    expect(doc.querySelectorAll("script")).toHaveLength(0);
    expect(doc.querySelector("img")?.hasAttribute("onerror")).toBe(false);
    expect(doc.querySelector("div")?.hasAttribute("onmouseover")).toBe(false);
  });
});

describe("isFrameShell", () => {
  it("knows the frame's shell from any other document", () => {
    expect(isFrameShell(shell())).toBe(true);
    expect(isFrameShell(null)).toBe(false);
    expect(isFrameShell(new DOMParser().parseFromString("<p>x</p>", "text/html"))).toBe(false);
  });
});
