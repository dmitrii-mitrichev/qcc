import { CornerDownLeftIcon, XIcon } from "lucide-react";

import { type PageState, pageOf } from "../../api/browser";
import { type PageId, hostOf, pageRef } from "../../state/browser";
import { addPageCard } from "../../state/threadNotes";
import { plural } from "../../util/format";
import { countProblems } from "./BrowserPanel";
import { setTools } from "./pages";
import { Button } from "@/components/ui/button";

type Problem = PageState["problems"][number];

function send(page: PageState, problems: readonly Problem[]): void {
  const errors = problems.map(({ text, where, count }) => ({ text, where, count }));
  const count = problems.reduce((sum, problem) => sum + problem.count, 0);
  addPageCard(page.thread, { kind: "errors", tab: page.page, url: page.url, errors }, `${plural(count, "error")} · ${hostOf(page.url)}`, "", true);
}

/** Errors of the page's console and requests that failed, over its lower part. */
export function ErrorList({ id, page }: { id: PageId; page: PageState }) {
  const { problems } = page;
  return (
    <section aria-label="Console" className="absolute inset-x-0 bottom-0 flex max-h-3/5 flex-col border-t bg-popover text-sm shadow-lg">
      <header className="flex flex-none items-center gap-1 border-b py-1 pr-1.5 pl-3">
        <h3 className="min-w-0 flex-1 truncate font-medium">
          {problems.length === 0 ? "No errors" : plural(countProblems(page), "error")}
        </h3>
        {problems.length > 0 && (
          <>
            <Button variant="ghost" size="xs" onClick={() => void pageOf(pageRef(id)).clearProblems()}>
              Clear
            </Button>
            <Button variant="outline" size="xs" onClick={() => send(page, problems)}>
              Send to the agent
            </Button>
          </>
        )}
        <Button variant="ghost" size="icon-xs" title="Close" onClick={() => setTools(id, { errors: false })}>
          <XIcon />
        </Button>
      </header>
      {problems.length === 0 ? (
        <p className="px-3 py-3 text-xs text-muted-foreground">Console errors and failed requests of this page show here.</p>
      ) : (
        <ol className="min-h-0 overflow-y-auto">
          {problems.map((problem) => (
            <li key={problem.id} className="group/problem flex items-start gap-2 border-b px-3 py-1.5 last:border-b-0">
              <div className="min-w-0 flex-1 font-mono text-xs">
                <p className="line-clamp-4 wrap-anywhere whitespace-pre-wrap text-(--red)">
                  {problem.text}
                  {problem.count > 1 && <span className="ml-2 text-muted-foreground">×{problem.count}</span>}
                </p>
                {problem.where && (
                  <p className="truncate text-muted-foreground" title={problem.where}>
                    {problem.where}
                  </p>
                )}
              </div>
              <Button
                variant="ghost"
                size="icon-xs"
                title="Send this one to the agent"
                className="opacity-0 group-hover/problem:opacity-100 focus-visible:opacity-100"
                onClick={() => send(page, [problem])}
              >
                <CornerDownLeftIcon />
              </Button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
