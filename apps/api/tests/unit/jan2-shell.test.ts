import { beforeEach, describe, expect, it } from "vitest";
import { addOutgoing, draftOf, forgetUnsent, keepDraft, markOutgoing, type Outgoing } from "../../../web/src/lib/chat-unsent";
import { pageHeld } from "../../../web/src/lib/keep-page";
import { itemAt, plainDone, plainTick, tasksOf } from "../../../web/src/lib/note-tasks";
import { IDLE_MS, LATEST_MS, builtFiles, isPick, mayReload, readAnswer, type PageNow } from "../../../web/src/lib/reload-rules";

/** The shell part of the owner's list of 2027-01-02: when a page may reload itself, and the Simple view of notes. */
describe("a new version loads by itself", () => {
  const free: PageNow = { knownMs: 0, idleMs: IDLE_MS, windowOpen: false, typed: false, held: false, pageChanged: false };

  it("when nobody works in the page", () => expect(mayReload(free)).toBe(true));
  it.each<[string, Partial<PageNow>]>([
    ["somebody was just typing or scrolling", { idleMs: IDLE_MS - 1 }],
    ["a window is open", { windowOpen: true }],
    ["something typed is not saved", { typed: true }],
    ["an upload, a recording or a message not sent holds it", { held: true }],
    ["a page opens within the first hour", { pageChanged: true, idleMs: 0, knownMs: LATEST_MS - 1 }],
  ])("not while %s", (_, now) => expect(mayReload({ ...free, ...now })).toBe(false));

  it("at the next page after an hour, whatever was open on the last one", () =>
    expect(mayReload({ ...free, pageChanged: true, idleMs: 0, windowOpen: true, typed: true, knownMs: LATEST_MS })).toBe(true));
  it("but even then not over an upload or a recording", () =>
    expect(mayReload({ ...free, pageChanged: true, held: true, knownMs: LATEST_MS * 5 })).toBe(false));
  it("after an hour without a page change only when free", () =>
    expect(mayReload({ ...free, typed: true, knownMs: LATEST_MS * 5 })).toBe(false));
});

describe("noticing a new version", () => {
  const html = (js: string, css = "a") =>
    `<link rel="icon" href="/favicon.ico"><script type="module" crossorigin src="/assets/index-${js}.js"></script><link rel="stylesheet" href="/assets/index-${css}.css">`;
  const running = new Set(builtFiles(html("1")));

  const answer = (page: string | null) => readAnswer(page, running).answer;

  it("the same files are the same version", () => expect(answer(html("1"))).toBe("same"));
  it("another script or style is a new one", () => {
    expect(readAnswer(html("2"), running)).toMatchObject({ answer: "newer", version: expect.stringContaining("index-2.js") });
    expect(answer(html("1", "b"))).toBe("newer");
  });
  it("no page, or a page that is not ours, is no answer: nothing is loaded from it", () => {
    expect(answer(null)).toBe("none");
    expect(answer("<html>Sign in to this Wi-Fi</html>")).toBe("none");
  });
});

describe("a choice counts as something typed", () => {
  const on = (role: string) => (selector: string) => selector.includes(role);
  it.each<[string, string, string | undefined, string, boolean]>([
    ["a pick-list by mouse", "pointerup", undefined, "'option'", true],
    ["a pick-list by Enter", "keydown", "Enter", "'option'", true],
    ["a pick-list by Space", "keydown", " ", "'option'", true],
    ["a list with a search box", "keydown", "Enter", "'combobox'", true],
    ["a tick", "click", undefined, "'checkbox'", true],
    ["moving along a pick-list", "keydown", "ArrowDown", "'option'", false],
    ["typing in a list's search box", "keydown", "a", "'combobox'", false],
    ["a plain button", "click", undefined, "'button'", false],
    ["letting go of the mouse elsewhere", "pointerup", undefined, "'checkbox'", false],
  ])("%s", (_, type, key, role, pick) => expect(isPick(type, key, on(role))).toBe(pick));
});

describe("chat that is not sent holds the page", () => {
  const message = (key: string): Outgoing => ({ key, room: 1, body: "hi", at: new Date().toISOString(), state: "sending" });
  beforeEach(forgetUnsent);

  it("a draft of any chat, until it is empty", () => {
    keepDraft(1, "on my way");
    keepDraft(2, "x");
    keepDraft(2, "");
    expect(pageHeld()).toBe(true);
    expect(draftOf(1)).toBe("on my way");
    keepDraft(1, "  ");
    expect(pageHeld()).toBe(false);
  });
  it("a message on its way or refused, until it is sent", () => {
    addOutgoing(message("a"));
    addOutgoing(message("b"));
    markOutgoing(["a"], "failed");
    markOutgoing(["b"], "sent");
    expect(pageHeld()).toBe(true);
    markOutgoing(["a"], "sent");
    expect(pageHeld()).toBe(false);
  });
  it("not for the next person", () => {
    keepDraft(1, "private");
    addOutgoing(message("a"));
    forgetUnsent();
    expect(pageHeld()).toBe(false);
    expect(draftOf(1)).toBe("");
  });
});

describe("notes as tasks", () => {
  const note = (over: object) => ({ id: 1, title: "", body: "", items: [] as { text: string; done: boolean }[], ...over });

  it("a tick and back leaves the words as they were", () => {
    for (const n of [note({ title: "Call Ravi", body: "about the board" }), note({ body: "Call Ravi\n\n  at five" })]) {
      const ticked = plainTick(n, true);
      expect(plainDone(n)).toBe(false);
      expect(plainDone(ticked)).toBe(true);
      expect(plainTick(ticked, true)).toEqual(ticked);
      expect(plainTick(ticked, false).title).toBe(n.title);
      expect(plainTick(ticked, false).body.replace(/ /g, "")).toBe(n.body.replace(/ /g, ""));
    }
  });
  it("a list turned into a note, half done, is not done", () => expect(plainDone(note({ body: "✓ milk\nbread" }))).toBe(false));
  it("one line for each item and each plain note, without the mark", () => {
    const tasks = tasksOf([
      note({ title: "Shop", items: [{ text: "milk", done: true }, { text: "bread", done: false }] }),
      note({ id: 2, body: "✓ Call Ravi" }),
    ]);
    expect(tasks.map((t) => [t.key, t.text, t.from, t.done])).toEqual([
      ["1:0", "milk", "Shop", true],
      ["1:1", "bread", "Shop", false],
      ["2", "Call Ravi", "", true],
    ]);
  });
  it("finds an item that moved, and knows when it is gone", () => {
    const items = [{ text: "b", done: false }, { text: "c", done: false }];
    expect(itemAt(items, 1, "b")).toBe(0);
    expect(itemAt(items, 1, "c")).toBe(1);
    expect(itemAt(items, 0, "a")).toBe(-1);
  });
});
