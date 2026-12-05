/** The boxes a flex row lays out: its children, and theirs where a child is `display: contents`. */
export function flexItems(row: Element): Element[] {
  const items: Element[] = [];
  for (const child of row.children) {
    if (getComputedStyle(child).display === "contents") items.push(...flexItems(child));
    else items.push(child);
  }
  return items;
}

/** The end of a row's content box, left to right. */
export function rowEnd(row: Element): number {
  return row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
}

/** Free room at the end of a one-line flex row; negative where its items overflow it. */
export function rowRoom(row: Element): number {
  const start = row.getBoundingClientRect().left + parseFloat(getComputedStyle(row).paddingLeft);
  const end = flexItems(row).reduce((last, item) => {
    const box = item.getBoundingClientRect();
    return box.width > 0 ? Math.max(last, box.right) : last;
  }, start);
  return rowEnd(row) - end;
}
