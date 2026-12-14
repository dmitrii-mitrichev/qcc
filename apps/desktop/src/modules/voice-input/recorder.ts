// One recording at a time, for whichever thread's composer started it. The phases are
// `state/voiceInput.ts`'s; this is the part that talks to the microphone and the daemon.

import { insertIntoComposer } from "../../state/composerInput";
import { store } from "../../state/store";
import {
  VOICE_BITS_PER_SECOND,
  VOICE_MAX_SECONDS,
  type RecorderSupport,
  type VoiceEvent,
  type VoicePhase,
  microphoneError,
  nextVoicePhase,
  pickVoiceMime,
} from "../../state/voiceInput";
import { errorMessage } from "../../util/format";

const FAILURE_SHOWN_MS = 6_000;
const STOP_TIMEOUT_MS = 5_000;

let support: RecorderSupport | null = null;

/** Asked once: neither changes while the page lives. */
export function recorderSupport(): RecorderSupport {
  support ??= {
    getUserMedia: typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function",
    mime: typeof MediaRecorder === "undefined" ? null : pickVoiceMime((type) => MediaRecorder.isTypeSupported(type)),
  };
  return support;
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("the recording could not be read"));
    reader.readAsDataURL(blob);
  });
}

class VoiceRecorder {
  private phase: VoicePhase = { phase: "idle" };
  private listeners = new Set<() => void>();
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private limit: ReturnType<typeof setTimeout> | undefined;
  private dismiss: ReturnType<typeof setTimeout> | undefined;
  // Bumped by every start and cancel, so an answer for a recording given up on is dropped.
  private session = 0;

  getSnapshot = (): VoicePhase => this.phase;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private dispatch(event: VoiceEvent) {
    const next = nextVoicePhase(this.phase, event);
    if (next === this.phase) return;
    this.phase = next;
    clearTimeout(this.dismiss);
    if (next.phase === "failed") this.dismiss = setTimeout(() => this.dispatch({ type: "dismiss" }), FAILURE_SHOWN_MS);
    for (const listener of this.listeners) listener();
  }

  private fail(session: number, message: string) {
    if (session !== this.session) return;
    this.release();
    this.dispatch({ type: "failed", message });
  }

  async start(threadId: string): Promise<void> {
    if (this.phase.phase !== "idle" && this.phase.phase !== "failed") return;
    const { mime } = recorderSupport();
    const session = ++this.session;
    this.dispatch({ type: "start", threadId });
    if (!mime) return this.fail(session, "This system cannot record sound.");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      return this.fail(session, microphoneError(error));
    }
    // The user may have let go or given up while the microphone opened.
    const opening = this.getSnapshot();
    if (session !== this.session || opening.phase !== "opening") {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: VOICE_BITS_PER_SECOND });
    } catch (error) {
      for (const track of stream.getTracks()) track.stop();
      return this.fail(session, microphoneError(error));
    }
    this.stream = stream;
    this.recorder = recorder;
    this.chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) this.chunks.push(event.data);
    };
    recorder.onerror = () => this.fail(session, "The recording broke off.");
    recorder.start();
    const stopAtOnce = opening.stopWhenOpen;
    this.dispatch({ type: "opened", at: Date.now() });
    this.limit = setTimeout(() => this.stop(), VOICE_MAX_SECONDS * 1000);
    if (stopAtOnce) this.stop();
  }

  /** Ends the recording and turns it into text; while the microphone opens, as soon as it has. */
  stop(): void {
    const phase = this.phase;
    if (phase.phase === "opening") return this.dispatch({ type: "stop" });
    const recorder = this.recorder;
    if (phase.phase !== "recording" || !recorder) return;
    const session = this.session;
    const mime = recorder.mimeType || recorderSupport().mime || "audio/webm";
    // An engine without its encoders may never finish; the user is not left waiting on it.
    const stuck = setTimeout(() => this.fail(session, "The recording could not be finished."), STOP_TIMEOUT_MS);
    recorder.onstop = () => {
      clearTimeout(stuck);
      const blob = new Blob(this.chunks, { type: mime });
      this.release();
      void this.transcribe(session, phase.threadId, blob, mime);
    };
    this.dispatch({ type: "stop" });
    recorder.stop();
  }

  /** Drops the recording: nothing is sent. */
  cancel(): void {
    if (this.phase.phase !== "opening" && this.phase.phase !== "recording") return;
    this.session++;
    this.release();
    this.dispatch({ type: "cancel" });
  }

  private release() {
    clearTimeout(this.limit);
    const recorder = this.recorder;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      recorder.stop();
    }
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.recorder = null;
    this.stream = null;
    this.chunks = [];
  }

  private async transcribe(session: number, threadId: string, blob: Blob, mime: string) {
    if (blob.size === 0) return this.fail(session, "Nothing was recorded.");
    try {
      const audio = await base64(blob);
      const { text } = await store().api.call("voice.transcribe", { audio, mime });
      if (session !== this.session) return;
      if (text.trim() === "") return this.fail(session, "No speech was heard.");
      insertIntoComposer(threadId, text.trim());
      this.dispatch({ type: "transcribed" });
    } catch (error) {
      this.fail(session, errorMessage(error));
    }
  }
}

export const voiceRecorder = new VoiceRecorder();
