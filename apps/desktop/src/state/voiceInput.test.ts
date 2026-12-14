import { describe, expect, it } from "vitest";

import {
  endsVoiceHold,
  formatVoiceElapsed,
  isVoiceKey,
  microphoneError,
  nextVoicePhase,
  pickVoiceMime,
  type VoicePhase,
  voiceOffered,
} from "./voiceInput";

const key = (code: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "shiftKey" | "altKey", boolean>> = {}) => ({
  code,
  key: code === "Space" ? " " : code,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe("pickVoiceMime", () => {
  it("takes webm/opus first, then mp4", () => {
    expect(pickVoiceMime(() => true)).toBe("audio/webm;codecs=opus");
    expect(pickVoiceMime((type) => type === "audio/mp4")).toBe("audio/mp4");
    expect(pickVoiceMime(() => false)).toBeNull();
  });

  it("survives an engine that throws", () => {
    expect(
      pickVoiceMime((type) => {
        if (type.includes("webm")) throw new Error("unparsed");
        return true;
      }),
    ).toBe("audio/mp4");
  });
});

describe("voiceOffered", () => {
  const support = { getUserMedia: true, mime: "audio/webm;codecs=opus" };
  const ready = { transcriber: true, ready: true };

  it("needs a microphone, a format and a ready transcriber", () => {
    expect(voiceOffered(support, ready)).toBe(true);
    expect(voiceOffered({ ...support, getUserMedia: false }, ready)).toBe(false);
    expect(voiceOffered({ ...support, mime: null }, ready)).toBe(false);
    expect(voiceOffered(support, { ...ready, transcriber: false })).toBe(false);
    expect(voiceOffered(support, { ...ready, ready: null })).toBe(false);
    expect(voiceOffered(support, { ...ready, ready: false })).toBe(false);
  });
});

describe("the voice shortcut", () => {
  it("is Ctrl or Cmd with Shift and Space", () => {
    expect(isVoiceKey(key("Space", { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isVoiceKey(key("Space", { metaKey: true, shiftKey: true }))).toBe(true);
    expect(isVoiceKey(key("Space", { ctrlKey: true }))).toBe(false);
    expect(isVoiceKey(key("Space", { ctrlKey: true, shiftKey: true, altKey: true }))).toBe(false);
    expect(isVoiceKey(key("KeyM", { ctrlKey: true, shiftKey: true }))).toBe(false);
  });

  it("ends a hold when any of its keys is let go", () => {
    expect(endsVoiceHold({ code: "Space", key: " " })).toBe(true);
    expect(endsVoiceHold({ code: "ShiftLeft", key: "Shift" })).toBe(true);
    expect(endsVoiceHold({ code: "ControlRight", key: "Control" })).toBe(true);
    expect(endsVoiceHold({ code: "KeyA", key: "a" })).toBe(false);
  });
});

describe("nextVoicePhase", () => {
  const run = (...events: Parameters<typeof nextVoicePhase>[1][]): VoicePhase =>
    events.reduce<VoicePhase>(nextVoicePhase, { phase: "idle" });

  it("goes from the microphone to the text", () => {
    expect(run({ type: "start", threadId: "t" })).toEqual({ phase: "opening", threadId: "t", stopWhenOpen: false });
    expect(run({ type: "start", threadId: "t" }, { type: "opened", at: 5 })).toEqual({
      phase: "recording",
      threadId: "t",
      since: 5,
    });
    const transcribing = run({ type: "start", threadId: "t" }, { type: "opened", at: 5 }, { type: "stop" });
    expect(transcribing).toEqual({ phase: "transcribing", threadId: "t" });
    expect(nextVoicePhase(transcribing, { type: "transcribed" })).toEqual({ phase: "idle" });
  });

  it("remembers a stop that came before the microphone opened", () => {
    const early = run({ type: "start", threadId: "t" }, { type: "stop" });
    expect(early).toEqual({ phase: "opening", threadId: "t", stopWhenOpen: true });
  });

  it("drops the recording on cancel", () => {
    expect(run({ type: "start", threadId: "t" }, { type: "opened", at: 1 }, { type: "cancel" })).toEqual({ phase: "idle" });
    expect(run({ type: "start", threadId: "t" }, { type: "cancel" })).toEqual({ phase: "idle" });
  });

  it("shows a failure until dismissed or started again", () => {
    const failed = run({ type: "start", threadId: "t" }, { type: "failed", message: "No microphone was found." });
    expect(failed).toEqual({ phase: "failed", threadId: "t", message: "No microphone was found." });
    expect(nextVoicePhase(failed, { type: "dismiss" })).toEqual({ phase: "idle" });
    expect(nextVoicePhase(failed, { type: "start", threadId: "u" })).toMatchObject({ phase: "opening", threadId: "u" });
  });

  it("ignores what does not fit", () => {
    expect(run({ type: "stop" })).toEqual({ phase: "idle" });
    expect(run({ type: "failed", message: "x" })).toEqual({ phase: "idle" });
    const recording = run({ type: "start", threadId: "t" }, { type: "opened", at: 1 });
    expect(nextVoicePhase(recording, { type: "start", threadId: "u" })).toBe(recording);
  });
});

describe("microphoneError", () => {
  it("says what happened in a few words", () => {
    expect(microphoneError(new DOMException("x", "NotAllowedError"))).toBe("Microphone access was refused.");
    expect(microphoneError({ name: "NotFoundError" })).toBe("No microphone was found.");
    expect(microphoneError(new Error("odd"))).toBe("The microphone could not be used.");
    expect(microphoneError(null)).toBe("The microphone could not be used.");
  });
});

describe("formatVoiceElapsed", () => {
  it("counts minutes and seconds", () => {
    expect(formatVoiceElapsed(0)).toBe("0:00");
    expect(formatVoiceElapsed(7_900)).toBe("0:07");
    expect(formatVoiceElapsed(150_000)).toBe("2:30");
  });
});
