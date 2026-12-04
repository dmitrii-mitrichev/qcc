import { ArrowUpIcon, ChevronDownIcon, CornerDownRightIcon, PaperclipIcon, PencilIcon, SquareIcon, XIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import type { ProviderInfo, SendMode, Thread } from "../../api/protocol.gen";
import { store } from "../../state/store";
import { contextUsed } from "../../state/stats";
import { type QueuedMessage, type Timeline, queuedMessages } from "../../state/timeline";
import { BlockChips, BlockStack } from "../../ui/blocks";
import { CompletionList, useCompletion } from "../../ui/kit/Completion";
import { type ThreadContext, useUi } from "../../ui/registry";
import { compactNumber } from "../../util/format";
import { fromAttachment, toNewAttachment } from "../../state/attachments";
import { ComposerAttachmentList, useComposerAttachments } from "./ComposerAttachments";
import { listenComposer, readDraft, saveDraft } from "./composerInput";
import { composeMessage } from "../../state/notes";
import { clearNotes, useThreadNotes } from "./notes";
import { ComposerNotes } from "./Notes";
import { readText, saveText } from "../../util/storage";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { ButtonGroup, ButtonGroupSeparator } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

// What Enter does while the agent works (Alt+Enter does the other); shared by every thread.
const DELIVERY = "qcc.composer.delivery";

function readDelivery(): SendMode {
  return readText(DELIVERY) === "steer" ? "steer" : "queue";
}

const DELIVERIES: { mode: SendMode; title: string; description: string }[] = [
  { mode: "queue", title: "Queue", description: "Send it as its own turn once this one ends" },
  { mode: "steer", title: "Steer", description: "Feed it into the turn that is running now" },
];

function statusText(thread: Thread): string {
  if ((thread.pending_interactions ?? []).length > 0) return "Waiting for your answer";
  if (thread.status === "active") return "Working…";
  if (thread.status === "failed") return "Failed — send a message to try again";
  if (thread.environment?.state === "pending") return "Preparing the environment…";
  return "";
}

export function Composer(props: { thread: Thread; timeline: Timeline; provider?: ProviderInfo; context: ThreadContext }) {
  const { thread, timeline, provider } = props;
  const [text, setText] = useState(() => readDraft(thread.id));
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const [preferred, setPreferred] = useState<SendMode>(readDelivery);
  const busy = thread.status === "active";
  const steerable = provider?.capabilities.steer ?? false;
  const canSteer = busy && steerable;
  const delivery: SendMode = canSteer ? preferred : "queue";
  const other: SendMode = delivery === "steer" ? "queue" : "steer";
  const queued = useMemo(() => queuedMessages(timeline), [timeline]);
  const files = useComposerAttachments(thread.id);
  const pictures = provider?.capabilities.images ?? false;
  // Notes go out ahead of the text and are enough to send alone.
  const { notes } = useThreadNotes(thread.id);
  const canSend =
    (text.trim() !== "" || files.attachments.length > 0 || notes.length > 0) && files.ready && !sending;
  const sources = useUi((snapshot) => snapshot.completions);
  const completionContext = useMemo(() => ({ thread, provider }), [thread, provider]);
  const completion = useCompletion({ text, setText, input, sources, context: completionContext });
  const completionId = useId();

  useEffect(() => {
    saveDraft(thread.id, text);
    const element = input.current;
    if (element) {
      element.style.height = "auto";
      element.style.height = `${Math.min(element.scrollHeight, 240)}px`;
    }
  }, [thread.id, text]);

  useEffect(() => input.current?.focus(), []);

  // Text inserted from the timeline (a quote) goes at the end, and so does the caret.
  const caretToEnd = useRef(false);
  useEffect(
    () =>
      listenComposer(thread.id, (change) => {
        caretToEnd.current = true;
        setText(change);
      }),
    [thread.id],
  );
  useEffect(() => {
    const element = input.current;
    if (!caretToEnd.current || !element) return;
    caretToEnd.current = false;
    element.focus();
    element.setSelectionRange(text.length, text.length);
    element.scrollTop = element.scrollHeight;
  }, [text]);

  const send = async (mode: SendMode) => {
    const message = composeMessage(notes, text);
    if (!canSend) return;
    setSending(true);
    const taken = await store().send(thread.id, message, mode, [], files.outgoing());
    setSending(false);
    if (taken) {
      setText("");
      files.clear();
      clearNotes(thread.id);
    }
    input.current?.focus();
  };

  const choose = (mode: SendMode) => {
    setPreferred(mode);
    saveText(DELIVERY, mode);
  };

  const edit = async (message: QueuedMessage) => {
    const back = await store().unqueue(thread.id, message.queueId);
    if (back === null) return;
    const { text: taken, attachments = [] } = back;
    setText((current) => (current.trim() ? `${current.trimEnd()}\n\n${taken}` : taken));
    files.restore(attachments);
    input.current?.focus();
  };

  const steerNow = async (message: QueuedMessage) => {
    const back = await store().unqueue(thread.id, message.queueId);
    if (back === null) return;
    const attachments = (back.attachments ?? []).map((attachment) => toNewAttachment(fromAttachment(attachment)));
    await store().send(thread.id, back.text, "steer", [], attachments);
  };

  if (thread.archived) {
    return (
      <div className="border-t p-3.5 text-center text-sm text-muted-foreground">
        This thread is archived. Its timeline stays readable.
      </div>
    );
  }

  const usage = timeline.usage;
  const used = usage ? contextUsed(usage) : null;
  const status = statusText(thread);
  return (
    <div className="border-t px-6 pt-2.5 pb-3.5">
      <form
        className="mx-auto max-w-[812px]"
        onSubmit={(event) => {
          event.preventDefault();
          void send(delivery);
        }}
      >
        {/* Blocks the layout pins over the message box (`thread.dock`). */}
        <div className="mb-2 empty:hidden">
          <BlockStack slot="thread.dock" context={props.context} />
        </div>
        {queued.length > 0 && (
          <QueuedList
            messages={queued}
            canSteer={canSteer}
            steer={(message) => void steerNow(message)}
            edit={(message) => void edit(message)}
            remove={(message) => void store().unqueue(thread.id, message.queueId)}
          />
        )}
        <ComposerNotes threadId={thread.id} />
        <div className="relative">
          <CompletionList
            completion={completion}
            id={completionId}
            className="absolute inset-x-0 bottom-full z-50 mb-1.5"
          />
          <InputGroup className={cn("bg-card", files.dragging && "border-primary ring-3 ring-primary/30")}>
            {files.attachments.length > 0 && (
              <InputGroupAddon align="block-start">
                <ComposerAttachmentList state={files} />
              </InputGroupAddon>
            )}
            <InputGroupTextarea
              ref={input}
              rows={1}
              className="timeline-text-input max-h-60 min-h-0 px-3 pt-2.5"
              value={text}
              placeholder={
                !busy
                  ? "Message the agent…"
                  : delivery === "steer"
                    ? "Add to what the agent is doing now…"
                    : "Queue a message for when this turn ends…"
              }
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={completion.open}
              aria-controls={completion.open ? completionId : undefined}
              onChange={(event) => {
                setText(event.target.value);
                completion.onCaret();
              }}
              onSelect={completion.onCaret}
              onFocus={completion.onCaret}
              onBlur={completion.onBlur}
              onPaste={(event) => {
                if (files.paste(event.clipboardData)) event.preventDefault();
              }}
              onKeyDown={(event) => {
                if (completion.onKeyDown(event)) return;
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                void send(event.altKey && canSteer ? other : delivery);
              }}
            />
            {/* Two groups: the chips, then the status with the send controls. When they do not fit
                on one line the second goes whole onto its own line, at the right, where the status
                may wrap above the controls; only where even they do not fit does Stop step up, and
                the delivery toggle never parts from the send button. The chips compact
                where even their own line is narrow (the `composer` container). */}
            <InputGroupAddon align="block-end" className="@container/composer flex-wrap gap-x-3 gap-y-1.5">
              <div className="flex min-w-0 flex-[1_1_auto] flex-wrap items-center gap-x-3 gap-y-1.5">
                <InputGroupButton
                  size="icon-xs"
                  variant="ghost"
                  onClick={() => void files.pick().then(() => input.current?.focus())}
                  aria-label="Attach files"
                  title={
                    pictures
                      ? "Attach files · or paste or drop them here"
                      : "Attach files · or paste or drop them here. This agent is told where they are saved; it does not see images as pictures"
                  }
                >
                  <PaperclipIcon />
                </InputGroupButton>
                {files.dragging && <span className="text-primary">Drop to attach</span>}
                <BlockChips slot="thread.composer" context={props.context} />
              </div>
              <div className="ml-auto flex min-w-0 flex-[0_1_auto] flex-wrap items-center justify-end gap-x-2 gap-y-1.5">
                {status && <ComposerStatus status={status} busy={busy} />}
                {used !== null && <ContextUsage used={used} limit={usage?.model_context_window ?? null} />}
                <div className="flex flex-none items-center gap-2">
                  {busy && (
                    <InputGroupButton
                      variant="destructive"
                      size="sm"
                      onClick={() => void store().stop(thread.id)}
                      aria-label="Stop"
                      title="Interrupt the running turn"
                    >
                      <SquareIcon /> <span className="@max-[46rem]/composer:sr-only">Stop</span>
                    </InputGroupButton>
                  )}
                  <SendButton
                    busy={busy}
                    canSteer={canSteer}
                    delivery={delivery}
                    disabled={!canSend}
                    choose={choose}
                    input={input}
                  />
                </div>
              </div>
            </InputGroupAddon>
          </InputGroup>
        </div>
      </form>
    </div>
  );
}

function QueuedList(props: {
  messages: readonly QueuedMessage[];
  canSteer: boolean;
  steer: (message: QueuedMessage) => void;
  edit: (message: QueuedMessage) => void;
  remove: (message: QueuedMessage) => void;
}) {
  return (
    <section aria-label="Queued messages" className="mb-2 rounded-lg border bg-card/60 px-3 py-2">
      <h3 className="mb-1 text-xs font-medium text-muted-foreground">
        Queued — each runs as its own turn when the agent is free
      </h3>
      <ol className="flex flex-col gap-1">
        {props.messages.map((message) => (
          <li key={message.queueId} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate" title={message.text}>
              {message.text}
            </span>
            {message.attachments.length > 0 && (
              <span
                className="flex items-center gap-0.5 text-xs text-muted-foreground"
                title={message.attachments.map((attachment) => attachment.name).join("\n")}
              >
                <PaperclipIcon className="size-3" /> {message.attachments.length}
              </span>
            )}
            {props.canSteer && (
              <Button type="button" variant="ghost" size="xs" onClick={() => props.steer(message)} title="Feed it into the running turn now">
                <CornerDownRightIcon /> Steer now
              </Button>
            )}
            <Button type="button" variant="ghost" size="icon-xs" onClick={() => props.edit(message)} aria-label="Edit" title="Take it back into the composer">
              <PencilIcon />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" onClick={() => props.remove(message)} aria-label="Remove" title="Drop it from the queue">
              <XIcon />
            </Button>
          </li>
        ))}
      </ol>
    </section>
  );
}

function ContextUsage({ used, limit }: { used: number; limit: number | null }) {
  const percent = limit ? Math.min(100, Math.round((used / limit) * 100)) : null;
  const label = percent !== null ? `${percent}% context` : `${compactNumber(used)} tokens`;
  if (!limit)
    return (
      <span className="flex-none whitespace-nowrap" title="Tokens in the last request">
        {label}
      </span>
    );
  return (
    <HoverCard>
      <HoverCardTrigger delay={10} closeDelay={100} render={<span className="flex-none cursor-default whitespace-nowrap tabular-nums" />}>
        {label}
      </HoverCardTrigger>
      <HoverCardContent className="flex w-64 flex-col gap-3">
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="font-medium">Context</span>
          <span className="text-muted-foreground tabular-nums">
            {compactNumber(used)} / {compactNumber(limit)}
          </span>
        </div>
        <Progress value={percent} aria-label="Context used" />
      </HoverCardContent>
    </HoverCard>
  );
}

/** While the agent works and the bar is narrow, "Working…" folds into a pulsing dot. */
function ComposerStatus({ status, busy }: { status: string; busy: boolean }) {
  return (
    <span className={cn("flex min-w-0 items-center", busy && "status-working")} title={status}>
      {busy && (
        <span aria-hidden className="hidden size-2 flex-none rounded-full bg-current @max-[40rem]/composer:block" />
      )}
      <span className={cn("min-w-0 truncate", busy && "@max-[40rem]/composer:sr-only")}>{status}</span>
    </span>
  );
}

/**
 * Sends with the current delivery. While a turn runs on an agent that can steer, an attached
 * chevron picks what Enter does (queue or steer); Alt+Enter does the other.
 */
function SendButton(props: {
  busy: boolean;
  canSteer: boolean;
  delivery: SendMode;
  disabled: boolean;
  choose: (mode: SendMode) => void;
  input: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const { busy, canSteer, delivery } = props;
  const current = DELIVERIES.find((entry) => entry.mode === delivery)!;
  const other = delivery === "steer" ? "queue" : "steer";
  const title = !busy
    ? "Enter"
    : canSteer
      ? `${current.description} · Enter · Alt+Enter to ${other} instead`
      : "This agent cannot take a message in the middle of a turn, so it waits for the turn to end · Enter";
  const send = (
    <InputGroupButton type="submit" variant="default" size="sm" disabled={props.disabled} title={title}>
      {busy ? current.title : "Send"} <ArrowUpIcon />
    </InputGroupButton>
  );
  if (!canSteer) return send;
  return (
    <ButtonGroup>
      {send}
      <ButtonGroupSeparator className="bg-primary-foreground/30" />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <InputGroupButton
              variant="default"
              size="sm"
              className="px-1"
              aria-label="What Enter does while the agent works"
              title="Queue or steer"
            />
          }
        >
          <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="w-auto min-w-64" finalFocus={props.input}>
          <DropdownMenuRadioGroup
            value={delivery}
            onValueChange={(value: unknown) => {
              if (value === "queue" || value === "steer") props.choose(value);
            }}
          >
            {DELIVERIES.map((entry) => (
              <DropdownMenuRadioItem key={entry.mode} value={entry.mode} closeOnClick>
                <span className="flex flex-col">
                  <span>{entry.title}</span>
                  <span className="text-xs text-muted-foreground">{entry.description}</span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}
