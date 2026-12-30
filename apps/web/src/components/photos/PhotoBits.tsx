import { useRef, type ReactNode } from "react";
import { Camera, Loader2 } from "lucide-react";
import { toast } from "sonner";
import type { PhotoKind } from "@/api/orderClient";
import { Button } from "@/components/ui/button";
import { shrinkImage } from "@/lib/image";
import { cn } from "@/lib/utils";

/** As the server counts them, for each store and kind; ones asked for again do not count. */
export const MAX_PHOTOS = 5;
export const KIND_LABEL: Record<PhotoKind, string> = { BEFORE: "Before", AFTER: "After" };
export const KINDS: PhotoKind[] = ["BEFORE", "AFTER"];

/** Photos are made small on the phone first, so they go through on a weak signal. */
export async function sendPhotos<T>(files: File[], send: (jpeg: Blob) => Promise<T>): Promise<T | null> {
  let last: T | null = null;
  for (const f of files) last = await send(await shrinkImage(f, { maxSide: 1600 }));
  return last;
}

export function PickPhotos({ label, left, busy, onPick, className }: { label: string; left: number; busy?: boolean; onPick: (files: File[]) => void; className?: string }) {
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
        aria-label={label}
        onChange={(e) => {
          const all = [...(e.target.files ?? [])];
          if (all.length > left) toast.info(`Only ${left} more photo${left === 1 ? "" : "s"} can be added.`);
          if (all.length) onPick(all.slice(0, left));
          e.target.value = "";
        }}
      />
      <Button type="button" size="sm" variant="outline" disabled={busy} className={className} onClick={() => ref.current?.click()}>
        {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Camera className="mr-1.5 h-4 w-4" aria-hidden />} {label}
      </Button>
    </>
  );
}

/** One photo, opened full size in a new tab; `children` sit under it. */
export function Thumb({ src, alt, faded, children }: { src: string; alt: string; faded?: boolean; children?: ReactNode }) {
  return (
    <li className="w-24">
      <a href={src} target="_blank" rel="noopener noreferrer" className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <img src={src} alt={alt} loading="lazy" className={cn("h-24 w-24 rounded-lg border object-cover", faded && "opacity-50")} />
      </a>
      {children}
    </li>
  );
}
