import { Idiomorph } from "idiomorph";

/**
 * Narrower than the app's policy the frame inherits: the page gets its inline styles and
 * `data:` pictures and fonts, nothing from the app or the network.
 */
const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:";

/** Marks the frame's own nodes, which the page's content never replaces. */
const OWN = "data-qcc-frame";

/** Marks a node the app added to the page, which plays the entrance animation once. */
const ENTERING = "data-qcc-enter";

// `translate` rather than `transform`, which the page's own styles may already use;
// `:where` leaves the page's own animations stronger than this one.
const FRAME_STYLE = `@keyframes qcc-enter { from { opacity: 0; translate: 0 4px; } }
@media (prefers-reduced-motion: no-preference) {
  :where([${ENTERING}]) { animation: qcc-enter 180ms ease-out; }
}`;

/**
 * The document the frame is created with, once: the page's policy goes first so it covers
 * everything put into the frame later, and the page arrives by morphing, never by reload.
 */
export const FRAME_SHELL =
  `<!doctype html><html><head>` +
  `<meta ${OWN} http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">` +
  `<style ${OWN}>${FRAME_STYLE}</style>` +
  `</head><body></body></html>`;

/** Whether the frame still holds the shell it was created with, ready to take a page. */
export function isFrameShell(doc: Document | null | undefined): doc is Document {
  const policy = doc?.head?.firstElementChild;
  return (
    !!policy &&
    policy.hasAttribute(OWN) &&
    policy.getAttribute("http-equiv") === "Content-Security-Policy" &&
    policy.getAttribute("content") === PAGE_POLICY
  );
}

/**
 * The page parsed in an inert document, without what could act on the frame: scripts and
 * handlers (dead in the sandbox anyway), and `<meta http-equiv>` and `<base>`, which would
 * refresh the frame away, add policies or redirect its links.
 */
export function parsePage(html: string): Document {
  const page = new DOMParser().parseFromString(html, "text/html");
  for (const node of page.querySelectorAll("script, meta[http-equiv], base")) node.remove();
  for (const element of page.querySelectorAll("*")) {
    for (const attribute of [...element.attributes]) {
      if (attribute.name.toLowerCase().startsWith("on")) element.removeAttribute(attribute.name);
    }
  }
  return page;
}

function isOwn(node: Node): boolean {
  return node.nodeType === Node.ELEMENT_NODE && (node as Element).hasAttribute(OWN);
}

function syncAttributes(target: Element, source: Element) {
  for (const attribute of [...target.attributes]) {
    if (!source.hasAttribute(attribute.name)) target.removeAttribute(attribute.name);
  }
  for (const attribute of source.attributes) {
    if (target.getAttribute(attribute.name) !== attribute.value) target.setAttribute(attribute.name, attribute.value);
  }
}

/**
 * Brings the frame's page to `html` in place: nodes that stay are kept as they are, so
 * nothing already shown is drawn again. With `animate`, nodes that appear fade in.
 */
export function morphPage(doc: Document, html: string, animate: boolean) {
  const page = parsePage(html);
  const own = [...doc.head.children].filter(isOwn);
  page.head.prepend(...own.map((node) => page.importNode(node, true)));
  syncAttributes(doc.documentElement, page.documentElement);

  const added = new Set<Node>();
  const config = {
    morphStyle: "outerHTML",
    head: { style: "morph" },
    callbacks: {
      beforeNodeMorphed: (node: Node) => !isOwn(node),
      beforeNodeRemoved: (node: Node) => !isOwn(node),
      beforeAttributeUpdated: (name: string) => name !== ENTERING,
      afterNodeAdded: (node: Node) => {
        added.add(node);
      },
    },
  } satisfies Parameters<typeof Idiomorph.morph>[2];
  Idiomorph.morph(doc.head, page.head, config);
  Idiomorph.morph(doc.body, page.body, config);
  if (!animate) return;
  for (const node of added) {
    if (node.nodeType !== Node.ELEMENT_NODE || !doc.body.contains(node)) continue;
    // A node inside another new one enters with it.
    if (node.parentNode && added.has(node.parentNode)) continue;
    (node as Element).setAttribute(ENTERING, "");
  }
}
