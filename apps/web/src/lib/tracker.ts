/**
 * The link to the tracker inside the SBD FieldForce Android app (android/app/src/field). A web page
 * cannot follow a phone with its screen off, so it hands the app a one-time code instead.
 *
 * Only that app opens the site with `?track=1`. Phones without it are never asked for anything,
 * so a few phones can try it before everyone gets the new app.
 */
import { fetchTrackCode } from "@/api/tracking";

const KEY = "sb-track";

if (typeof window !== "undefined") {
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get("track") === "1") localStorage.setItem(KEY, "1");
    // Android could not open the tracker: the app was removed, or an older copy is installed.
    if (q.get("tracker") === "missing") localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: location on duty is not offered */
  }
}

export function hasTracker(): boolean {
  try {
    return /Android/.test(navigator.userAgent) && localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function openApp(path: string) {
  const back = encodeURIComponent(`${window.location.origin}/field/attendance?tracker=missing`);
  window.location.href = `intent://${path}#Intent;scheme=sbdtrack;package=com.saibalajidigitals.fieldforce;S.browser_fallback_url=${back};end`;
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
