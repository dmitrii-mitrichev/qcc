// Over the conversation there is no bar unless the user has put blocks beside it (`thread.tabs`).

import type { ThreadId } from "../api/protocol.gen";
import { store } from "../state/store";
import { BlockMenu } from "../ui/blocks";
import type { Block } from "../ui/registry";
import { TabStrip } from "./TabStrip";
import { TabsTrigger } from "@/components/ui/tabs";

export function ThreadTabBar({ threadId, blocks, active }: { threadId: ThreadId; blocks: readonly Block[]; active: string }) {
  return (
    <TabStrip active={active} count={blocks.length} show={(id) => store().showCentre(threadId, id)} className="border-b px-4" list="h-10 w-full">
      {blocks.map((block) => (
        <BlockMenu
          key={block.id}
          block={block}
          render={<TabsTrigger value={block.id} data-tab-id={block.id} className="flex-none px-2.5 after:bg-primary" />}
        >
          {block.title}
        </BlockMenu>
      ))}
    </TabStrip>
  );
}
