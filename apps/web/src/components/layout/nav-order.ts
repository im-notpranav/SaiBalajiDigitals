/** The order of the menu, the usual one or the person's own (owner, 2026-12-29). */
export interface Placed {
  to: string;
  group?: string;
}

/** One line of the menu's top level: a page on its own, or a whole module. */
export interface Entry<T> {
  key: string;
  group?: string;
  items: T[];
}

const moduleKey = (group: string) => `module:${group}`;

/** Each module's pages gathered at its first one, and the plain pages between them. */
export function entriesOf<T extends Placed>(items: T[]): Entry<T>[] {
  const out: Entry<T>[] = [];
  const modules = new Map<string, Entry<T>>();
  for (const item of items) {
    const found = item.group && modules.get(item.group);
    if (found) {
      found.items.push(item);
      continue;
    }
    const entry: Entry<T> = { key: item.group ? moduleKey(item.group) : item.to, group: item.group, items: [item] };
    out.push(entry);
    if (item.group) modules.set(item.group, entry);
  }
  return out;
}

/**
 * The usual menu in the person's order. An address no longer in their menu is left out, and a page
 * added since they chose stays after the page it usually follows.
 */
export function arrange<T extends Placed>(items: T[], ordered: string[]): T[] {
  if (!ordered.length) return items;
  const by = new Map(items.map((i) => [i.to, i]));
  const chosen = new Set(ordered);
  const out = [...chosen].flatMap((to) => by.get(to) ?? []);
  items.forEach((item, i) => {
    if (chosen.has(item.to)) return;
    const before = items[i - 1];
    out.splice(before ? out.indexOf(before) + 1 : 0, 0, item);
  });
  return entriesOf(out).flatMap((e) => e.items);
}

/** The list with one of its members a place up or down. */
export function moved<T>(list: T[], at: number, by: -1 | 1): T[] {
  const to = at + by;
  if (at < 0 || to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[at], next[to]] = [next[to]!, next[at]!];
  return next;
}
