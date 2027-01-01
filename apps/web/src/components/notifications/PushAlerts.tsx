import { titleCase } from "@/lib/title-case";
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { BellRing, BellOff, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/lib/auth-store";
import { chatOnScreen } from "@/lib/chat-dock";
import { useInstallPlatform } from "@/lib/install";
import { listenForBell } from "@/lib/live-bell";
import { syncPush, usePush, type PushState } from "@/lib/push";
import { sendTestAlert } from "@/api/notifications";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/**
 * Keeps push alerts working while someone is signed in: signs this device up again for whoever is
 * signed in now (only if it already allowed alerts), refreshes the bell the moment an alert
 * arrives, and opens the page of an alert tapped while the app was already open.
 */
export function PushBridge() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  useEffect(() => {
    if (user?.id) void syncPush();
  }, [user?.id]);

  // The bell and the count on Chat update at once also where alerts are off.
  useEffect(() => {
    if (!user?.id) return;
    return listenForBell(
      () => void queryClient.invalidateQueries({ queryKey: ["notifications"] }),
      () => void queryClient.invalidateQueries({ queryKey: ["chat"] }),
    );
  }, [user?.id, queryClient]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { type?: string; url?: string; chat?: number } | null;
      if (msg?.type === "sb-push") {
        // The worker shows no alert for a chat that is on screen (public/sw.js).
        e.ports[0]?.postMessage(!!msg.chat && chatOnScreen(msg.chat));
        // A chat message is not in the bell (owner, 2027-01-01).
        void queryClient.invalidateQueries({ queryKey: [msg.chat ? "chat" : "notifications"] });
      }
      if (msg?.type === "sb-open" && msg.url) {
        const url = new URL(msg.url, window.location.origin);
        if (url.origin === window.location.origin) navigate({ href: url.pathname + url.search });
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [queryClient, navigate]);

  return null;
}

const BLOCKED_HELP =
  "Alerts are blocked here. On Android: Settings > Apps > SBD BMS (or Chrome) > Notifications. In a browser: the lock icon beside the address > Notifications > Allow.";

function useTurnOn() {
  const { enable } = usePush();
  const [busy, setBusy] = useState(false);
  const turnOn = async () => {
    setBusy(true);
    try {
      const after: PushState = await enable();
      if (after === "on") toast.success("Alerts are on for this device.");
      else if (after === "blocked") toast.error(BLOCKED_HELP);
      else toast.error("Alerts could not be turned on. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };
  return { busy, turnOn };
}

const DISMISS_KEY = "sbd:push-banner-dismissed";

/**
 * The ask to turn alerts on.
 *  - `page`: on the Notifications page. Also explains the iPhone and "blocked" cases, and offers
 *    to turn alerts off again.
 *  - `app`: across the portal, in the installed app (Android app, home-screen icon) and on a
 *    laptop or desktop browser (owner, 2026-12-20: alerts on the laptop too), until alerts are on
 *    or the person closes it. A phone's browser is asked to install the app instead.
 */
export function PushBanner({ placement }: { placement: "page" | "app" }) {
  const { state, disable } = usePush();
  const platform = useInstallPlatform();
  const { busy, turnOn } = useTurnOn();
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === "1";
    } catch {
      return false;
    }
  });

  const desktop = typeof navigator !== "undefined" && !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  if (placement === "app" && ((platform !== "installed" && !desktop) || state !== "off" || dismissed)) return null;
  if (state === "unsupported" || state === "unavailable") return null;

  if (state === "on") {
    if (placement === "app") return null;
    return (
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <BellRing className="h-3.5 w-3.5 text-success" aria-hidden /> Alerts are on for this device.
        </span>
        <TestAlertButton />
        <button type="button" onClick={() => void disable()} className="font-medium text-primary hover:underline">
          Turn off
        </button>
        {/Android/i.test(navigator.userAgent) && (
          <p className="w-full">
            Alerts come late? The phone's battery saver holds them back. Open Settings &gt; Apps &gt;
            Chrome &gt; Battery and choose Unrestricted, then do the same for the SBD app.
          </p>
        )}
      </div>
    );
  }

  const text =
    state === "needs-install"
      ? "On an iPhone, alerts work once the app is on your Home Screen: tap Share, then Add to Home Screen, then open SBD BMS from there and turn alerts on."
      : state === "blocked"
        ? BLOCKED_HELP
        : "New work, approvals and payment updates show up on this device even when the app is closed.";

  return (
    <div
      className={cn(
        "relative mb-4 flex flex-col gap-3 rounded-2xl border border-primary/25 bg-primary/5 p-4 sm:flex-row sm:items-center",
        placement === "app" && "pr-10",
      )}
    >
      <BellRing className="hidden h-5 w-5 shrink-0 text-primary sm:block" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold">Get alerts on this device</div>
        <p className="as-typed text-xs text-muted-foreground">{titleCase(text)}</p>
      </div>
      {state === "off" && (
        <Button size="sm" className="shrink-0 rounded-xl" onClick={turnOn} disabled={busy}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <BellRing className="mr-2 h-4 w-4" />}
          Turn on alerts
        </Button>
      )}
      {placement === "app" && (
        <button
          type="button"
          aria-label="Not now"
          onClick={() => {
            setDismissed(true);
            try {
              localStorage.setItem(DISMISS_KEY, "1");
            } catch {
              /* Shows again next visit; harmless. */
            }
          }}
          className="absolute right-2 top-2 rounded-lg p-1.5 text-muted-foreground hover:bg-primary/10 hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

/** Sends a test alert, so the person can see alerts reach this device (owner, 2026-12-20). */
function TestAlertButton() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await sendTestAlert();
          toast.success("Test alert sent. It should pop up in a few seconds.");
        } catch (e) {
          toast.error(friendlyError(e, "The test alert could not be sent."));
        } finally {
          setBusy(false);
        }
      }}
      className="font-medium text-primary hover:underline disabled:opacity-50"
    >
      {busy ? "Sending…" : "Send a test alert"}
    </button>
  );
}

/** "Turn on alerts" / "Turn off alerts" in the account menu; nothing where alerts cannot work. */
export function PushMenuItem() {
  const { state, disable } = usePush();
  const { turnOn } = useTurnOn();
  if (state === "on") {
    return (
      <DropdownMenuItem onSelect={() => void disable()}>
        <BellOff className="mr-2 h-4 w-4" /> Turn off alerts
      </DropdownMenuItem>
    );
  }
  if (state === "off" || state === "blocked") {
    return (
      <DropdownMenuItem onSelect={() => (state === "blocked" ? toast.error(BLOCKED_HELP) : void turnOn())}>
        <BellRing className="mr-2 h-4 w-4" /> Turn on alerts
      </DropdownMenuItem>
    );
  }
  return null;
}
