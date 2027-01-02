import { useState } from "react";
import { Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { loadNewVersion, useNewVersion } from "@/lib/new-version";

/**
 * "New Version Ready", under the header (owner, 2027-01-02). The app loads it by itself as soon as
 * nothing can be lost; this is for whoever wants it now. Later puts the bar away until the next one.
 */
export function NewVersion() {
  const version = useNewVersion();
  const [later, setLater] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  if (!version || later === version) return null;
  return (
    <div
      role="status"
      className="fixed left-1/2 top-[calc(4.5rem+env(safe-area-inset-top))] z-40 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full bg-primary py-1 pl-4 pr-1 text-sm font-semibold text-primary-foreground shadow-lg print:hidden"
    >
      <Sparkles className="h-4 w-4 shrink-0" aria-hidden />
      New Version Ready
      <Button
        size="sm"
        className="h-8 rounded-full bg-brand-orange px-3 text-white hover:bg-brand-orange/90"
        disabled={asked}
        onClick={() => {
          setAsked(true);
          void loadNewVersion().finally(() => setAsked(false));
        }}
      >
        Load Now
      </Button>
      <Button
        size="icon"
        variant="ghost"
        className="h-8 w-8 rounded-full text-primary-foreground hover:bg-white/15 hover:text-primary-foreground"
        aria-label="Later"
        title="Later"
        onClick={() => setLater(version)}
      >
        <X className="h-4 w-4" aria-hidden />
      </Button>
    </div>
  );
}
