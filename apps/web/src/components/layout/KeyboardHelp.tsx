import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HELP_EVENT, SHORTCUTS } from "@/hooks/useShortcuts";

/** The list of keys: Alt+H anywhere, or "Keyboard shortcuts" in the account menu. */
export function KeyboardHelp() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(HELP_EVENT, show);
    return () => window.removeEventListener(HELP_EVENT, show);
  }, []);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Everything here works without a mouse. Press Alt + H to see this list again.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-6 md:grid-cols-3">
          {SHORTCUTS.map((group) => (
            <section key={group.title}>
              <h3 className="mb-2 text-sm font-semibold text-primary">{group.title}</h3>
              <dl className="space-y-2.5 text-sm">
                {group.rows.map(([keys, does]) => (
                  <div key={keys}>
                    <dt>
                      <kbd className="inline-block rounded border bg-muted px-1.5 py-0.5 font-mono text-xs font-medium">{keys}</kbd>
                    </dt>
                    <dd className="mt-0.5 text-muted-foreground">{does}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
