import { cn } from "@/lib/utils";
import { shownName } from "@/lib/proper-name";

/** A client, line item or location name: "Bank of India", where the rest of the page has a capital on every word (owner, 2026-12-30). */
export function NameText({ children, className }: { children: string | null | undefined; className?: string }) {
  return children ? <span className={cn("as-typed", className)}>{shownName(children)}</span> : null;
}
