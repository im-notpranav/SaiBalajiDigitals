/**
 * When an open page may load a new version of the app by itself (owner, 2027-01-02). Only the rules:
 * lib/new-version.ts looks at the page. Nobody must lose what they typed or are sending.
 */

/** Nothing pressed, typed or scrolled for this long: nobody is working in the page now. */
export const IDLE_MS = 60_000;
/** After this long the next change of page takes the new version along. */
export const LATEST_MS = 60 * 60_000;

export interface PageNow {
  /** How long ago the new version was noticed. */
  knownMs: number;
  /** Since the last key, tap or scroll. */
  idleMs: number;
  /** A dialog, a side sheet, a menu or the small chat or notes window is open. */
  windowOpen: boolean;
  /** Something was typed or picked on this page; it is not known to be saved. */
  typed: boolean;
  /** A save or upload on its way, a recording, the camera, or a message or note not sent yet. */
  held: boolean;
  /** Another page was opened just now: what was typed on the one before is done with. */
  pageChanged: boolean;
}

export function mayReload(p: PageNow): boolean {
  if (p.held) return false;
  if (p.pageChanged && p.knownMs >= LATEST_MS) return true;
  return !p.windowOpen && !p.typed && p.idleMs >= IDLE_MS;
}

/** The built files an index.html asks for. Each has a hash of its content in its name. */
export const builtFiles = (html: string): string[] =>
  [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]!))].sort();

/** What the server said: a newer version is out, this one is still the one, or no answer from it. */
export type Answer = "newer" | "same" | "none";

/**
 * Reads the fresh index.html, null when it did not come. A page that is not ours (a Wi-Fi sign-in, an
 * error page) names no script of ours: the server was not reached, so nothing may be loaded from it.
 */
export function readAnswer(html: string | null, running: ReadonlySet<string>): { answer: Answer; version: string } {
  const files = builtFiles(html ?? "");
  const version = files.join(" ");
  if (!files.some((f) => f.endsWith(".js"))) return { answer: "none", version: "" };
  return { answer: files.every((f) => running.has(f)) ? "same" : "newer", version };
}

/** Buttons and lists that hold a choice. A photo button counts too: the camera hides the page meanwhile. */
const CHOICES = "input[type='file'], [role='option'], [role='checkbox'], [role='radio'], [role='switch']";

/**
 * Whether a click, a pointer let go or a key made a choice. A pick-list chooses as the mouse button
 * comes up, and is gone before the click; by keyboard there is no click at all.
 */
export function isPick(type: string, key: string | undefined, within: (selector: string) => boolean): boolean {
  if (type === "click") return within(CHOICES);
  if (type === "pointerup") return within("[role='option']");
  if (type !== "keydown") return false;
  // In a list with a search box the cursor stays in the box, and Enter takes the marked one.
  return ((key === "Enter" || key === " ") && within("[role='option']")) || (key === "Enter" && within("[role='combobox'][aria-expanded='true']"));
}
