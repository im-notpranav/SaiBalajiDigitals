import { useSyncExternalStore } from "react";
import { LayoutGrid, ListChecks, ListTodo } from "lucide-react";
import { useAuth } from "@/lib/auth-store";
import { cn } from "@/lib/utils";

export type Look = "grid" | "todo" | "simple";

const LOOKS = [
  { key: "grid", label: "Grid", title: "Every note as a card", icon: LayoutGrid },
  { key: "todo", label: "To-Do", title: "Only the to-do lists", icon: ListTodo },
  { key: "simple", label: "Simple", title: "One line for each task", icon: ListChecks },
] as const;

/** What was picked in this visit, for a browser that keeps nothing. */
const picked = new Map<string, Look>();
const listeners = new Set<() => void>();
const listen = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
function read(key: string): Look {
  let saved = picked.get(key) as string | null | undefined;
  try {
    saved ??= localStorage.getItem(key);
  } catch {
    /* storage may be off */
  }
  return LOOKS.find((l) => l.key === saved)?.key ?? "grid";
}

/**
 * How the notes are shown (owner, 2027-01-02), remembered for this person on this device. The page
 * and the small window show the same one.
 */
export function useLook(): [Look, (look: Look) => void] {
  const key = `sb-notes-look:${useAuth().user?.id ?? "anyone"}`;
  const look = useSyncExternalStore(
    listen,
    () => read(key),
    () => "grid" as const,
  );
  return [
    look,
    (next) => {
      picked.set(key, next);
      try {
        localStorage.setItem(key, next);
      } catch {
        /* it still changes for now */
      }
      listeners.forEach((fn) => fn());
    },
  ];
}

export function LookSwitch({ look, onChange }: { look: Look; onChange: (look: Look) => void }) {
  return (
    <div
      role="radiogroup"
      aria-label="Show notes as"
      className="inline-flex shrink-0 rounded-lg border bg-muted p-0.5"
    >
      {LOOKS.map(({ key, label, title, icon: Icon }) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={look === key}
          title={title}
          onClick={() => onChange(key)}
          className={cn(
            "flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            look === key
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
