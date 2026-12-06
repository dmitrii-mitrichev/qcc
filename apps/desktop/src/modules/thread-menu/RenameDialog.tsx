import { useState } from "react";

import type { Thread } from "../../api/protocol.gen";
import { store } from "../../state/store";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";

export function RenameDialog({ thread, close }: { thread: Thread; close: () => void }) {
  const [title, setTitle] = useState(thread.title ?? "");
  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void store().rename(thread.id, title).then((done) => done && close());
          }}
        >
          <SheetHeader>
            <SheetTitle>Rename thread</SheetTitle>
          </SheetHeader>
          <Input aria-label="Name" value={title} autoFocus onChange={(event) => setTitle(event.target.value)} />
          <SheetFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={!title.trim()}>
              Rename
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
