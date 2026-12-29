import { titleCase } from "./title-case";

/** Prints rows as a plain bordered table, from a hidden frame so the page itself is not printed. */
export function printTable(title: string, rows: Record<string, string | number>[]) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const win = frame.contentWindow!;
  const doc = win.document;
  doc.title = titleCase(title);
  const style = doc.createElement("style");
  style.textContent =
    "@page{margin:10mm}body{font:11px sans-serif}h1{font-size:14px;margin:0 0 8px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #888;padding:4px 6px;text-align:left}thead{display:table-header-group}tr{break-inside:avoid}";
  doc.head.appendChild(style);
  const add = (parent: Element, tag: string, text?: string) => {
    const el = doc.createElement(tag);
    if (text !== undefined) el.textContent = text;
    parent.appendChild(el);
    return el;
  };
  add(doc.body, "h1", titleCase(title));
  const table = add(doc.body, "table");
  const heads = Object.keys(rows[0] ?? {});
  const headRow = add(add(table, "thead"), "tr");
  heads.forEach((h) => add(headRow, "th", titleCase(h)));
  const body = add(table, "tbody");
  for (const row of rows) {
    const tr = add(body, "tr");
    heads.forEach((h) => add(tr, "td", String(row[h] ?? "")));
  }
  win.addEventListener("afterprint", () => setTimeout(() => frame.remove(), 0));
  win.focus();
  win.print();
}
