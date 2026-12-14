import { LoaderCircleIcon, MicIcon, MicOffIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useApp } from "../../state/store";
import {
  VOICE_SHORTCUT_LABEL,
  VOICE_TAP_MS,
  endsVoiceHold,
  formatVoiceElapsed,
  isVoiceKey,
  voiceOffered,
} from "../../state/voiceInput";
import type { ThreadContext } from "../../ui/registry";
import { recorderSupport, voiceRecorder } from "./recorder";
import { refreshVoiceStatus, useVoiceStatus } from "./status";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function usePhase() {
  return useSyncExternalStore(voiceRecorder.subscribe, voiceRecorder.getSnapshot);
}

/** The plugins that turn speech into text, as `plugin.list` has them: a key that changes with them. */
function useTranscriberPlugins(): string {
  return useApp((state) =>
    state.allPlugins
      .filter((plugin) => plugin.enabled && plugin.permissions.transcription)
      .map((plugin) => plugin.id)
      .join(" "),
  );
}

function useAvailability() {
  const transcribers = useTranscriberPlugins();
  const status = useVoiceStatus();
  useEffect(() => {
    if (transcribers) refreshVoiceStatus(true);
  }, [transcribers]);
  useEffect(() => {
    const focused = () => refreshVoiceStatus();
    window.addEventListener("focus", focused);
    return () => window.removeEventListener("focus", focused);
  }, []);
  const offered = voiceOffered(recorderSupport(), { transcriber: transcribers !== "", ready: status?.ready ?? null });
  return { offered, status, transcribers };
}

/** Where the transcriber sends the recording, in its plugin's own words. */
function useTranscriberNote(plugin: string | undefined): string | null {
  return useApp((state) => state.allPlugins.find((info) => info.id === plugin)?.description ?? null);
}

/**
 * Click: start or end a recording. The shortcut held: record while it is down; tapped: start, and
 * a second tap ends it. Esc drops the recording. Only one composer is drawn at a time, so the
 * shortcut is the shown thread's.
 */
function useShortcut(threadId: string, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let pressedAt: number | null = null;
    const down = (event: KeyboardEvent) => {
      const phase = voiceRecorder.getSnapshot().phase;
      if (event.key === "Escape" && (phase === "recording" || phase === "opening")) {
        event.preventDefault();
        event.stopPropagation();
        voiceRecorder.cancel();
        return;
      }
      if (!isVoiceKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (phase === "recording" || phase === "opening") {
        voiceRecorder.stop();
        return;
      }
      pressedAt = Date.now();
      void voiceRecorder.start(threadId);
    };
    const up = (event: KeyboardEvent) => {
      if (pressedAt === null || !endsVoiceHold(event)) return;
      const held = Date.now() - pressedAt;
      pressedAt = null;
      if (held >= VOICE_TAP_MS) voiceRecorder.stop();
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
    };
  }, [threadId, enabled]);
}

function useElapsed(since: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [since]);
  return since === null ? 0 : Math.max(0, now - since);
}

function VoiceControl({ thread, panel }: { thread: ThreadContext["thread"]; panel: boolean }) {
  const { offered, status } = useAvailability();
  const all = usePhase();
  // Another thread's recording is that thread's; here it is as if idle.
  const phase = all.phase !== "idle" && all.threadId !== thread.id ? { phase: "idle" as const } : all;
  const busy = phase.phase !== "idle" && phase.phase !== "failed";
  const shown = offered || busy || phase.phase === "failed";
  const otherRecords = all.phase !== "idle" && all.phase !== "failed" && all.threadId !== thread.id;
  useShortcut(thread.id, shown && !otherRecords);
  // Leaving the thread mid-sentence: what was said lands in its draft.
  useEffect(
    () => () => {
      const now = voiceRecorder.getSnapshot();
      if ((now.phase === "recording" || now.phase === "opening") && now.threadId === thread.id) voiceRecorder.stop();
    },
    [thread.id],
  );
  const elapsed = useElapsed(phase.phase === "recording" ? phase.since : null);
  const note = useTranscriberNote(status?.transcriber?.plugin);

  if (!shown) {
    return panel ? (
      <p className="text-muted-foreground">{status?.reason ?? "Voice input is not available here."}</p>
    ) : null;
  }

  const recording = phase.phase === "recording" || phase.phase === "opening";
  const title = recording
    ? `Recording · click or let go of ${VOICE_SHORTCUT_LABEL} to turn it into text, Esc to drop it`
    : phase.phase === "transcribing"
      ? "Turning the recording into text…"
      : [`Voice input · click, or hold ${VOICE_SHORTCUT_LABEL} while you talk`, note].filter(Boolean).join("\n");
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Button
        type="button"
        variant={recording ? "destructive" : "ghost"}
        size={recording ? "xs" : "icon-xs"}
        className={cn("flex-none", !recording && "text-muted-foreground")}
        disabled={phase.phase === "transcribing"}
        aria-label={recording ? "Stop recording" : "Voice input"}
        aria-pressed={recording}
        title={title}
        onClick={() => {
          if (recording) voiceRecorder.stop();
          else void voiceRecorder.start(thread.id);
        }}
      >
        {phase.phase === "transcribing" ? (
          <LoaderCircleIcon className="animate-spin" />
        ) : phase.phase === "failed" ? (
          <MicOffIcon />
        ) : (
          <MicIcon className={cn(recording && "animate-pulse")} />
        )}
        {recording && <span className="tabular-nums">{formatVoiceElapsed(elapsed)}</span>}
      </Button>
      {phase.phase === "transcribing" && <span className="truncate text-muted-foreground">Transcribing…</span>}
      {phase.phase === "failed" && (
        <span className="truncate text-destructive" title={phase.message} role="status">
          {phase.message}
        </span>
      )}
    </span>
  );
}

/** Beside the composer, by the attach button. */
export function VoiceChip(context: ThreadContext) {
  return <VoiceControl thread={context.thread} panel={false} />;
}

/** Where the layout puts the block in a tab or panel. */
export function VoicePanel(context: ThreadContext) {
  return (
    <div className="flex flex-col gap-1.5 p-2 text-sm">
      <span className="text-muted-foreground">
        Dictate into the message box: click, or hold {VOICE_SHORTCUT_LABEL} while you talk. The text goes in at the
        cursor; nothing is sent by itself.
      </span>
      <VoiceControl thread={context.thread} panel />
    </div>
  );
}
