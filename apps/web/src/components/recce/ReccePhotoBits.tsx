import { useRef } from "react";
import { Camera, ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { reccePhotoUrl, type PhotoRef } from "@/api/recces";
import { cn } from "@/lib/utils";

/** Two ways to add a photo: the camera, or the gallery (owner, 2026-12-12). */
export function PickButtons({
  onPick,
  busy,
  compact,
}: {
  onPick: (f: File) => void;
  busy?: boolean;
  compact?: boolean;
}) {
  const cam = useRef<HTMLInputElement>(null);
  const gal = useRef<HTMLInputElement>(null);
  const take = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) onPick(file);
  };
  return (
    <div className="grid grid-cols-2 gap-2">
      <input
        ref={cam}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={take}
      />
      <input ref={gal} type="file" accept="image/*" className="hidden" onChange={take} />
      <Button
        type="button"
        className={cn("h-11 min-w-0 px-2", compact && "h-10")}
        onClick={() => cam.current?.click()}
        disabled={busy}
      >
        <Camera className="mr-1.5 h-4 w-4 shrink-0" /> <span className="truncate">Camera</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        className={cn("h-11 min-w-0 px-2", compact && "h-10")}
        onClick={() => gal.current?.click()}
        disabled={busy}
      >
        <ImageIcon className="mr-1.5 h-4 w-4 shrink-0" /> <span className="truncate">Gallery</span>
      </Button>
    </div>
  );
}

/**
 * A photo in a frame of fixed size (the className sets it). The picture is fitted inside the
 * frame, so photos of any shape never spill over what is next to them.
 */
export function Thumb({
  recceId,
  photo,
  src,
  className,
  cover,
}: {
  recceId: number;
  photo: PhotoRef | null;
  /** A local preview to show instead (a photo not uploaded yet). */
  src?: string;
  className?: string;
  /** Fill the frame and cut the edges (small list icons) instead of showing the whole photo. */
  cover?: boolean;
}) {
  const url = src ?? (photo ? reccePhotoUrl(recceId, photo.id) : null);
  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-md border bg-muted/40",
        !url && "border-dashed",
        className,
      )}
    >
      {url ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          className={cn(
            "absolute inset-0 h-full w-full",
            cover ? "object-cover" : "object-contain",
          )}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center text-muted-foreground">
          <ImageIcon className="h-6 w-6" />
        </div>
      )}
    </div>
  );
}
