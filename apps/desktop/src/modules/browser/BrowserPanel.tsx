import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CameraIcon,
  ChevronDownIcon,
  CodeXmlIcon,
  CopyIcon,
  EllipsisVerticalIcon,
  EraserIcon,
  ExternalLinkIcon,
  FrownIcon,
  GlobeIcon,
  LinkIcon,
  Maximize2Icon,
  Minimize2Icon,
  MonitorIcon,
  RotateCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  SquareMousePointerIcon,
  SunMoonIcon,
  TerminalIcon,
  UnplugIcon,
  XIcon,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";

import { type ColorScheme, type PageState, pageOf } from "../../api/browser";
import type { Thread } from "../../api/protocol.gen";
import { PAGE_SIZES, type PageSize, hostOf, mentionedPages, shortAddress, sizeLabel, toAddress } from "../../state/browser";
import { attachToComposer, insertIntoComposer } from "../../state/composerInput";
import { store, useApp } from "../../state/store";
import type { Timeline } from "../../state/timeline";
import { openExternal } from "../../ui/kit/openExternal";
import { type ThreadContext, ui } from "../../ui/registry";
import { copyText } from "../../util/clipboard";
import { errorMessage, plural } from "../../util/format";
import { takePicture } from "./capture";
import { AllowedSites } from "./SiteQuestion";
import { ProfileTag, useProfile } from "./profiles";
import { ADDRESS_FIELD, DEV_TOOLS_KEY, FIND_KEY, focusPage, useBrowserKeys } from "./keys";
import {
  BROWSER_BLOCK,
  clearData,
  fittedIn,
  hasView,
  leavePlace,
  openPage,
  savedPage,
  setScheme,
  setSize,
  setTools,
  showPlace,
  shownSize,
  toolsOf,
  usePages,
} from "./pages";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { cn } from "@/lib/utils";

/** Where the page is to stand; `PageLayer` puts it there by this name. */
export const PAGE_ANCHOR = "--qcc-browser-page";

/** The bar has room for everything from this width of its own on; below it the menu has the rest. */
const WIDE_ONLY = "@max-[480px]/browser:hidden";

const SCHEMES: Record<ColorScheme, string> = { system: "System", light: "Light", dark: "Dark" };

export function countProblems(page: PageState | undefined): number {
  return page?.problems.reduce((sum, problem) => sum + problem.count, 0) ?? 0;
}

export function BrowserPanel({ thread, timeline }: ThreadContext) {
  const url = usePages((state) => savedPage(state, thread.id).url);
  const page = usePages((state) => state.pages[thread.id]);
  const expanded = useApp((state) => state.expanded[thread.id] === BROWSER_BLOCK);
  const keys = useBrowserKeys(thread.id);
  return (
    <div className={cn("flex min-w-0 flex-1 flex-col", expanded ? "min-h-0" : "min-h-80")} onKeyDown={keys}>
      <Bar thread={thread} page={page} url={url} />
      <PagePlace thread={thread}>
        {url === "" ? (
          <NoPage thread={thread} timeline={timeline} />
        ) : page?.crashed ? (
          <Crashed thread={thread} />
        ) : page?.failure ? (
          <Failed thread={thread} failure={page.failure} />
        ) : null}
      </PagePlace>
    </div>
  );
}

/** Beside the composer there is no room for a page: the chip opens it over the thread. */
export function BrowserChip({ thread }: ThreadContext) {
  const expanded = useApp((state) => state.expanded[thread.id] === BROWSER_BLOCK);
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      title={expanded ? "Close the browser" : "Open the browser over the thread"}
      aria-pressed={expanded}
      className={cn("bg-card text-muted-foreground", expanded && PRESSED)}
      onClick={() => store().expandBlock(thread.id, expanded ? null : BROWSER_BLOCK)}
    >
      <GlobeIcon /> Browser
    </Button>
  );
}

/** The room the page has. What it holds is seen while the page is not. */
function PagePlace({ thread, children }: { thread: Thread; children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = place.current!;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      showPlace(thread, { width, height });
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(element);
    return () => {
      resized.disconnect();
      leavePlace(thread.id);
    };
  }, [thread.id, thread.project]);
  return (
    <div ref={place} className="flex min-h-0 flex-1 flex-col bg-background" style={{ anchorName: PAGE_ANCHOR } as CSSProperties}>
      {children}
    </div>
  );
}

function Bar({ thread, page, url }: { thread: Thread; page: PageState | undefined; url: string }) {
  const expanded = useApp((state) => state.expanded[thread.id] === BROWSER_BLOCK);
  const size = usePages((state) => shownSize(state, thread.id, expanded));
  const tools = usePages((state) => toolsOf(state, thread.id));
  const place = usePages((state) => state.place);
  const control = pageOf(thread.id);
  const viewed = hasView(page);
  const problems = countProblems(page);
  const label = sizeLabel(size, fittedIn(place, size).scale);
  const small = size === "phone" || size === "tablet";
  return (
    <div className="@container/browser relative flex-none border-b bg-muted">
      <div role="toolbar" aria-label="Browser" className="flex items-center gap-1 px-2 py-1.5">
        <Button variant="ghost" size="icon-sm" title="Back" disabled={!page?.canGoBack} onClick={() => void control.go("back")}>
          <ArrowLeftIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          title="Forward"
          className={WIDE_ONLY}
          disabled={!page?.canGoForward}
          onClick={() => void control.go("forward")}
        >
          <ArrowRightIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          title={page?.loading ? "Stop loading" : "Reload (Ctrl+R)"}
          disabled={!page}
          onClick={() => void control.go(page?.loading ? "stop" : "reload")}
        >
          {page?.loading ? <XIcon /> : <RotateCwIcon />}
        </Button>
        <Address thread={thread} url={url}>
          {url !== "" && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <InputGroupButton
                    variant="ghost"
                    title="Page size"
                    className={cn("font-normal text-muted-foreground tabular-nums", !small && WIDE_ONLY)}
                  />
                }
              >
                <MonitorIcon className={WIDE_ONLY} />
                <span className="@max-[640px]/browser:hidden">{label}</span>
                <span className="@min-[641px]/browser:hidden">{label.split(" · ")[0]}</span>
                <ChevronDownIcon className={WIDE_ONLY} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <SizeChoice thread={thread} size={size} expanded={expanded} />
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </Address>
        <Button
          variant="ghost"
          size="icon-sm"
          title="Pick an element for the message"
          aria-pressed={tools.picking}
          className={cn(tools.picking && PRESSED)}
          disabled={!viewed}
          onClick={() => setTools(thread.id, { picking: !tools.picking })}
        >
          <SquareMousePointerIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          title="Screenshot to message"
          className={WIDE_ONLY}
          disabled={!viewed}
          onClick={() => void screenshot(thread.id)}
        >
          <CameraIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          title={problems > 0 ? `Console: ${plural(problems, "error")}` : "Console"}
          aria-pressed={tools.errors}
          className={cn(WIDE_ONLY, tools.errors && PRESSED)}
          disabled={!viewed}
          onClick={() => setTools(thread.id, { errors: !tools.errors })}
        >
          <TerminalIcon />
          {problems > 0 && (
            <Badge className="pointer-events-none absolute -top-1 -right-1 h-4 min-w-4 bg-(--red) px-1 text-[10px] text-background tabular-nums">
              {problems > 99 ? "99+" : problems}
            </Badge>
          )}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          title={expanded ? "Back beside the thread" : "Expand"}
          aria-pressed={expanded}
          className={cn(expanded && PRESSED)}
          onClick={() => store().expandBlock(thread.id, expanded ? null : BROWSER_BLOCK)}
        >
          {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
        </Button>
        <PageMenu thread={thread} page={page} url={url} size={size} expanded={expanded} problems={problems} />
      </div>
      {page?.loading && <span className="absolute inset-x-0 -bottom-px h-0.5 animate-pulse bg-primary" role="status" aria-label="Loading" />}
    </div>
  );
}

const PRESSED = "bg-primary/20 text-primary hover:bg-primary/25 hover:text-primary dark:hover:bg-primary/25";

async function screenshot(thread: string): Promise<void> {
  try {
    const { mime, data } = await takePicture(thread);
    attachToComposer(thread, { name: "page.png", mime, data });
  } catch (error) {
    store().showError(`Cannot take a screenshot: ${errorMessage(error)}`);
  }
}

function Address({ thread, url, children }: { thread: Thread; url: string; children: ReactNode }) {
  // Null while nobody types: the field shows where the page is.
  const [typed, setTyped] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  return (
    <form
      className="min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        const address = toAddress(typed ?? url);
        if (address === null) return setWrong(true);
        openPage(thread.id, address);
        event.currentTarget.querySelector("input")?.blur();
        focusPage(thread.id);
      }}
    >
      <InputGroup className="h-7 bg-background">
        <InputGroupAddon align="inline-start" className="min-w-0 py-0 pl-1.5">
          <ProfileTag thread={thread} />
        </InputGroupAddon>
        <InputGroupInput
          {...{ [ADDRESS_FIELD]: thread.id }}
          aria-label="Address"
          aria-invalid={wrong || undefined}
          title={wrong ? "Not a web address" : url || undefined}
          className="h-7 px-2 text-ellipsis"
          placeholder="Enter an address"
          spellCheck={false}
          autoComplete="off"
          value={typed ?? shortAddress(url)}
          onFocus={(event) => {
            setTyped(url === "about:blank" ? "" : url);
            const field = event.currentTarget;
            requestAnimationFrame(() => field.select());
          }}
          onChange={(event) => {
            setTyped(event.target.value);
            setWrong(false);
          }}
          onBlur={() => {
            setTyped(null);
            setWrong(false);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            event.currentTarget.blur();
            focusPage(thread.id);
          }}
        />
        {children && (
          <InputGroupAddon align="inline-end" className="py-0 has-[>button]:-mr-1.5">
            {children}
          </InputGroupAddon>
        )}
      </InputGroup>
    </form>
  );
}

function SizeChoice({ thread, size, expanded }: { thread: Thread; size: PageSize; expanded: boolean }) {
  return (
    <DropdownMenuRadioGroup value={size} onValueChange={(value: unknown) => setSize(thread.id, value as PageSize, expanded)}>
      {PAGE_SIZES.map(({ id, title, width }) => (
        <DropdownMenuRadioItem key={id} value={id} closeOnClick>
          {title}
          {width !== null && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{width}</span>}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

function PageMenu(props: {
  thread: Thread;
  page: PageState | undefined;
  url: string;
  size: PageSize;
  expanded: boolean;
  problems: number;
}) {
  const { thread, page, url, size, expanded, problems } = props;
  const scheme = usePages((state) => savedPage(state, thread.id).scheme);
  const { name, own } = useProfile(thread);
  const viewed = hasView(page);
  const chosen = PAGE_SIZES.find((each) => each.id === size)!;
  const value = "ml-auto pl-4 text-xs text-muted-foreground";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" title="More" aria-label="More" />}>
        <EllipsisVerticalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="[&>svg:last-child]:ml-1">
            <MonitorIcon /> Page size <span className={value}>{chosen.width ?? chosen.title}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-40">
            <SizeChoice thread={thread} size={size} expanded={expanded} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="[&>svg:last-child]:ml-1">
            <SunMoonIcon /> Color scheme <span className={value}>{SCHEMES[scheme]}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-36">
            <DropdownMenuRadioGroup
              value={scheme}
              onValueChange={(next: unknown) => setScheme(thread.id, next as ColorScheme)}
            >
              {Object.entries(SCHEMES).map(([id, title]) => (
                <DropdownMenuRadioItem key={id} value={id} closeOnClick>
                  {title}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!viewed} onClick={() => void screenshot(thread.id)}>
          <CameraIcon /> Screenshot to message
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!viewed} onClick={() => setTools(thread.id, { errors: true })}>
          <TerminalIcon /> Console {problems > 0 && <span className={value}>{plural(problems, "error")}</span>}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!viewed} onClick={() => setTools(thread.id, { finding: true })}>
          <SearchIcon /> Find on page <DropdownMenuShortcut>{FIND_KEY}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!page} onClick={() => void pageOf(thread.id).toggleDevTools()}>
          <CodeXmlIcon /> {page?.devTools ? "Close developer tools" : "Developer tools"}
          <DropdownMenuShortcut>{DEV_TOOLS_KEY}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!/^https?:/.test(url)} onClick={() => openExternal(url)}>
          <ExternalLinkIcon /> Open in the system browser
        </DropdownMenuItem>
        <DropdownMenuItem disabled={url === ""} onClick={() => void copyText(url)}>
          <CopyIcon /> Copy address
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => ui.showDialog(({ close }) => <AllowedSites thread={thread} close={close} />)}>
          <ShieldCheckIcon /> Sites agents may use
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => ui.showDialog(({ close }) => <ClearData thread={thread} close={close} />)}>
          <EraserIcon /> {own ? `Clear the browser data of ${name}` : "Clear this project's browser data"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ClearData({ thread, close }: { thread: Thread; close: () => void }) {
  const { name, own } = useProfile(thread);
  return (
    <AlertDialog open onOpenChange={(open) => !open && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{own ? `Clear the browser data of ${name}?` : "Clear this project's browser data?"}</AlertDialogTitle>
          <AlertDialogDescription>
            {own ? "In every project, pages with this profile" : "Its pages"} lose their cookies, sign-ins and stored data in qcc's browser.
            Your system browser is not touched.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              clearData(thread);
              close();
            }}
          >
            Clear
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function NoPage({ thread, timeline }: { thread: Thread; timeline: Timeline | undefined }) {
  const mentioned = useMemo(() => mentionedPages(timeline), [timeline]);
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia>
          <GlobeIcon className="size-6 text-muted-foreground" />
        </EmptyMedia>
        <EmptyTitle>No page yet</EmptyTitle>
        <EmptyDescription>
          {mentioned.length > 0 ? "Pages this thread mentioned" : "Enter an address, or click a link to localhost in the timeline."}
        </EmptyDescription>
      </EmptyHeader>
      {mentioned.length > 0 && (
        <EmptyContent className="items-stretch gap-0.5">
          {mentioned.map((url) => (
            <Button
              key={url}
              variant="ghost"
              className="w-full min-w-0 justify-start gap-2 font-mono text-xs font-normal"
              title={url}
              onClick={() => openPage(thread.id, url)}
            >
              <LinkIcon className="size-3.5 text-muted-foreground" />
              <span className="truncate">{shortAddress(url)}</span>
            </Button>
          ))}
        </EmptyContent>
      )}
    </Empty>
  );
}

function Failed({ thread, failure }: { thread: Thread; failure: NonNullable<PageState["failure"]> }) {
  const host = hostOf(failure.url);
  const { retrying, noAnswer, text } = failure;
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia>
          <UnplugIcon className="size-6 text-(--red)" />
        </EmptyMedia>
        <EmptyTitle className="wrap-anywhere">{noAnswer ? `${host} does not answer` : `Cannot open ${host}`}</EmptyTitle>
        <EmptyDescription className="wrap-anywhere">
          {retrying ? "The page comes back by itself once the server is up." : text}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row flex-wrap justify-center gap-2">
        <Button variant="outline" size="sm" onClick={() => void pageOf(thread.id).go("reload")}>
          <RotateCwIcon /> Try again
        </Button>
        {retrying && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => insertIntoComposer(thread.id, `${host} does not answer. Start its server, please.`)}
          >
            Ask the agent to start it
          </Button>
        )}
      </EmptyContent>
    </Empty>
  );
}

function Crashed({ thread }: { thread: Thread }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia>
          <FrownIcon className="size-6 text-(--red)" />
        </EmptyMedia>
        <EmptyTitle>The page crashed</EmptyTitle>
        <EmptyDescription>Its process ended. Reload to open it again.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" size="sm" onClick={() => void pageOf(thread.id).go("reload")}>
          <RotateCwIcon /> Reload
        </Button>
      </EmptyContent>
    </Empty>
  );
}
