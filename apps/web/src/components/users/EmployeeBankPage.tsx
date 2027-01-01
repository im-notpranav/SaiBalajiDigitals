import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, QrCode, Search } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { useTableTools } from "@/components/common/TableTools";
import { SavedQr } from "@/components/payments/PayQr";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchEmployeePay, type EmployeePay } from "@/api/employeeBank";
import { rowOpen } from "@/hooks/useRowLink";
import { roleLabel } from "@/lib/constants";
import { spacedMobile } from "@/lib/upi";
import { BankFields, NO_BANK, applyBankDraft, bankProblem } from "./BankDetails";

/** Something of the account itself is saved, and not the UPI number alone. */
const hasAccount = ({ bank: b }: EmployeePay) => !!b && !!(b.account_name || b.account_number || b.bank_name || b.ifsc);

/**
 * Bank details and payment QR of every employee, for the Admin and Cost Control; the field staff's
 * QR for a CSM (owner, 2026-12-31).
 */
export function EmployeeBankPage({ qrOnly }: { qrOnly: boolean }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<EmployeePay | null>(null);
  const qc = useQueryClient();
  const { data, isPending, error, refetch } = useQuery({ queryKey: ["employee-bank", "all"], queryFn: fetchEmployeePay });
  const words = q.trim().toLowerCase();
  const rolesOf = (p: EmployeePay) => p.roles.map((r) => roleLabel(r));
  const found = (data?.people ?? []).filter((p) => !words || `${p.name} ${p.username} ${rolesOf(p).join(" ")} ${p.bank?.bank_name ?? ""} ${p.bank?.account_number ?? ""} ${p.bank?.upi_number ?? ""}`.toLowerCase().includes(words));
  const t = useTableTools(found, {
    Employee: (p) => p.name,
    Role: rolesOf,
    "Bank Details": (p) => (hasAccount(p) ? "Added" : "Not Added"),
    UPI: (p) => (p.bank?.upi_number ? "Added" : "Not Added"),
    QR: (p) => (p.qr ? "Added" : "Not Added"),
  });
  const close = () => {
    setOpen(null);
    qc.invalidateQueries({ queryKey: ["employee-bank", "all"] });
  };
  return (
    <>
      <PageHeader
        title={qrOnly ? "Field Staff QR" : "Employee Bank Details"}
        description={qrOnly ? "Add or replace the payment QR of pasters, helpers and drivers." : "The bank account, UPI number and payment QR of every employee."}
        crumbs={[{ label: qrOnly ? "Field Staff QR" : "Employee Bank Details" }]}
      />
      <div className="surface-panel mb-4 p-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search employees" placeholder="Search name or role" className="pl-9" />
        </div>
      </div>
      <div className="surface-panel overflow-hidden">
        {isPending ? (
          <LoadingState bare label="Loading employees…" />
        ) : error && !data ? (
          <ErrorState bare title="Couldn't load the employees" error={error} onRetry={() => refetch()} />
        ) : !t.rows.length ? (
          <EmptyState bare icon={QrCode} title={data?.people.length ? "No One Matches" : "No Field Staff In Your Branch Yet"} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead>Employee{t.filter("Employee")}</TableHead>
                <TableHead>Role{t.filter("Role")}</TableHead>
                {!qrOnly && <TableHead>Bank Details{t.filter("Bank Details")}</TableHead>}
                {!qrOnly && <TableHead>UPI Number{t.filter("UPI")}</TableHead>}
                <TableHead>Payment QR{t.filter("QR")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {t.rows.map((p) => (
                <TableRow key={p.id} {...rowOpen(() => setOpen(p))}>
                  <TableCell>
                    <button type="button" className="text-left font-semibold hover:underline" onClick={(e) => { e.stopPropagation(); setOpen(p); }}>{p.name}</button>
                    <div className="text-xs text-muted-foreground">{p.username}</div>
                  </TableCell>
                  <TableCell>{rolesOf(p).join(", ")}</TableCell>
                  {!qrOnly && (
                    <TableCell>
                      {p.bank && hasAccount(p) ? (
                        <>
                          <div>{p.bank.bank_name || p.bank.account_name}</div>
                          <div className="text-xs tabular-nums text-muted-foreground">{[p.bank.account_number, p.bank.ifsc].filter(Boolean).join(" · ")}</div>
                        </>
                      ) : (
                        <span className="text-muted-foreground">Not Added</span>
                      )}
                    </TableCell>
                  )}
                  {!qrOnly && <TableCell className="whitespace-nowrap tabular-nums">{p.bank?.upi_number ? spacedMobile(p.bank.upi_number) : <span className="text-muted-foreground">Not Added</span>}</TableCell>}
                  <TableCell>{p.qr ? <Badge className="bg-success/15 text-success hover:bg-success/20">Added</Badge> : <span className="text-muted-foreground">Not Added</span>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      <Dialog open={!!open} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{open?.name}</DialogTitle>
            <DialogDescription>They are told when you change this.</DialogDescription>
          </DialogHeader>
          {open && (qrOnly ? <SavedQr key={open.id} userId={open.id} name={open.name} /> : <BankEditor key={open.id} person={open} onDone={close} />)}
        </DialogContent>
      </Dialog>
    </>
  );
}

function BankEditor({ person, onDone }: { person: EmployeePay; onDone: () => void }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState(NO_BANK);
  const save = useMutation({
    mutationFn: () => applyBankDraft(person.id, draft, qc),
    onSuccess: (problem) => {
      if (problem) return void toast.error("Not everything was saved", { description: problem });
      toast.success(`Bank details of ${person.name} saved`);
      onDone();
    },
  });
  return (
    <>
      <BankFields name={person.name} userId={person.id} draft={draft} onChange={setDraft} disabled={save.isPending} />
      <DialogFooter>
        <Button variant="outline" onClick={onDone}>Cancel</Button>
        <Button onClick={() => save.mutate()} disabled={save.isPending || (!draft.form && !draft.qr) || !!bankProblem(draft)}>
          {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Save
        </Button>
      </DialogFooter>
    </>
  );
}
