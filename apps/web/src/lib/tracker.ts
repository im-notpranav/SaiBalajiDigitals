/**
 * The link to the tracker inside the Android apps (android/app, package `track`). A web page
 * cannot follow a phone with its screen off, so it hands the app a one-time code instead.
 *
 * Only the apps open the site with `?track=1`, and `app` says which one. Phones without an app are
 * never asked for anything.
 */
import { fetchTrackCode } from "@/api/tracking";

const KEY = "sb-track";

/** The three apps are the same but for the name (android/app/build.gradle). */
const APPS = {
  one: { name: "SBD One", id: "com.saibalajidigitals.recce" },
  bms: { name: "SBD BMS", id: "com.saibalajidigitals.oms" },
  field: { name: "SBD Field Force", id: "com.saibalajidigitals.fieldforce" },
} as const;
type AppKey = keyof typeof APPS;
const known = (v: string | null): v is AppKey => v !== null && Object.keys(APPS).includes(v);

if (typeof window !== "undefined") {
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get("track") === "1") {
      const app = q.get("app");
      // SBD FieldForce before 2.0.0 was the only app with a tracker and did not say its name.
      const key = known(app) ? app : "field";
      // On this phone the apps share one storage. The visit's own app comes first; the shared one
      // is for pages the app opens from a link or an alert, which carry no `app`.
      sessionStorage.setItem(KEY, key);
      localStorage.setItem(KEY, key);
    }
    // Android could not open the tracker: the app was removed, or an older copy is installed.
    if (q.get("tracker") === "missing") {
      sessionStorage.removeItem(KEY);
      localStorage.removeItem(KEY);
    }
  } catch {
    /* storage blocked: location on duty is not offered */
  }
}

/** The app this page is in, or the last one opened on this phone. */
function trackerApp() {
  try {
    if (!/Android/.test(navigator.userAgent)) return null;
    const key = sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY);
    // "1" was stored before the apps said their name; see above.
    return known(key) ? APPS[key] : key === "1" ? APPS.field : null;
  } catch {
    return null;
  }
}

export const hasTracker = () => trackerApp() !== null;
/** The app's name as the phone's settings show it. */
export const trackerAppName = () => trackerApp()?.name ?? null;

function openApp(path: string) {
  const app = trackerApp();
  if (!app) return;
  const back = encodeURIComponent(`${window.location.origin}/field/attendance?tracker=missing`);
  window.location.href = `intent://${path}#Intent;scheme=sbdtrack;package=${app.id};S.browser_fallback_url=${back};end`;
}

/** Android opens an app only shortly after a tap; later than that the person taps Start instead. */
const tapped = () => navigator.userActivation?.isActive ?? false;

/** A code fetched too late after its tap, kept so that the next tap opens the app at once. */
let spare: { code: string; at: number } | null = null;
/** The server takes a code for two minutes; the app needs some of that to use it. */
const SPARE_MS = 75_000;

/** Opens the app when Android still allows it. False: the person must tap (again). */
async function open(): Promise<boolean> {
  if (!spare || Date.now() - spare.at > SPARE_MS) {
    spare = null;
    const { code } = await fetchTrackCode();
    spare = { code, at: Date.now() };
  }
  if (!tapped()) return false;
  const { code } = spare;
  spare = null;
  openApp(`start?code=${encodeURIComponent(code)}`);
  return true;
}

export async function startTracker() {
  if (!(await open())) throw new Error("The internet was slow. Tap once more.");
}

/**
 * Right after the attendance login. Sending the photo often takes longer than Android allows after
 * a tap, so this returns false when the person still has to tap.
 */
export async function startTrackerAfterLogin(): Promise<boolean> {
  return !hasTracker() || (await open().catch(() => false));
}

/** After the logout: the tracker asks the server at once and stops, instead of at its next upload. */
export function stopTrackerAfterLogout() {
  spare = null;
  if (hasTracker() && tapped()) openApp("sync");
}
