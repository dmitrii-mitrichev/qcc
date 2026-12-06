// Thread ids an agent mentions in what it writes or in a command's output (`qcc thread spawn`
// prints one, `qcc thread list` many), so the timeline can open those threads.

import { Children, type ReactNode, cloneElement, isValidElement } from "react";

/** The full id only: a shortened one would match too much, and qcc prints ids whole. */
const THREAD_ID = /(?<![\w/])thr_[0-9a-f]{32}(?![\w/])/g;

export type ThreadIdPart = string | { thread: string };

/**
 * `text` cut around the ids it holds, in order; an id in a path (`…/thr_…/file`) is part of
 * the path, not a mention. A text without ids comes back as itself, alone.
 */
export function splitThreadIds(text: string): ThreadIdPart[] {
  const parts: ThreadIdPart[] = [];
  let from = 0;
  for (const match of text.matchAll(THREAD_ID)) {
    if (match.index > from) parts.push(text.slice(from, match.index));
    parts.push({ thread: match[0] });
    from = match.index + match[0].length;
  }
  if (from < text.length || parts.length === 0) parts.push(text.slice(from));
  return parts;
}

/** `node` with each id in its strings, however deep, replaced by what `link` makes of it. */
export function mapThreadIds(node: ReactNode, link: (thread: string, key: string) => ReactNode): ReactNode {
  if (typeof node === "string") {
    if (!hasThreadId(node)) return node;
    return splitThreadIds(node).map((part, index) =>
      typeof part === "string" ? part : link(part.thread, `${index}:${part.thread}`),
    );
  }
  if (Array.isArray(node)) return Children.map(node, (child: ReactNode) => mapThreadIds(child, link));
  if (isValidElement<{ children?: ReactNode }>(node) && node.props.children !== undefined) {
    const children = mapThreadIds(node.props.children, link);
    return children === node.props.children ? node : cloneElement(node, undefined, children);
  }
  return node;
}

export function hasThreadId(text: string): boolean {
  return text.includes("thr_") && splitThreadIds(text).some((part) => typeof part !== "string");
}

// Just as much of hast as the plugin reads: the package's types are not a dependency of ours.
type HastText = { type: "text"; value: string };
type HastElement = {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
};
type HastNode = HastText | HastElement | { type: string; children?: HastNode[] };
type HastParent = { children: HastNode[] };

/** The property marking the span a mention becomes; the markdown view draws it as a link. */
export const THREAD_REF_PROPERTY = "dataThreadRef";

/**
 * A rehype plugin: each id in the text becomes `<span data-thread-ref=id>id</span>`. Links
 * are left alone (a link in a link is no link), and so is a mermaid diagram's source.
 */
export function rehypeThreadRefs() {
  return (tree: HastParent) => mark(tree);
}

function mark(parent: HastParent) {
  const children: HastNode[] = [];
  let changed = false;
  for (const child of parent.children) {
    if (child.type === "text") {
      const parts = splitThreadIds((child as HastText).value);
      if (parts.length > 1 || typeof parts[0] !== "string") {
        changed = true;
        for (const part of parts) children.push(typeof part === "string" ? { type: "text", value: part } : refNode(part.thread));
        continue;
      }
    } else if (child.type === "element" && !skipped(child as HastElement)) {
      mark(child as HastElement);
    }
    children.push(child);
  }
  if (changed) parent.children = children;
}

function skipped(element: HastElement): boolean {
  if (element.tagName === "a") return true;
  if (element.tagName !== "code") return false;
  const className = element.properties?.className;
  return Array.isArray(className) && className.includes("language-mermaid");
}

function refNode(thread: string): HastElement {
  return {
    type: "element",
    tagName: "span",
    properties: { [THREAD_REF_PROPERTY]: thread },
    children: [{ type: "text", value: thread }],
  };
}
