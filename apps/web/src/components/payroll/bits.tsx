import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { banksQuery } from "@/api/banks";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { friendlyError } from "@/lib/friendly-error";

/** Small pieces the payroll pages share. */

/** "2027-01" as "January 2027". */
export const monthName = (month: string) => format(new Date(`${month}-01T00:00:00`), "MMMM yyyy");
export const shortDay = (day: string) => format(new Date(`${day}T00:00:00`), "dd MMM yyyy");
/** Whole rupees; every figure of payroll is. */
export const rs = (n: number) => `${n < 0 ? "−" : ""}₹${Math.abs(n).toLocaleString("en-IN")}`;
/** "1 day", "3 days". */
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const digits = (text: string, max = 8) => text.replace(/\D/g, "").slice(0, max);

/** One change: says so when saved, says why when not, and loads the lists it touches again. */
export function useAct<T>(
  run: (v: T) => Promise<unknown>,
  { keys, done, after }: { keys: (readonly unknown[])[]; done: string; after?: () => void },
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      for (const queryKey of [...keys, ["pending-tasks"], ["admin-waiting"]])
        void qc.invalidateQueries({ queryKey });
      toast.success(done);
      after?.();
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
}

export function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** A box for whole rupees. */
export function Rupees({
  id,
  value,
  onChange,
  placeholder,
  label,
  max,
  className,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  label?: string;
  max?: number;
  className?: string;
}) {
  return (
    <Input
      id={id}
      aria-label={label}
      inputMode="numeric"
      autoComplete="off"
      placeholder={placeholder}
      className={className}
      value={value}
      onChange={(e) => onChange(digits(e.target.value, max))}
    />
  );
}

/** The bank money goes out of. `none` adds a first choice that moves no money. */
export function BankPick({
  id,
  value,
  onChange,
  none,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  none?: string;
}) {
  const { data = [] } = useQuery(banksQuery);
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id}>
        <SelectValue placeholder="Pick the bank" />
      </SelectTrigger>
      <SelectContent>
        {none && <SelectItem value="none">{none}</SelectItem>}
        {data
          .filter((b) => b.status === "ACTIVE")
          .map((b) => (
            <SelectItem key={b.id} value={String(b.id)}>
              {b.short_name}
            </SelectItem>
          ))}
      </SelectContent>
    </Select>
  );
}
