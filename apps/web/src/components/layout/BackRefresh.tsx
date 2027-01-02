import { useState } from "react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { ArrowLeft, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { roleHome, type UserRole } from "@/lib/auth-store";
import { loadNewVersion } from "@/lib/new-version";
import { cn } from "@/lib/utils";

/**
 * Back and Refresh on every page (owner, 2027-01-02): the Android app and the iPhone home-screen app
 * have no browser buttons. `tight` is a phone whose header also holds the branch picker.
 */
export function BackRefresh({ role, tight }: { role: UserRole; tight: boolean }) {
  const router = useRouter();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const home = roleHome[role];
  // Read again at every page. Before the first page of this visit lies another site, or nothing.
  const atHome = useLocation().pathname === home;
  const before = router.history.canGoBack();
  const [asked, setAsked] = useState(false);
  const fetching = useIsFetching() > 0;

  const refresh = async () => {
    if (asked) return;
    setAsked(true);
    try {
      // Everything seen before is asked for again when it is next opened; what shows now, at once.
      const data = navigator.onLine ? qc.invalidateQueries() : undefined;
      // Without an answer the data waits for the internet too, and the button must not.
      if (await loadNewVersion()) await data;
    } finally {
      setAsked(false);
    }
  };

  const size = cn("shrink-0 rounded-full", tight && "max-sm:w-8");
  return (
    <div className="flex shrink-0 items-center">
      <Button
        variant="ghost"
        size="icon"
        className={size}
        aria-label="Back"
        title={before ? "Back" : "Home"}
        disabled={!before && atHome}
        onClick={() => (before ? router.history.back() : void navigate({ to: home }))}
      >
        <ArrowLeft className="h-5 w-5" aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className={size}
        aria-label="Refresh"
        title="Refresh this page"
        aria-busy={asked}
        onClick={() => void refresh()}
      >
        <RotateCw className={cn("h-4.5 w-4.5", asked && fetching && "animate-spin")} aria-hidden />
      </Button>
    </div>
  );
}
