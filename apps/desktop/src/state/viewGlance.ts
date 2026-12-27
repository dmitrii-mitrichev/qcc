// What a plugin's view says in short: the first thing it links to and that thing's state. Read
// from the drawn tree, so it works for any plugin that lists linked items with badges.

type Fields = Record<string, unknown>;

export type ViewTone = "success" | "warning" | "danger";

export type ViewGlance = { title: string; url: string; state?: { text: string; tone?: ViewTone } };

const LINK = /^\[((?:[^\]\\]|\\.)+)\]\(<?(https?:\/\/[^\s>)]+)>?\)/;

const TONES: readonly ViewTone[] = ["danger", "warning", "success"];

export function viewGlance(tree: unknown): ViewGlance | null {
  const drawn = flat(tree);
  const start = drawn.findIndex((node) => linkOf(node) !== null);
  if (start < 0) return null;
  const rest = drawn.slice(start + 1);
  const end = rest.findIndex((node) => node.type === "divider" || linkOf(node) !== null);
  const badges = (end < 0 ? rest : rest.slice(0, end)).filter((node) => node.type === "badge" && typeof node.text === "string");
  const urgent = TONES.slice(0, 2).map((tone) => badges.find((badge) => badge.tone === tone));
  const told = urgent.find((badge) => badge !== undefined) ?? badges[0];
  const tone = TONES.find((each) => each === told?.tone);
  return { ...linkOf(drawn[start]!)!, ...(told && { state: { text: String(told.text), ...(tone && { tone }) } }) };
}

/** `!42` of `!42 Invoice list page`; the whole title if it begins with no number. */
export function shortName(title: string): string {
  return /^[!#]\d+/.exec(title)?.[0] ?? title;
}

function linkOf(node: Fields): { title: string; url: string } | null {
  const [, title, url] = (node.type === "markdown" && typeof node.text === "string" && LINK.exec(node.text)) || [];
  return title && url ? { title: title.replace(/\\(.)/g, "$1"), url } : null;
}

function flat(node: unknown): Fields[] {
  if (typeof node !== "object" || node === null || Array.isArray(node)) return [];
  const fields = node as Fields;
  return [fields, ...(Array.isArray(fields.children) ? fields.children.flatMap(flat) : [])];
}
