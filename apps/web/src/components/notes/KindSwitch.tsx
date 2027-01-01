import { ListTodo, StickyNote } from "lucide-react";
import { cn } from "@/lib/utils";

const KINDS = [
  { list: false, label: "Note", icon: StickyNote },
  { list: true, label: "To-do list", icon: ListTodo },
];

/** A note of plain text, or a list of things to tick. */
export function KindSwitch({
  list,
  onChange,
  newKey,
}: {
  list: boolean;
  onChange: (list: boolean) => void;
  /** The New shortcut lands on the chosen one (hooks/useShortcuts.ts). */
  newKey?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Note or to-do list"
      className="inline-flex rounded-lg border bg-muted p-0.5"
    >
      {KINDS.map(({ list: is, label, icon: Icon }) => (
        <button
          key={label}
          type="button"
          role="radio"
          aria-checked={list === is}
          data-key={newKey && list === is ? "new" : undefined}
          onClick={() => onChange(is)}
          className={cn(
            "flex h-8 items-center gap-1.5 rounded-md px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            list === is
              ? "bg-primary text-primary-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon size={15} aria-hidden />
          {label}
        </button>
      ))}
    </div>
  );
}
