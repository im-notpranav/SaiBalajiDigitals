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

export async function startTracker() {
  const { code } = await fetchTrackCode();
  openApp(`start?code=${encodeURIComponent(code)}`);
}

/** Right after the attendance login. Quiet when it cannot: the Start button is on the page. */
export async function startTrackerAfterLogin() {
  if (!hasTracker()) return;
  const { code } = await fetchTrackCode();
  if (tapped()) openApp(`start?code=${encodeURIComponent(code)}`);
}

/** After the logout: the tracker asks the server at once and stops, instead of at its next upload. */
export function stopTrackerAfterLogout() {
  if (hasTracker() && tapped()) openApp("sync");
}
