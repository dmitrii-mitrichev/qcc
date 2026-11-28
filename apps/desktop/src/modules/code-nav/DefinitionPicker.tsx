// The definitions a name has when there are several: a short list to pick from,
// filtered as you type, each with its path, line, kind and line of code.

import type { Definition } from "./definitions";
import {
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  Command as CommandRoot,
} from "@/components/ui/command";

export function DefinitionPicker({
  name,
  definitions,
  incomplete,
  pick,
  close,
}: {
  name: string;
  definitions: readonly Definition[];
  /** Not every file with the name was looked in. */
  incomplete: boolean;
  pick: (definition: Definition) => void;
  close: () => void;
}) {
  return (
    <CommandDialog
      open
      onOpenChange={(open) => !open && close()}
      title={`Definitions of ${name}`}
      description="Go to one of the definitions"
      className="sm:max-w-2xl"
    >
      <CommandRoot>
        <CommandInput placeholder={`${definitions.length} definitions of ${name}…`} />
        <CommandList>
          <CommandEmpty>None of them.</CommandEmpty>
          {definitions.map((definition) => (
            <CommandItem
              key={`${definition.path}:${definition.line}:${definition.start}`}
              value={`${definition.path}:${definition.line} ${definition.kind} ${definition.text}`}
              onSelect={() => {
                close();
                pick(definition);
              }}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="diff-path min-w-0 flex-1 truncate">
                    {definition.path}:{definition.line}
                  </span>
                  <span className="flex-none text-xs text-muted-foreground">{definition.kind}</span>
                </span>
                <code className="truncate font-[family-name:var(--mono)] text-xs text-muted-foreground">
                  {definition.text.trim()}
                </code>
              </span>
            </CommandItem>
          ))}
        </CommandList>
        {incomplete && (
          <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">
            Only the likeliest files were looked in.
          </p>
        )}
      </CommandRoot>
    </CommandDialog>
  );
}
