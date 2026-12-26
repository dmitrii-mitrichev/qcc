// What the window asks a page of the in-app browser about itself. Each function here is sent to
// the page as its own text, so it may use nothing from outside itself. What comes back was written
// by the page: it is cut to size here and never trusted there.

/** Fractions of the page's viewport, so that no zoom or scale of the window matters. */
export type Box = { x: number; y: number; width: number; height: number };

export type Inspected = {
  /** `button.new-invoice`. */
  label: string;
  selector: string;
  /** Of a field its placeholder. */
  text: string;
  field: boolean;
  box: Box;
  /** In the page's CSS pixels. */
  width: number;
  height: number;
  styles: Record<string, string>;
};

/** The element at a point of the viewport, given in fractions of it. */
export function inspectAt(left: number, top: number): Inspected | null {
  const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);
  const deepest = (root: Document | ShadowRoot): Element | null => {
    const found = root.elementFromPoint(left * innerWidth, top * innerHeight);
    return found?.shadowRoot ? (deepest(found.shadowRoot) ?? found) : found;
  };
  const element = deepest(document);
  if (!element) return null;

  const name = (of: Element) => CSS.escape(of.localName);
  const classes = (of: Element) => [...of.classList].filter((each) => each.length <= 40).slice(0, 3);
  const alone = (root: Document | ShadowRoot, selector: string) => {
    try {
      return root.querySelectorAll(selector).length === 1;
    } catch {
      return false;
    }
  };
  const within = (of: Element, root: Document | ShadowRoot): string => {
    let path = "";
    for (let current: Element | null = of; current; current = current.parentElement) {
      if (current.id && current.id.length <= 60 && alone(root, `#${CSS.escape(current.id)}`)) {
        return `#${CSS.escape(current.id)}${path}`;
      }
      let step = name(current) + classes(current).map((each) => `.${CSS.escape(each)}`).join("");
      const same = current.parentElement?.querySelectorAll(`:scope > ${step}`);
      if (same && same.length > 1) {
        const kin = [...current.parentElement!.children].filter((each) => each.localName === current!.localName);
        step += `:nth-of-type(${kin.indexOf(current) + 1})`;
      }
      if (alone(root, step + path)) return step + path;
      path = ` > ${step}${path}`;
    }
    return path.slice(3);
  };
  const selectorOf = (of: Element): string => {
    const root = of.getRootNode();
    if (root instanceof ShadowRoot) return `${selectorOf(root.host)} >>> ${within(of, root)}`;
    return within(of, document);
  };

  const { x, y, width, height } = element.getBoundingClientRect();
  const computed = getComputedStyle(element);
  const styles: Record<string, string> = {};
  const plain = new Set(["", "none", "normal", "auto", "0px", "static", "visible", "rgba(0, 0, 0, 0)", "start", "row"]);
  const keys = [
    "display", "position", "flex-direction", "align-items", "justify-content", "gap", "padding", "margin", "color",
    "background-color", "border", "border-radius", "box-shadow", "font-family", "font-size", "font-weight",
    "line-height", "text-align", "opacity",
  ];
  for (const key of keys) {
    const value = computed.getPropertyValue(key);
    if (plain.has(value) || value.startsWith("0px none") || (key === "opacity" && value === "1")) continue;
    styles[key] = cut(value, 120);
  }
  const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
  // Never what the user typed: it may be a password.
  const text = field ? element.placeholder : (element.getAttribute("aria-label") ?? element.textContent ?? "");
  return {
    label: cut(element.localName + classes(element).slice(0, 2).map((each) => `.${each}`).join(""), 80),
    selector: cut(selectorOf(element), 300),
    text: cut(text.slice(0, 2000).replace(/\s+/g, " ").trim(), 200),
    field,
    box: { x: x / innerWidth, y: y / innerHeight, width: width / innerWidth, height: height / innerHeight },
    width: Math.round(width),
    height: Math.round(height),
    styles,
  };
}

/**
 * The file a development build says the element at a point was written in, as the build names it;
 * null where it says nothing. It reads what frameworks hang on elements, which only the page's own
 * world sees.
 */
export function sourceAt(left: number, top: number): string | null {
  type Fiber = { _debugSource?: { fileName?: string }; _debugStack?: { stack?: string }; return?: Fiber | null };
  type Marked = Element & {
    __vueParentComponent?: { type?: { __file?: string }; parent?: Marked["__vueParentComponent"] };
    __svelte_meta?: { loc?: { file?: string } };
  } & Record<string, unknown>;
  const fromStack = (stack: string): string | null => {
    for (const line of stack.split("\n").slice(1)) {
      const url = /\(?((?:https?|webpack-internal):\/\/.+?):\d+:\d+\)?$/.exec(line.trim())?.[1];
      if (!url || /\/node_modules\/|\/@vite\/|\/@react-refresh/.test(url)) continue;
      const path = url.startsWith("webpack-internal:") ? url.replace(/^.*?\/\.\//, "") : new URL(url).pathname;
      return path.replace(/^\/@fs(?=\/)/, "");
    }
    return null;
  };
  let element = document.elementFromPoint(left * innerWidth, top * innerHeight) as Marked | null;
  for (let steps = 0; element && steps < 20; steps++, element = element.parentElement as Marked | null) {
    const svelte = element.__svelte_meta?.loc?.file;
    if (svelte) return String(svelte).slice(0, 400);
    const vue = element.__vueParentComponent?.type?.__file;
    if (vue) return String(vue).slice(0, 400);
    const key = Object.keys(element).find((each) => each.startsWith("__reactFiber$"));
    const fiber = key ? (element[key] as Fiber) : null;
    if (fiber) {
      const file = fiber._debugSource?.fileName ?? (fiber._debugStack?.stack ? fromStack(fiber._debugStack.stack) : null);
      return file ? String(file).slice(0, 400) : null;
    }
  }
  return null;
}

/** Scrolls what the wheel would have at a point. */
export function scrollAt(left: number, top: number, byX: number, byY: number): void {
  let element = document.elementFromPoint(left * innerWidth, top * innerHeight);
  for (; element; element = element.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(element);
    const scrolls = /auto|scroll/.test(byY ? overflowY : overflowX);
    if (!scrolls) continue;
    const before = [element.scrollLeft, element.scrollTop];
    element.scrollBy({ left: byX, top: byY, behavior: "instant" });
    if (element.scrollLeft !== before[0] || element.scrollTop !== before[1]) return;
  }
  scrollBy({ left: byX, top: byY, behavior: "instant" });
}

/** The text of a call of one of the functions above, with numbers only for arguments. */
export function callOf(asked: (...args: number[]) => unknown, ...args: number[]): string {
  if (!args.every(Number.isFinite)) throw "not a point of the page";
  return `(${asked.toString()})(${args.join(", ")})`;
}
