import { useState } from "react";
import type { Book, BookRow } from "@/api/registers";
import { isOverseer, useAuth } from "@/lib/auth-store";
import { cn } from "@/lib/utils";
import { bookColumns, bookFilters, Opened } from "./BookView";
import { Figures, num, plural, rs, TablePanel } from "./register-parts";
import { RegisterTable, type RegisterColumn } from "./RegisterTable";
import { OrderDetails } from "./registers";

/**
 * Pending 2nd Invoice & GRN (owner, 2027-01-02): how many bills of each CSM wait for their signed
 * copy and their goods receipt note, young and old. Every name, count and amount opens its bills.
 */

/** Late after this many days, as in the heading of the report. */
const LIMIT = 15;
type Paper = "copy" | "grn";
interface Pick {
  csm: string;
  /** Left out when the name was pressed: every bill of that CSM. */
  paper?: Paper;
  late?: boolean;
}
const BLOCK: Record<Paper, string> = { copy: "bg-[#ff7a00]", grn: "bg-[#1e8e4e]" };
const PAPER: Record<Paper, string> = { copy: "2nd Invoice", grn: "GRN" };

export function PapersReport({ data }: { data: Book }) {
  const [pick, setPick] = useState<Pick | null>(null);
  const role = useAuth().user?.role;
  const bills = data.bills!;
  const same = (p: Pick) => pick?.csm === p.csm && pick.paper === p.paper && pick.late === p.late;
  const press = (p: Pick, text: string, about: string, red?: boolean) => (
    <button
      type="button"
      aria-pressed={same(p)}
      aria-label={about}
      onClick={() => setPick(same(p) ? null : p)}
      className={cn(
        "min-h-8 rounded-md px-1.5 py-1 font-bold tabular-nums underline-offset-4 hover:bg-[#1d6ff2]/15 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        red ? "text-[#e00000] dark:text-[#ff8a80]" : "text-[#1557c4] dark:text-[#7db1ff]",
        same(p) && "bg-[#ff7a00]/30",
      )}
    >
      {text}
    </button>
  );
  const total = (rows: BookRow[], key: string) => rows.reduce((n, r) => n + Number(r[key] ?? 0), 0);
  const columns: RegisterColumn<BookRow>[] = [
    { heads: ["S.No"], width: 6, cell: (r) => <span className="inline-block py-1">{r.sno}</span>, total: () => "Grand Total" },
    { heads: ["CSM Name"], width: 16, tone: "key", cell: (r) => press({ csm: String(r.csm) }, String(r.csm), `Every bill of ${r.csm}`) },
    ...(["copy", "grn"] as const).flatMap((paper) =>
      [false, true].flatMap((late): RegisterColumn<BookRow>[] => {
        const key = `${paper}${late ? 2 : 1}`;
        const span = late ? `Above ${LIMIT} Days` : `0-${LIMIT} Days`;
        const shared = { headClass: BLOCK[paper] };
        const red = late ? "text-[#e00000] dark:text-[#ff8a80]" : undefined;
        const cell = (r: BookRow, text: string) => (r[key] ? press({ csm: String(r.csm), paper, late }, text, `${r.csm}, ${PAPER[paper]} ${span}: ${text}`, late) : <span className="inline-block px-1.5 py-1">-</span>);
        return [
          { ...shared, heads: [`${PAPER[paper]} ${span}`], width: 8.5, align: "center", cell: (r) => cell(r, num(Number(r[key]))), total: (rows) => <span className={red}>{num(total(rows, key)).replace(/^0$/, "-")}</span> },
          { ...shared, heads: [`Amount (${span})`], card: `${PAPER[paper]} Amount (${span})`, width: 11, align: "right", cell: (r) => cell(r, rs(Number(r[`${key}_amount`]))), total: (rows) => <span className={red}>{total(rows, `${key}_amount`) ? rs(total(rows, `${key}_amount`)) : "-"}</span> },
        ];
      }),
    ),
  ];
  const behind = pick ? bills.rows.filter((r) => r.csm === pick.csm && (!pick.paper || (r[pick.paper] === "Pending" && Number(r.age) > LIMIT === pick.late))) : [];
  const picked = pick && (pick.paper ? `${PAPER[pick.paper]}, ${pick.late ? `above ${LIMIT} days` : `0 to ${LIMIT} days`}` : "every bill with a paper to come");
  return (
    <div className="grid gap-4">
      <Figures items={data.figures.map((f) => ({ label: f.label, value: f.kind === "money" ? rs(f.value) : num(f.value), note: f.note }))} />
      <TablePanel title={data.heading ?? "Pending 2nd Invoice & GRN"} description="Press a name, a count or an amount to see its bills.">
        <RegisterTable rows={data.view.rows} rowKey={(r) => String(r.csm)} search="CSM" empty={data.view.empty} min={940} filters={{ "CSM Name": (r) => String(r.csm) }} columns={columns} />
      </TablePanel>
      {pick && (
        <Opened at={`${pick.csm}|${pick.paper}|${pick.late}`}>
          <TablePanel title={`${pick.csm}: ${plural(behind.length, "bill")}`} description="The oldest first, aged from the date on the bill." picked={picked} onClear={() => setPick(null)}>
            <RegisterTable
              key={`${pick.csm}|${pick.paper}|${pick.late}`}
              rows={behind}
              rowKey={(r) => String(r.invoice_id)}
              search="Invoice, order, client"
              filters={bookFilters(bills.cols)}
              columns={bookColumns(bills.cols, bills.stack, bills.bands)}
              detail={role === "ADMIN" || isOverseer(role) ? (r) => <OrderDetails id={Number(r.order_id)} /> : undefined}
            />
          </TablePanel>
        </Opened>
      )}
    </div>
  );
}
