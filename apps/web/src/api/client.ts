import axios from "axios";
import { MAYBE_SAVED_TEXT, friendlyError } from "@/lib/friendly-error";
import { branchHeader } from "@/lib/branch";
import { fyHeader } from "@/lib/fy";
import { holdPage } from "@/lib/keep-page";
import { askLowRateReason } from "@/lib/low-rate-ask";
import { askTransport } from "@/lib/transport-ask";

export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_URL || "/api",
  withCredentials: true, // Crucial for httpOnly cookies
});

// The financial year picked in the top bar goes with every request (change list 2026-12-12 B).
apiClient.interceptors.request.use((config) => {
  const fy = fyHeader();
  if (fy) config.headers.set("X-FY", fy);
  // And the branch head office picked (owner, 2026-12-29).
  const branch = branchHeader();
  if (branch) config.headers.set("X-Branch", branch);
  // A reply lost on a bad signal must not leave a screen or a button spinning for good.
  if (!config.timeout) {
    const reading = (config.method ?? "get").toLowerCase() === "get";
    const file = config.responseType === "blob" || (typeof FormData !== "undefined" && config.data instanceof FormData) || (typeof Blob !== "undefined" && config.data instanceof Blob);
    config.timeout = file ? 300_000 : reading ? 30_000 : 60_000;
  }
  // A save, an upload or a download on its way: the page does not reload for a new version meanwhile.
  (config as Held).letGo = (config.method ?? "get").toLowerCase() !== "get" || config.responseType === "blob" ? holdPage() : undefined;
  return config;
});
type Held = { letGo?: () => void };

// Optionally add interceptors here
apiClient.interceptors.response.use(
  (response) => {
    (response.config as Held).letGo?.();
    return response;
  },
  async (error) => {
    (error?.config as Held | undefined)?.letGo?.();
    // A failed download arrives as a Blob; read it so the server's message is not lost.
    const data = error?.response?.data;
    if (typeof Blob !== "undefined" && data instanceof Blob && data.type.includes("json")) {
      try {
        error.response.data = JSON.parse(await data.text());
      } catch {
        // Not JSON after all; the status alone decides the wording.
      }
    }

    // A rate below the allowed one needs a reason: ask for it, and send the same save again.
    const low = error?.response?.data;
    if (error?.response?.status === 400 && low?.low_rate && Array.isArray(low.low_rate_lines)) {
      const reason = await askLowRateReason(low.low_rate_lines);
      if (reason) {
        const { config } = error;
        const body = typeof config.data === "string" && config.data ? JSON.parse(config.data) : (config.data ?? {});
        return apiClient.request({ ...config, data: { ...body, low_rate_reason: reason } });
      }
      low.message = "Not saved. Change the low rate, or save again and write the reason.";
    }

    // An order with a store Out of Base City needs its transportation: the same, once.
    if (error?.response?.status === 400 && low?.needs_transport) {
      const { config } = error;
      const body = typeof config.data === "string" && config.data ? JSON.parse(config.data) : (config.data ?? {});
      if (!body.transport && !body.payload?.transport) {
        const transport = await askTransport();
        // A change request keeps it with the changes the admin approves.
        if (transport) return apiClient.request({ ...config, data: body.payload ? { ...body, payload: { ...body.payload, transport } } : { ...body, transport } });
        low.message = "Not saved. A store is Out of Base City, so the order needs its transportation.";
      }
    }

    // Every screen that shows err.message now shows plain words, never
    // "Request failed with status code 401".
    if (error && typeof error === "object") {
      error.message = friendlyError(error);
      // The server may have saved it before the reply was lost: sending again could do it twice.
      const lost = !error.response && (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT");
      if (lost && (error.config?.method ?? "get").toLowerCase() !== "get") error.message = MAYBE_SAVED_TEXT;
    }

    // /auth/me only asks who is signed in; a 401 there means "nobody", which the
    // portal guard already handles. Redirecting on it would yank logged-out visitors
    // off public pages like the 404.
    const isWhoAmI = error.config?.url === "/auth/me";
    if (error.response && error.response.status === 401 && !isWhoAmI) {
      if (typeof window !== "undefined" && !window.location.pathname.includes("/login")) {
        // Tell the login page why the person landed there, and bring them back after.
        const here = window.location.pathname + window.location.search;
        window.location.href = `/login?expired=1&redirect=${encodeURIComponent(here)}`;
      }
    }
    return Promise.reject(error);
  }
);

export async function apiFetch<T>(url: string, options?: any): Promise<T> {
  const res = await apiClient(url, options);
  return res.data;
}

export async function apiDownload(url: string, options?: any): Promise<void> {
  const res = await apiClient(url, { ...options, responseType: "blob" });
  const blob = new Blob([res.data]);
  const link = document.createElement("a");
  link.href = window.URL.createObjectURL(blob);
  
  // Try to extract filename from content-disposition
  const disposition = res.headers['content-disposition'];
  let filename = 'download';
  if (disposition && disposition.indexOf('attachment') !== -1) {
    const filenameRegex = /filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/;
    const matches = filenameRegex.exec(disposition);
    if (matches != null && matches[1]) { 
      filename = matches[1].replace(/['"]/g, '');
    }
  }
  
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // The file stays in memory until its link is let go; a minute is ample for the save to start.
  const href = link.href;
  setTimeout(() => window.URL.revokeObjectURL(href), 60_000);
}
