import { ArrowUpRightIcon } from "lucide-react";

import { HANDED_BACK } from "../../../electron/shared.mjs";
import { pageQuoteName } from "../../state/notes";
import type { QuotedMessage } from "../../state/sentMessage";
import { revealEntry } from "../../state/threadNotes";
import { cn } from "@/lib/utils";

/** Where the last word starts; the end for one too long to hold together. */
function lastWord(quote: string): number {
  const start = quote.search(/\S+$/);
  return start === -1 || quote.length - start > 24 ? quote.length : start;
}

/** A message of quotes and answers, as pairs; what was typed besides them goes under a rule. */
export function SentPairs(props: { threadId: string; entryKey: string; message: QuotedMessage }) {
  const { threadId, entryKey, message } = props;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {message.pairs.map((pair, index) => (
        <div key={index} className="flex min-w-0 flex-col">
          {pageQuoteName(pair.quote) !== null ? (
            <PageQuoteLine quote={pair.quote} name={pageQuoteName(pair.quote)!} />
          ) : (
          <button
            type="button"
            data-slot="sent-quote"
            className="border-l-[3px] border-primary pl-2 text-left text-xs whitespace-pre-wrap text-muted-foreground select-text hover:text-foreground"
            title="Show where this is in the reply"
            onClick={() => {
              if (window.getSelection()?.isCollapsed === false) return;
              revealEntry(threadId, "", { quoted: { quote: pair.quote, before: entryKey } });
            }}
          >
            {pair.quote.slice(0, lastWord(pair.quote))}
            {/* The arrow must not wrap onto a line of its own. */}
            <span className="whitespace-nowrap">
              {pair.quote.slice(lastWord(pair.quote))}
              <ArrowUpRightIcon className="ml-1 inline size-3 align-[-1px]" aria-hidden />
            </span>
          </button>
          )}
          {pair.answer !== "" && <div className="pl-[11px] whitespace-pre-wrap">{pair.answer}</div>}
        </div>
      ))}
      {message.tail !== "" && <div className="border-t pt-3 whitespace-pre-wrap">{message.tail}</div>}
    </div>
  );
}

/** What was sent of a page in the browser: its name, and all of it on a click. */
function PageQuoteLine({ quote, name }: { quote: string; name: string }) {
  return (
    <details className="border-l-[3px] border-primary pl-2 text-xs text-muted-foreground">
      <summary
        className={cn("cursor-pointer truncate marker:content-none hover:text-foreground", name !== HANDED_BACK && "font-mono")}
        title="Show what was sent"
      >
        {name}
      </summary>
      <div className="mt-1 wrap-anywhere whitespace-pre-wrap">
        {/* Its first line is the name above. */}
        {name === HANDED_BACK ? quote.slice(quote.indexOf("\n") + 1) : quote}
      </div>
    </details>
  );
}
