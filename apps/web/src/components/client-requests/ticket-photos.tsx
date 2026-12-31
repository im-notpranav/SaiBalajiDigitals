import { useRef } from "react";
import { ImagePlus, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { addTicketPhoto, MAX_TICKET_PHOTOS, type MyTicket } from "@/api/clientRequests";
import { friendlyError } from "@/lib/friendly-error";
import { shrinkImage } from "@/lib/image";

/** Shrinks and sends each picture; answers how many did not go. */
export async function sendPhotos(id: number, files: File[]) {
  let failed = 0;
  let last: MyTicket | null = null;
  let why = "";
  for (const file of files) {
    try {
      last = await addTicketPhoto(id, await shrinkImage(file, { maxSide: 1600 }));
    } catch (e) {
      failed++;
      why = friendlyError(e);
    }
  }
  if (failed) toast.error(`${failed} photo${failed === 1 ? " was" : "s were"} not added`, { description: why });
  return last;
}

export function PhotoButton({ left, busy, onPick }: { left: number; busy?: boolean; onPick: (files: File[]) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  if (left <= 0) return null;
  return (
    <>
      <input
        ref={ref}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        aria-label="Photos"
        onChange={(e) => {
          const all = [...(e.target.files ?? [])];
          if (all.length > left) toast.info(`Only ${left} more photo${left === 1 ? "" : "s"} can be added.`);
          if (all.length) onPick(all.slice(0, left));
          e.target.value = "";
        }}
      />
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ImagePlus className="mr-1.5 h-4 w-4" />} Add photo
      </Button>
    </>
  );
}

/** The pictures picked for a request that is not sent yet. */
export function PhotoPicker({ files, onChange }: { files: File[]; onChange: (files: File[]) => void }) {
  return (
    <div className="grid gap-1.5">
      <Label>Photos (optional, up to {MAX_TICKET_PHOTOS})</Label>
      <div className="flex flex-wrap items-center gap-2">
        {files.map((file, i) => (
          <span key={`${file.name}${i}`} className="inline-flex max-w-[12rem] items-center gap-1 rounded-full border bg-background py-0.5 pl-3 pr-1 text-xs">
            <span className="as-typed truncate">{file.name}</span>
            <button type="button" aria-label={`Remove ${file.name}`} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full hover:bg-muted" onClick={() => onChange(files.filter((_, x) => x !== i))}>
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </span>
        ))}
        <PhotoButton left={MAX_TICKET_PHOTOS - files.length} onPick={(more) => onChange([...files, ...more])} />
      </div>
    </div>
  );
}
