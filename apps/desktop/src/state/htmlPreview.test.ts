import { describe, expect, it } from "vitest";

import { PREVIEW_SANDBOX, htmlBlockOpensAsPreview, isHtmlBlock, previewDocument, previewScale } from "./htmlPreview";

describe("PREVIEW_SANDBOX", () => {
  it("never lets the page run scripts, submit forms, open windows or navigate the app", () => {
    const tokens = PREVIEW_SANDBOX.split(/\s+/);
    for (const forbidden of ["allow-scripts", "allow-forms", "allow-popups", "allow-top-navigation", "allow-modals"]) {
      expect(tokens).not.toContain(forbidden);
    }
  });
});

describe("previewDocument", () => {
  it("puts the page under a policy without scripts or network", () => {
    const page = previewDocument("<p>hi</p>");
    expect(page).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none';/);
    expect(page).not.toMatch(/script-src/);
    expect(page.endsWith("<p>hi</p>")).toBe(true);
  });

  it("keeps the page's doctype first, so it stays in standards mode", () => {
    const page = previewDocument("\n<!DOCTYPE html>\n<html><body>x</body></html>");
    expect(page.startsWith("\n<!DOCTYPE html><meta http-equiv=")).toBe(true);
    expect(page.match(/doctype/gi)).toHaveLength(1);
  });
});

describe("html blocks", () => {
  it("knows an html block by its language", () => {
    expect(isHtmlBlock(["language-html"])).toBe(true);
    expect(isHtmlBlock("language-html")).toBe(true);
    expect(isHtmlBlock(["language-xml"])).toBe(false);
    expect(isHtmlBlock(undefined)).toBe(false);
  });

  it("opens a whole page or a marked block drawn and a snippet as code", () => {
    expect(htmlBlockOpensAsPreview("<!doctype html>\n<html></html>", undefined)).toBe(true);
    expect(htmlBlockOpensAsPreview("<!-- mockup -->\n<html lang=en>", undefined)).toBe(true);
    expect(htmlBlockOpensAsPreview('<div class="card">x</div>', "preview")).toBe(true);
    expect(htmlBlockOpensAsPreview('<div class="card">x</div>', undefined)).toBe(false);
    expect(htmlBlockOpensAsPreview("<header>x</header>", undefined)).toBe(false);
  });
});

describe("previewScale", () => {
  it("shrinks only a page wider than the column", () => {
    expect(previewScale(null, 500)).toBe(1);
    expect(previewScale(375, 500)).toBe(1);
    expect(previewScale(1000, 500)).toBe(0.5);
  });
});
