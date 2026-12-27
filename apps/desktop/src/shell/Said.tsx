import type { ReactNode } from "react";

/** A text that a hook tells, or one that stays. */
export function Said(props: { say?: () => string; otherwise: string; children: (text: string) => ReactNode }) {
  const { say, otherwise, children } = props;
  return say ? <Saying useText={say}>{children}</Saying> : children(otherwise);
}

function Saying({ useText, children }: { useText: () => string; children: (text: string) => ReactNode }) {
  return children(useText());
}
