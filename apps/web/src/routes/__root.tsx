import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  createRootRouteWithContext,
  useLocation,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TransportDialog } from "@/components/orders/Transport";
import { LowRateReasonDialog } from "@/components/rates/LowRateReasonDialog";
import { useDockOpen } from "@/lib/chat-dock";
import { isPieceMissing, loadPageAgain, useNoInternet } from "@/lib/new-version";
import { NotFoundPage } from "@/components/NotFoundPage";

function ErrorComponent({ error, reset }: { error: unknown; reset: () => void }) {
  console.error(error);
  const router = useRouter();
  const noInternet = useNoInternet();
  const [trying, setTrying] = useState(false);
  const piece = isPieceMissing(error);
  // Nothing here may leave the app while the server is away: a phone app finds no way back.
  const canGoBack = piece && router.history.canGoBack();

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight">{piece && noInternet ? "No internet" : "This page didn't load"}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {!piece
            ? "Something went wrong on our end. Try refreshing or head back home."
            : noInternet
              ? "This page is not on your phone or computer yet. Try again when the internet is back."
              : "A part of this page did not load. Try again."}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              if (piece) {
                setTrying(true);
                // Long enough to be seen: without internet the answer comes at once.
                void Promise.all([loadPageAgain(), new Promise((done) => setTimeout(done, 600))]).finally(() => setTrying(false));
                return;
              }
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-xl bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground shadow-soft transition hover:opacity-90"
          >
            {trying ? "Trying…" : "Try again"}
          </button>
          {canGoBack && (
            <button
              onClick={() => router.history.back()}
              className="inline-flex items-center justify-center rounded-xl border bg-background px-5 py-2.5 text-sm font-medium transition hover:bg-accent"
            >
              Go back
            </button>
          )}
          {!piece && (
            <a
              href="/"
              className="inline-flex items-center justify-center rounded-xl border bg-background px-5 py-2.5 text-sm font-medium transition hover:bg-accent"
            >
              Go home
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: RootComponent,
  notFoundComponent: NotFoundPage,
  errorComponent: ErrorComponent,
});

/** The tab's own title, as index.html gives it: pages without one of their own go back to it. */
const BASE_TITLE = typeof document === "undefined" ? "" : document.title;

/** Each page names itself in its route's `head`; this puts that name on the tab and in the history. */
function PageTitle() {
  const title = useRouterState({
    select: (s) => {
      for (let i = s.matches.length - 1; i >= 0; i--) {
        const own = s.matches[i]?.meta?.find((m) => (m as { title?: string } | undefined)?.title) as { title?: string } | undefined;
        if (own?.title) return own.title;
      }
      return null;
    },
  });
  useEffect(() => {
    document.title = title ?? BASE_TITLE;
  }, [title]);
  return null;
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  return (
    <QueryClientProvider client={queryClient}>
      <PageTitle />
      <Outlet />
      {/* Bottom-right and short-lived, so a toast never sits over the account menu (Sign out). */}
      <Toasts />
      <LowRateReasonDialog />
      <TransportDialog />
    </QueryClientProvider>
  );
}

/** Short messages, in the corner; on top while a chat shows, where they would cover its message box. */
function Toasts() {
  const dock = useDockOpen();
  const chat = useLocation().pathname === "/chat";
  return (
    <Toaster
      richColors
      closeButton
      position={dock || chat ? "top-center" : "bottom-right"}
      duration={2500}
      visibleToasts={3}
    />
  );
}
