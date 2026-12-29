import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  createRootRouteWithContext,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TransportDialog } from "@/components/orders/Transport";
import { LowRateReasonDialog } from "@/components/rates/LowRateReasonDialog";
import { useDockOpen } from "@/lib/chat-dock";
import { NotFoundPage } from "@/components/NotFoundPage";

import { reportLovableError } from "../lib/lovable-error-reporting";

function ErrorComponent({ error, reset }: { error: unknown; reset: () => void }) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight">This page didn't load</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. Try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-xl bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground shadow-soft transition hover:opacity-90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-xl border bg-background px-5 py-2.5 text-sm font-medium transition hover:bg-accent"
          >
            Go home
          </a>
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

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  return (
    <QueryClientProvider client={queryClient}>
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
