import { Phone } from "lucide-react";
import type { CashContact } from "@/api/billing";
import { cn } from "@/lib/utils";

/** A cash customer's area and phone, the phone ready to call (owner, 2026-12-28). A span, so it fits in a line of text. */
export function CashContactLine({ contact, className }: { contact: CashContact; className?: string }) {
  if (!contact.phone && !contact.area) return <span className={cn("block", className)}>No phone saved</span>;
  return (
    <span className={cn("block", className)}>
      {contact.area}
      {contact.area && contact.phone && " · "}
      {contact.phone && (
        // In a row that opens on click, the phone only calls.
        <a href={`tel:${contact.phone.replace(/[^\d+]/g, "")}`} onClick={(e) => e.stopPropagation()} className="whitespace-nowrap text-primary hover:underline">
          <Phone className="mr-0.5 inline h-3 w-3" aria-hidden />
          {contact.phone}
        </a>
      )}
    </span>
  );
}
