// The symbols of a file the viewer shows (its functions, types, constants, …, as
// tree-sitter's tags see them), in a list from a button in the viewer's header:
// filtered as you type, nested as the code is, a pick going to its line.

import { ListTreeIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { openFile } from "../../ui/kit";
import type { FileContext } from "../../ui/registry";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Tag } from "@/lib/tagsProtocol";
import { fileTags, parses } from "@/lib/tagsClient";

/** Only a file shown as source, in a language there is a grammar for, has an outline. */
export const hasOutline = ({ document }: FileContext) => document !== undefined && parses(document.language);

type Read = { state: "reading" } | { state: "read"; tags: readonly Tag[] } | { state: "failed" };

export function OutlineButton({ thread, document }: FileContext) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<Read>({ state: "reading" });

  // Parsed when the list opens, again when the file changes while it is open.
  useEffect(() => {
    if (!open || !document) return;
    let current = true;
    setRead((before) => (before.state === "read" ? before : { state: "reading" }));
    fileTags(document.language, document.path, document.lines.join("\n")).then(
      (tags) => current && setRead(tags ? { state: "read", tags } : { state: "failed" }),
      () => current && setRead({ state: "failed" }),
    );
    return () => {
      current = false;
    };
  }, [open, document]);

  if (!document) return null;
  const go = (tag: Tag) => {
    setOpen(false);
    openFile(thread.id, { path: document.path, line: tag.line });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="ghost" size="icon-xs" title="Outline: the file's symbols" />}>
        <ListTreeIcon />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-0">
        <Command>
          <CommandInput placeholder="Go to a symbol…" />
          <CommandList className="max-h-[60vh]">
            <CommandEmpty>
              {read.state === "reading"
                ? "Reading…"
                : read.state === "failed"
                  ? "Could not parse the file."
                  : read.tags.length === 0
                    ? "No symbols."
                    : "No matching symbol."}
            </CommandEmpty>
            {read.state === "read" &&
              read.tags.map((tag) => (
                <CommandItem
                  key={`${tag.line}:${tag.start}`}
                  value={`${tag.label ?? tag.name} ${tag.line}:${tag.start}`}
                  keywords={[tag.kind]}
                  onSelect={() => go(tag)}
                  className="gap-2"
                >
                  <span
                    className="min-w-0 flex-1 truncate font-[family-name:var(--mono)] text-xs"
                    style={{ paddingLeft: `${Math.min(tag.depth, 6) * 12}px` }}
                  >
                    {tag.label ?? tag.name}
                  </span>
                  <span className="flex-none text-xs text-muted-foreground">{tag.kind}</span>
                  <span className="flex-none text-xs text-muted-foreground tabular-nums">{tag.line}</span>
                </CommandItem>
              ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
