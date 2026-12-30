import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Maximize2, QrCode, Upload } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiErrorMessage } from "@/api/allocation";
import { QR_ACCEPT, fetchSavedQr, fileUrl, formatWhen, saveQr, type PayQr } from "@/api/payments";

/** The UPI QR people are paid on (owner, 2026-12-30): shown to pay, and replaced by its owner or an Admin. */

/** A QR that opens large enough to scan off the screen. */
export function QrPicture({ src, name, className }: { src: string; name: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Show ${name}'s QR larger`}
        className={cn("group relative block h-28 w-28 shrink-0 overflow-hidden rounded-xl border bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
      >
        <img src={src} alt={`${name}'s UPI QR`} className="h-full w-full object-contain" />
        <span className="absolute bottom-1 right-1 rounded-md bg-primary p-1 text-primary-foreground" aria-hidden>
          <Maximize2 className="h-3 w-3" />
        </span>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md gap-3 p-4">
          <DialogHeader>
            <DialogTitle>{name}</DialogTitle>
            <DialogDescription>Scan this QR with a UPI app to pay.</DialogDescription>
          </DialogHeader>
          <img src={src} alt={`${name}'s UPI QR`} className="max-h-[75dvh] w-full rounded-xl bg-white object-contain" />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Opens the gallery or camera for one QR photo. */
export function QrPickButton({ label, onPick, busy, primary }: { label: string; onPick: (f: File) => void; busy?: boolean; primary?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button type="button" size="sm" variant={primary ? "default" : "outline"} disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Upload className="mr-1.5 h-4 w-4" aria-hidden />}
        {label}
      </Button>
      <input
        ref={ref}
        type="file"
        accept={QR_ACCEPT}
        aria-label={label}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onPick(f);
          e.target.value = "";
        }}
      />
    </>
  );
}

/** A chosen file's address for an <img>, released when it changes. */
export function useFileSrc(file: File | null) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return setSrc(null);
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src;
}

/** Saves a QR: one's own, or a field person's when an Admin does it. */
export function useSaveQr(userId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => saveQr(file, userId),
    onSuccess: (res) => {
      toast.success("QR saved");
      qc.setQueryData(["pay-qr", userId ?? "me"], res);
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
    },
    onError: (err) => toast.error("QR not saved", { description: err instanceof Error && !("response" in err) ? err.message : apiErrorMessage(err, "Try again.") }),
  });
}

export const qrWhen = (qr: PayQr) => `Updated ${formatWhen(qr.updated_at)}${qr.updated_by ? ` by ${qr.updated_by.name}` : ""}`;

/** The saved QR with a button to add or replace it. */
export function SavedQr({ userId, name }: { userId?: number; name: string }) {
  const { data, isLoading, error } = useQuery({ queryKey: ["pay-qr", userId ?? "me"], queryFn: () => fetchSavedQr(userId) });
  const save = useSaveQr(userId);
  const qr = data?.qr;
  return (
    <div className="flex items-center gap-4">
      {isLoading ? (
        <div className="h-28 w-28 shrink-0 animate-pulse rounded-xl bg-muted" />
      ) : qr ? (
        <QrPicture src={fileUrl(qr.url)} name={name} />
      ) : (
        <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-xl border border-dashed text-muted-foreground">
          <QrCode className="h-10 w-10" aria-hidden />
        </div>
      )}
      <div className="grid min-w-0 gap-2">
        <p className="text-xs text-muted-foreground" role="status">
          {error ? apiErrorMessage(error, "Could not load the QR.") : qr ? qrWhen(qr) : isLoading ? "Loading…" : "No QR saved yet. Add a clear photo or screenshot of the UPI QR."}
        </p>
        <div>
          <QrPickButton label={qr ? "Update QR" : "Add QR"} primary={!qr} busy={save.isPending} onPick={(f) => save.mutate(f)} />
        </div>
      </div>
    </div>
  );
}

/** The signed-in field person's own QR, on their Payments and Profile pages. */
export function MyQrPanel({ name, className }: { name: string; className?: string }) {
  return (
    <section aria-labelledby="my-qr" className={cn("surface-panel p-4", className)}>
      <h2 id="my-qr" className="text-sm font-semibold">My Payment QR</h2>
      <p className="mb-3 mt-1 text-xs text-muted-foreground">Cost Control scans this to pay you.</p>
      <SavedQr name={name} />
    </section>
  );
}
