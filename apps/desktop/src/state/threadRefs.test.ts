import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";

import { hasThreadId, mapThreadIds, rehypeThreadRefs, splitThreadIds } from "./threadRefs";

const ID = "thr_01a24b7a37657292b2f2d8fc7e7ae1fe";
const OTHER = "thr_019a0000000070008000000000000001";

describe("thread ids in text", () => {
  it("cuts the text around each id", () => {
    expect(splitThreadIds(`spawned ${ID}.`)).toEqual(["spawned ", { thread: ID }, "."]);
    expect(splitThreadIds(`${ID}\tidle\n${OTHER}\tactive`)).toEqual([
      { thread: ID },
      "\tidle\n",
      { thread: OTHER },
      "\tactive",
    ]);
    expect(splitThreadIds(ID)).toEqual([{ thread: ID }]);
    expect(splitThreadIds(`(${ID})`)).toEqual(["(", { thread: ID }, ")"]);
    expect(splitThreadIds(`--parent=${ID}`)).toEqual(["--parent=", { thread: ID }]);
  });

  it("gives a text without ids back as itself", () => {
    expect(splitThreadIds("")).toEqual([""]);
    expect(splitThreadIds("no ids here")).toEqual(["no ids here"]);
    expect(hasThreadId("no ids here")).toBe(false);
    expect(hasThreadId(`see ${ID}`)).toBe(true);
  });

  it("takes only a whole id, outside paths and words", () => {
    for (const text of [
      "thr_01a24b7a",
      `${ID}0`,
      `x${ID}`,
      `thr_01A24B7A37657292B2F2D8FC7E7AE1FE`,
      `/data/attachments/${ID}/a.png`,
      `${ID}/notes.md`,
      "thr_b",
    ]) {
      expect(splitThreadIds(text), text).toEqual([text]);
    }
  });
});

describe("thread ids in highlighted lines", () => {
  const link = (thread: string, key: string) => createElement("a", { key, href: `#${thread}` }, thread);

  it("links ids inside the spans of a line", () => {
    const line = [
      createElement("span", { key: 0, style: { color: "red" } }, "spawned "),
      createElement("span", { key: 1 }, `${ID} (idle)`),
    ];
    expect(renderToStaticMarkup(createElement("div", null, mapThreadIds(line, link)))).toBe(
      `<div><span style="color:red">spawned </span><span><a href="#${ID}">${ID}</a> (idle)</span></div>`,
    );
    expect(renderToStaticMarkup(createElement("div", null, mapThreadIds(`${ID} ${OTHER}`, link)))).toBe(
      `<div><a href="#${ID}">${ID}</a> <a href="#${OTHER}">${OTHER}</a></div>`,
    );
  });

  it("gives back what holds no id untouched", () => {
    const span = createElement("span", null, "no ids");
    expect(mapThreadIds(span, link)).toBe(span);
    expect(mapThreadIds("plain", link)).toBe("plain");
    expect(mapThreadIds(null, link)).toBe(null);
  });
});

function render(markdown: string): string {
  return renderToStaticMarkup(
    createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeThreadRefs] }, markdown),
  );
}

const REF = `<span data-thread-ref="${ID}">${ID}</span>`;

describe("thread ids in markdown", () => {
  it("marks ids in prose, inline code and code blocks", () => {
    expect(render(`Started **${ID}** for the docs.`)).toBe(`<p>Started <strong>${REF}</strong> for the docs.</p>`);
    expect(render(`Run \`qcc thread wait ${ID}\``)).toBe(`<p>Run <code>qcc thread wait ${REF}</code></p>`);
    expect(render("```\n" + `${ID}  idle  Docs\n` + "```")).toBe(`<pre><code>${REF}  idle  Docs\n</code></pre>`);
  });

  it("makes inline code holding one whole id a mention of its own", () => {
    const LONE = `<span data-thread-ref="${ID}" data-thread-ref-code="true">${ID}</span>`;
    expect(render(`Spawned \`${ID}\`.`)).toBe(`<p>Spawned ${LONE}.</p>`);
    expect(render(`Spawned \`\` ${ID}  \`\`.`)).toBe(`<p>Spawned ${LONE}.</p>`);
    expect(render(`\`${ID} ${OTHER}\``)).toBe(
      `<p><code>${REF} <span data-thread-ref="${OTHER}">${OTHER}</span></code></p>`,
    );
    expect(render("`thr_01a24b7a`")).toBe("<p><code>thr_01a24b7a</code></p>");
    expect(render(`\`/tmp/${ID}\``)).toBe(`<p><code>/tmp/${ID}</code></p>`);
    expect(render("```\n" + `${ID}\n` + "```")).toBe(`<pre><code>${REF}\n</code></pre>`);
  });

  it("leaves links and mermaid diagrams alone", () => {
    expect(render(`[the child](https://example.com/${ID})`)).toBe(
      `<p><a href="https://example.com/${ID}">the child</a></p>`,
    );
    expect(render(`[${ID}](#x)`)).toBe(`<p><a href="#x">${ID}</a></p>`);
    const diagram = "```mermaid\n" + `graph TD; ${ID} --> b\n` + "```";
    expect(render(diagram)).not.toContain("data-thread-ref");
  });

  it("changes nothing in markdown without ids", () => {
    const text = "# Title\n\n- a `b` [c](https://d.e)\n\n| x | y |\n| - | - |\n| 1 | 2 |";
    expect(render(text)).toBe(
      renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, text)),
    );
  });
});
