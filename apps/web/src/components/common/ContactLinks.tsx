import { MapPin, Phone } from "lucide-react";
import { storeMapHref } from "@/lib/store-map";
import { cn } from "@/lib/utils";

const ROUND =
  "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border text-primary transition-colors active:bg-accent";

/** A round button that opens the phone's dialler with the number filled in. */
export function CallLink({
  phone,
  name,
  className,
}: {
  phone: string;
  name: string;
  className?: string;
}) {
  return (
    <a href={`tel:${phone}`} aria-label={`Call ${name}`} className={cn(ROUND, className)}>
      <Phone className="h-4 w-4" />
    </a>
  );
}

/** A round button that opens Google Maps at the store. */
export function MapLink({
  store,
  className,
}: {
  store: Parameters<typeof storeMapHref>[0];
  className?: string;
}) {
  return (
    <a
      href={storeMapHref(store)}
      target="_blank"
      rel="noreferrer"
      aria-label={`Map to ${store.store_name || store.area_name}`}
      className={cn(ROUND, className)}
    >
      <MapPin className="h-4 w-4" />
    </a>
  );
}
