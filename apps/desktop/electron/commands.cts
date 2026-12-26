// The browser commands of qcc-protocol as this side of the wire has them. The compiler does not see
// the frontend's generated types from here; `src/api/browser.test.ts` holds the two equal.

export type Command =
  | { do: "status" }
  | { do: "open"; address: string; new?: boolean }
  | { do: "tabs" }
  | { do: "use"; tab: string }
  | { do: "close"; tab?: string | null }
  | { do: "snapshot"; element?: string | null }
  | { do: "screenshot"; element?: string | null }
  | { do: "click"; element: string; button?: "left" | "right"; double?: boolean; accept?: boolean }
  | { do: "hover"; element: string }
  | { do: "type"; element: string; text: string; append?: boolean; submit?: boolean }
  | { do: "press"; key: string; element?: string | null; accept?: boolean }
  | { do: "select"; element: string; option: string }
  | { do: "scroll"; element?: string | null; direction?: Direction | null; amount?: number | null }
  | { do: "wait"; until: Until }
  | { do: "console" }
  | { do: "eval"; code: string }
  | { do: "reload"; hard?: boolean }
  | { do: "back" }
  | { do: "forward" }
  | { do: "size"; size: "fit" | "desktop" | "tablet" | "phone" };

export type Direction = "up" | "down" | "left" | "right";

export type Until =
  | { for: "load" }
  | { for: "text"; text: string }
  | { for: "gone"; text: string }
  | { for: "selector"; selector: string };

export type Request = {
  request: number;
  thread_id: string;
  command: Command;
  timeout_ms: number;
  in_turn: boolean;
};

export type Tab = { id: string; notes: string[]; address?: string | null; title?: string | null };

/** `message`, `tab` and the `notes` of `tabs` are in qcc's words; everything else was written by the page. */
export type Report = {
  message: string;
  tab?: { id: string; of: number } | null;
  page?: { address: string; title: string; loading: boolean; width: number; height: number } | null;
  element?: string | null;
  content?: string | null;
  tabs?: Tab[];
};

export type Outcome =
  | { outcome: "done"; report: Report; picture?: { data: string; width: number; height: number } | null }
  | { outcome: "failed"; message: string };
