import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { type PageState, pageOf } from "../../api/browser";
import { type PageId, pageRef } from "../../state/browser";
import { setTools } from "./pages";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";

export function FindBar({ id, found }: { id: PageId; found: PageState["found"] }) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    return () => void pageOf(pageRef(id)).find("").catch(() => {});
  }, [id]);
  const step = (forward: boolean) => text !== "" && void pageOf(pageRef(id)).find(text, { forward, next: true });
  return (
    <InputGroup className="absolute top-2 right-2 w-72 max-w-[calc(100%-1rem)] bg-popover shadow-md dark:bg-popover" role="search">
      <InputGroupInput
        ref={input}
        aria-label="Find on page"
        placeholder="Find on page"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          void pageOf(pageRef(id)).find(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          step(!event.shiftKey);
        }}
      />
      <InputGroupAddon align="inline-end" className="gap-0.5">
        {text !== "" && found && (
          <span className="pr-1 text-xs font-normal tabular-nums" role="status">
            {found.total === 0 ? "No matches" : `${found.active}/${found.total}`}
          </span>
        )}
        <InputGroupButton size="icon-xs" title="Previous (Shift+Enter)" onClick={() => step(false)}>
          <ChevronUpIcon />
        </InputGroupButton>
        <InputGroupButton size="icon-xs" title="Next (Enter)" onClick={() => step(true)}>
          <ChevronDownIcon />
        </InputGroupButton>
        <InputGroupButton size="icon-xs" title="Close (Esc)" onClick={() => setTools(id, { finding: false })}>
          <XIcon />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
