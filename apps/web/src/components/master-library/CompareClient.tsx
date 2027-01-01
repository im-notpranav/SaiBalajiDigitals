import { NameText } from "@/components/common/NameText";
import { useState } from "react";
import { Loader2, X } from "lucide-react";
import type { MasterEntry, NameRequest } from "@/api/masterLibrary";
import { SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { clashOf } from "./names";
import { ArchivedBadge } from "./shared";

const FIELDS = [
  ["name", "Name"],
  ["short_name", "Short name"],
  ["address", "Address"],
  ["state", "State"],
  ["gstin", "GSTIN"],
  ["contact_person", "Contact person"],
  ["contact_number", "Contact number"],
  ["email", "Email"],
  ["csm_name", "CSM"],
] as const;

const textOf = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const flat = (v: unknown) => textOf(v).replace(/\s+/g, "").toLowerCase();
/** The last ten digits, so +91 and 0 in front do not matter. */
const phone = (v: unknown) => {
  const digits = textOf(v).replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
};

/** Clients in the list that the request may be about, and what they share with it. */
export function sameClients(request: NameRequest, entries: MasterEntry[]): { entry: MasterEntry; why: string[] }[] {
  const asked = request.details ?? {};
  const named = clashOf(entries, request.name);
  return entries
    .map((entry) => ({
      entry,
      why: [
        entry.id === named?.id || entry.id === request.same_as_id ? "name" : "",
        flat(asked.gstin) && flat(asked.gstin) === flat(entry.gstin) ? "GSTIN" : "",
        phone(asked.contact_number) && phone(asked.contact_number) === phone(entry.contact_number) ? "contact number" : "",
        flat(asked.email) && flat(asked.email) === flat(entry.email) ? "email" : "",
      ].filter(Boolean),
    }))
    .filter((x) => x.why.length > 0)
    .slice(0, 5);
}

/** The client as it is beside what the CSM asked for; ticked details replace the client's (owner, 2026-12-28). */
export function CompareClient({
  request,
  client,
  busy,
  onSave,
  onDifferent,
  onAnswer,
}: {
  request: NameRequest;
  client: MasterEntry;
  busy: boolean;
  onSave: (take: string[]) => void;
  onDifferent: () => void;
  onAnswer: (how: Answer) => void;
}) {
  const rows = FIELDS.map(([key, label]) => {
    const now = key === "csm_name" ? textOf(client.csmUser?.name) || textOf(client.csm_name) : textOf((client as unknown as Record<string, unknown>)[key]);
    const asked = key === "name" ? request.name : textOf(request.details?.[key]);
    return { key: key as string, label, now, asked, differs: !!asked && asked.toLowerCase() !== now.toLowerCase() };
  });
  // Only what the client lacks is ticked to start with: nothing it has changes unless picked.
  const [take, setTake] = useState(() => new Set(rows.filter((r) => r.differs && !r.now).map((r) => r.key)));
  const flip = (key: string) =>
    setTake((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const sameName = client.name.trim().toLowerCase() === request.name.trim().toLowerCase();
  return (
    <div className="grid gap-4">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold"><NameText>{client.name}</NameText></span>
        {client.code && <span className="font-mono text-xs text-muted-foreground">{client.code}</span>}
        {!client.is_active && <ArchivedBadge />}
        {!client.is_active && <span className="text-xs text-muted-foreground">Saving makes it active again.</span>}
      </p>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-blue-500/5 text-left text-xs text-muted-foreground">
              <th scope="col" className="px-3 py-2 font-medium">Detail</th>
              <th scope="col" className="px-3 py-2 font-medium">In the list now</th>
              <th scope="col" className="px-3 py-2 font-medium">Asked for</th>
              <th scope="col" className="px-3 py-2 font-medium">Change</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={cn("border-b align-top last:border-0", r.differs && "bg-orange-500/5")}>
                <th scope="row" className="whitespace-nowrap px-3 py-2 text-left font-medium">{r.label}</th>
                <td className={cn("min-w-40 break-words px-3 py-2", take.has(r.key) && r.now && "text-muted-foreground line-through")}>{r.now || <span className="text-muted-foreground">Empty</span>}</td>
                <td className={cn("min-w-40 break-words px-3 py-2", take.has(r.key) && "font-medium text-primary")}>{r.asked || <span className="text-muted-foreground">Not given</span>}</td>
                <td className="px-3 py-2">
                  {r.differs ? (
                    <label className="flex min-h-6 items-center gap-2">
                      <Checkbox checked={take.has(r.key)} onCheckedChange={() => flip(r.key)} aria-label={`Change ${r.label.toLowerCase()}`} />
                    </label>
                  ) : (
                    <span className="text-xs text-muted-foreground">{r.asked ? "Same" : ""}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {take.has("name") && <p className="text-xs text-muted-foreground">The new name goes on all of this client&rsquo;s orders.</p>}
      <DialogFooter className="flex-wrap gap-2 sm:space-x-0">
        <Button type="button" variant="destructive" onClick={() => onAnswer("reject")} disabled={busy}>
          <X className="mr-1 h-4 w-4" aria-hidden /> Reject
        </Button>
        <SendBackButton onClick={() => onAnswer("back")} disabled={busy} />
        <Button type="button" variant="outline" onClick={onDifferent} disabled={busy} title={sameName ? "Give the new one a different name, as two clients cannot share one" : undefined}>
          It is a different client
        </Button>
        <Button type="button" onClick={() => onSave([...take])} disabled={busy}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {take.size ? `Change ${take.size} detail${take.size === 1 ? "" : "s"}` : "Keep it as it is"}
        </Button>
      </DialogFooter>
    </div>
  );
}
