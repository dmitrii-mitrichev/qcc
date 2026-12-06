import { describe, expect, it } from "vitest";

import { attentionTone, childStateTone, mcpStateTone } from "./status";

describe("status tones", () => {
  it("draws what wants the user in blue and what broke in red, whatever it is", () => {
    expect([attentionTone.waiting, childStateTone.waiting, mcpStateTone["needs-auth"]]).toEqual([
      "waiting",
      "waiting",
      "waiting",
    ]);
    expect([attentionTone.failed, childStateTone.failed, mcpStateTone.failed]).toEqual(["failed", "failed", "failed"]);
  });

  it("tells running from ready, and mutes what is idle or off", () => {
    expect([attentionTone.active, childStateTone.working, mcpStateTone.starting]).toEqual([
      "running",
      "running",
      "running",
    ]);
    expect(mcpStateTone.ready).toBe("ready");
    // A finished thread is green only while its result is unseen (`threadTone`).
    expect(childStateTone.done).toBe("muted");
    expect([attentionTone.idle, attentionTone.archived, childStateTone.idle, mcpStateTone.disabled]).toEqual([
      "muted",
      "muted",
      "muted",
      "muted",
    ]);
  });
});
