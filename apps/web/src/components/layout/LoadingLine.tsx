import { useEffect, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { WifiOff } from "lucide-react";

/**
 * Says what the app is doing when a click has no answer yet: a line along the top while the next
 * page loads, and a note while there is no internet. Without them a slow page looks stuck.
 */
export function LoadingLine() {
  const loading = useRouterState({ select: (s) => s.isLoading });
  const [slow, setSlow] = useState(false);
  const [offline, setOffline] = useState(() => !navigator.onLine);

  // Most pages open at once; a line that flashes each time would only distract.
  useEffect(() => {
    if (!loading) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 150);
    return () => clearTimeout(t);
  }, [loading]);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  return (
    <>
      {slow && (
        <div role="progressbar" aria-label="Opening page" className="fixed inset-x-0 top-0 z-[100] h-1 overflow-hidden bg-primary/15">
          <div className="loading-line h-full w-1/3 bg-brand-orange" />
        </div>
      )}
      {offline && (
        <div role="status" className="fixed left-1/2 top-3 z-[100] inline-flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full bg-orange-600 px-4 py-2 text-xs font-semibold text-white shadow-lg">
          <WifiOff className="h-4 w-4" aria-hidden /> No internet. Changes will not save until it is back.
        </div>
      )}
    </>
  );
}
