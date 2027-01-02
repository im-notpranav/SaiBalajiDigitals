import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { getRouter } from "./router";
import { queryClient } from "./lib/query-client";
import { lastHome } from "./lib/auth-store";
import { watchVersion } from "./lib/new-version";
import { registerServiceWorker } from "./lib/push";
import { installTooltipCase } from "./lib/title-case";
import "./styles.css";

const router = getRouter(queryClient);

// The home page's code is fetched while the sign-in check runs, instead of after it.
const home = window.location.pathname === "/" && lastHome();
if (home) void router.preloadRoute({ to: home } as never).catch(() => {});

/**
 * The index.html splash stays up until the sign-in check has answered (it can take a while
 * when the API is waking up), then fades out over the page. The first opening on a device also
 * waits for the logo to finish putting itself together; later ones open as soon as they can. A page that never checks sign-in (404) lets it go
 * after a short wait.
 */
declare global {
  interface Window {
    __sbSplashStart?: number;
    __sbSplashShown?: boolean;
  }
}
let ASSEMBLE_MS = 1600;
try {
  if (localStorage.getItem("sb-opened")) ASSEMBLE_MS = 0;
  localStorage.setItem("sb-opened", "1");
} catch {
  /* storage blocked: the logo plays in full every time */
}
function releaseSplash() {
  const splash = document.getElementById("sb-splash");
  if (!splash) return;
  window.__sbSplashShown = true;
  const started = window.__sbSplashStart ?? performance.now();
  const wait = Math.max(0, ASSEMBLE_MS - (performance.now() - started));
  setTimeout(() => {
    splash.classList.add("sb-gone");
    setTimeout(() => splash.remove(), 400);
  }, wait);
  unsubscribe();
}
const authSettled = () => {
  const state = queryClient.getQueryState(["auth", "me"]);
  return !!state && state.status !== "pending";
};
const unsubscribe = queryClient.getQueryCache().subscribe(() => {
  if (authSettled()) releaseSplash();
});
setTimeout(() => {
  if (!queryClient.getQueryState(["auth", "me"])) releaseSplash();
}, 2500);

// The worker that shows push alerts (public/sw.js). It does not touch how pages load.
registerServiceWorker();
if (import.meta.env.PROD) watchVersion(router);
installTooltipCase();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </React.StrictMode>
);
