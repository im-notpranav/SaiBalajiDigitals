import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mobileOk, type CashPerson } from "@/lib/cash-customer";
import { LocationCombobox } from "./AutocompleteComboboxes";

const fieldLabel = "text-xs font-medium text-muted-foreground";

/** Who an order for the shared "Cash Customer" client is for: asked on the order itself (owner, 2026-12-29). */
export function CashCustomerFields({ value, onChange, idPrefix, keepAsked }: { value: CashPerson; onChange: (p: CashPerson) => void; idPrefix: string; keepAsked?: boolean }) {
  const set = (k: keyof CashPerson, v: string) => onChange({ ...value, [k]: v });
  const digits = value.phone.replace(/\D/g, "").length;
  const phoneBad = digits >= 10 && !mobileOk(value.phone);
  return (
    <fieldset className="rounded-xl border border-orange-500/40 bg-orange-500/5 p-3">
      <legend className="px-1 text-xs font-semibold text-orange-700 dark:text-orange-300">Cash customer&rsquo;s details</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <Label htmlFor={`${idPrefix}-name`} className={fieldLabel}>Customer / Client name *</Label>
          <Input id={`${idPrefix}-name`} value={value.name} onChange={(e) => set("name", e.target.value)} maxLength={100} autoComplete="off" className="mt-1 h-9" />
        </div>
        <div>
          <Label htmlFor={`${idPrefix}-phone`} className={fieldLabel}>Phone *</Label>
          <Input
            id={`${idPrefix}-phone`}
            value={value.phone}
            onChange={(e) => set("phone", e.target.value)}
            maxLength={20}
            inputMode="tel"
            autoComplete="off"
            placeholder="e.g. 98480 12345"
            aria-invalid={phoneBad}
            className="mt-1 h-9"
          />
          {phoneBad && <p className="mt-1 text-xs text-destructive">Type a 10-digit Indian mobile number.</p>}
        </div>
        <div>
          <Label htmlFor={`${idPrefix}-area`} className={fieldLabel}>Area *</Label>
          <LocationCombobox id={`${idPrefix}-area`} value={value.area} onChange={(v) => set("area", v)} keepAsked={keepAsked} className="mt-1 h-9" />
        </div>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">The order shows this name. It goes straight to Payments.</p>
    </fieldset>
  );
}
