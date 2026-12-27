import { apiClient } from "@/api/client";

const RETRY_MS = 10_000;

/**
 * Keeps a line open to the server while this page is on screen, and calls `onBell` the moment the
 * person has a new notification (apps/api/src/services/live.service.ts). Also called each time the
 * line opens, for what came while it was down. A page in the background holds no line, so it uses
 * no battery. Returns how to stop.
 */
export function listenForBell(onBell: () => void): () => void {
  if (typeof EventSource === "undefined") return () => {};
  let line: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const close = () => {
    clearTimeout(retry);
    line?.close();
    line = null;
  };
  const open = () => {
    close();
    if (document.visibilityState !== "visible") return;
    const now = new EventSource(`${apiClient.defaults.baseURL}/notifications/live`, {
      withCredentials: true,
    });
    line = now;
    now.addEventListener("open", onBell);
    now.addEventListener("bell", onBell);
    // A lost connection is opened again by the browser. A refusal (the server restarting) is not.
    now.addEventListener("error", () => {
      if (now === line && now.readyState === EventSource.CLOSED) retry = setTimeout(open, RETRY_MS);
    });
  };

  open();
  document.addEventListener("visibilitychange", open);
  return () => {
    document.removeEventListener("visibilitychange", open);
    close();
  };
}
