import { expectTypeOf, it } from "vitest";

import type { Command, Outcome, Request } from "../../electron/commands.cjs";
import type { BrowserAnswerParams, BrowserCommand, BrowserOutcome, BrowserRequestNotification } from "./protocol.gen";

it("speaks of commands as the daemon does", () => {
  expectTypeOf<BrowserCommand>().toExtend<Command>();
  expectTypeOf<Command>().toExtend<BrowserCommand>();
  expectTypeOf<BrowserRequestNotification>().toExtend<Request>();
  expectTypeOf<Outcome>().toExtend<BrowserOutcome>();
  expectTypeOf<{ request: number; outcome: Outcome }>().toExtend<BrowserAnswerParams>();
});
