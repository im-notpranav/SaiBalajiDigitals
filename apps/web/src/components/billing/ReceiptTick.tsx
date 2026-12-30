import { Checkbox } from "@/components/ui/checkbox";

/** "Email a receipt": shown only when the client gets one and has an address saved. */
export function ReceiptTick({ to, checked, onChange }: { to: string | null | undefined; checked: boolean; onChange: (on: boolean) => void }) {
  if (!to) return null;
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <Checkbox className="mt-0.5" checked={checked} onCheckedChange={(on) => onChange(on === true)} />
      <span className="min-w-0">Email a receipt to <span className="as-typed break-all">{to}</span></span>
    </label>
  );
}

/** What the toast adds once a payment is saved. */
export const receiptNote = (asked: boolean, sent: string | null | undefined) =>
  sent ? <>A receipt is on its way to <span className="as-typed">{sent}</span>.</> : asked ? "The receipt could not be sent. Use Email Receipt beside the payment." : undefined;
