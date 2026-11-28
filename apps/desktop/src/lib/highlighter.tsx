import * as React from "react"
import type { GrammarState, HighlighterCore } from "shiki/core"

import { createShiki, getLanguage, languages } from "./shiki"

/** A colored piece of a line: its text and the light and dark colors shiki gives it. */
export type HighlightToken = { content: string; style: React.CSSProperties }

/** The class that picks a token's light or dark color from its style. */
export const TOKEN_CLASS = "text-(--shiki-light) dark:text-(--shiki-dark)"

let highlighter: Promise<HighlighterCore> | undefined

// Shiki is loaded with the first highlighted block, so it stays out of the main chunk.
function getHighlighter() {
  highlighter ??= createShiki()
  return highlighter
}

// Loads a language and returns a highlighter for it, or null for a language
// that is not listed.
export async function loadHighlighter(language: string) {
  const lang = getLanguage(language)

  if (!lang) {
    return null
  }

  const shiki = await getHighlighter()

  if (lang !== "ansi" && !shiki.getLoadedLanguages().includes(lang)) {
    await shiki.loadLanguage(languages[lang])
  }

  return {
    // The colored pieces of each line, for a view that draws them itself (and
    // may cut them further, as the file viewer does for its decorations).
    tokens(code: string): HighlightToken[][] {
      return shiki
        .codeToTokens(code, {
          lang,
          themes: { light: "github-light", dark: "github-dark" },
          defaultColor: false,
        })
        .tokens.map((line) =>
          line.map((token) => ({ content: token.content, style: token.htmlStyle as React.CSSProperties }))
        )
    },
    // Returns one React node per line, and the grammar state after the last
    // line. Pass that state back to continue where the code left off.
    highlight(code: string, state?: GrammarState) {
      const tokenize = (text: string) =>
        shiki.codeToTokens(text, {
          lang,
          themes: { light: "github-light", dark: "github-dark" },
          defaultColor: false,
          grammarState: state,
        }).tokens

      // ANSI has no grammar state, so each line is tokenized on its own and
      // gets the same colors whether it arrives in one piece or streams.
      const tokens =
        lang === "ansi"
          ? code.split("\n").flatMap((line) => tokenize(line))
          : tokenize(code)

      return {
        lines: tokens.map((line) =>
          line.map((token, index) => (
            <span
              key={index}
              style={token.htmlStyle as React.CSSProperties}
              className={TOKEN_CLASS}
            >
              {token.content}
            </span>
          ))
        ),
        state: shiki.getLastGrammarState(tokens),
      }
    },
  }
}
