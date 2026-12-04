import { ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from "lucide-react";
import type { RefObject } from "react";

import type { SearchResult } from "../../state/diffSearch";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from "@/components/ui/input-group";

function countText(result: SearchResult, current: number, query: string): string {
  const total = result.hits.length;
  if (!query) return "";
  if (total === 0) return result.unread > 0 ? "Searching…" : "No results";
  const more = result.capped || result.unread > 0 ? "+" : "";
  return `${(current + 1).toLocaleString()} of ${total.toLocaleString()}${more}`;
}

/** Enter goes to the next match, Shift+Enter to the one before, Escape closes. */
export function ChangesSearch({
  input,
  query,
  setQuery,
  result,
  current,
  step,
  close,
}: {
  input: RefObject<HTMLInputElement | null>;
  query: string;
  setQuery: (query: string) => void;
  result: SearchResult;
  current: number;
  step: (by: 1 | -1) => void;
  close: () => void;
}) {
  const none = result.hits.length === 0;
  const title =
    result.unread > 0
      ? `${result.unread.toLocaleString()} more ${result.unread === 1 ? "file is" : "files are"} being read`
      : result.capped
        ? "Too many matches: only the first are counted"
        : undefined;
  return (
    <div className="flex flex-none items-center border-b bg-muted px-3 py-1.5">
      <InputGroup className="h-7 max-w-md bg-background">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          ref={input}
          autoFocus
          placeholder="Find in changes"
          aria-label="Find in changes"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              step(event.shiftKey ? -1 : 1);
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
          }}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupText className="text-xs tabular-nums whitespace-nowrap" title={title} aria-live="polite">
            {countText(result, current, query)}
          </InputGroupText>
          <InputGroupButton size="icon-xs" title="Previous match (Shift+Enter)" aria-label="Previous match" disabled={none} onClick={() => step(-1)}>
            <ChevronUpIcon />
          </InputGroupButton>
          <InputGroupButton size="icon-xs" title="Next match (Enter)" aria-label="Next match" disabled={none} onClick={() => step(1)}>
            <ChevronDownIcon />
          </InputGroupButton>
          <InputGroupButton size="icon-xs" title="Close (Escape)" aria-label="Close the search" onClick={close}>
            <XIcon />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}
