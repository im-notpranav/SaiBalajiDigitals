import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { changeUploadFix, createUploadFix, deleteUploadFix, fetchUploadFix, type FixData, type FixKind, type FullUploadFix } from "@/api/uploadFixes";
import { gridFile, readGrid, type Cell, type GridSheet } from "@/lib/sheet-grid";

/** The unfinished upload opened from Drafts (#fix=12 in the address), when it is this kind. */
export function useSavedFix(kind: FixKind): FullUploadFix | null {
  const hash = useRouterState({ select: (s) => s.location.hash });
  const id = Number(/^#?fix=(\d+)$/.exec(hash)?.[1] ?? 0);
  const { data } = useQuery({
    queryKey: ["upload-fixes", "one", id],
    queryFn: () => fetchUploadFix(id),
    enabled: id > 0,
    retry: false,
    // Its cells are changed on the screen, so a copy from an earlier visit is never shown.
    staleTime: Infinity,
    gcTime: 0,
  });
  return data?.fix.kind === kind ? data.fix : null;
}

const SAVE_AFTER_MS = 800;

interface Open {
  sheets: GridSheet[] | null;
  name: string;
  wrong: number;
  id: number | null;
  context?: FixData["context"];
  /** Submitted or thrown away: a save still in the queue is dropped. */
  done?: boolean;
}
const blank = (): Open => ({ sheets: null, name: "", wrong: 0, id: null });

const finishers = new Map<FixKind, () => unknown>();
/** For a page that submits what a form below it collected: the form's upload leaves Drafts. */
export const uploadSubmitted = (kind: FixKind) => void finishers.get(kind)?.();

/**
 * One uploaded sheet while its wrong rows are corrected. It is kept in Drafts from the first
 * wrong row until `finish`, so closing the page loses nothing.
 */
export function useSheetFix(kind: FixKind, { text = false }: { text?: boolean } = {}) {
  const qc = useQueryClient();
  const [sheets, setSheets] = useState<GridSheet[] | null>(null);
  const [fileName, setFileName] = useState("");
  /** no: nothing to keep. yes: in Drafts. failed: it could not be kept. */
  const [saved, setSaved] = useState<"no" | "yes" | "failed">("no");
  const [passwordsRemoved, setPasswordsRemoved] = useState(false);
  // Read by handlers that run right after a cell is left, before the page draws again.
  const now = useRef<Open>(blank());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const put = (next: GridSheet[] | null) => {
    now.current.sheets = next;
    setSheets(next);
  };
  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: ["upload-fixes"], exact: true }), [qc]);

  /** Sends the sheet as it stands to Drafts, one save after another. */
  const store = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const at = now.current;
    queue.current = queue.current.then(async () => {
      if (at.done || !at.sheets) return;
      const body = { wrong_count: at.wrong, data: { sheets: at.sheets, context: at.context } };
      try {
        if (at.id) await changeUploadFix(at.id, body);
        else if (at.wrong > 0) at.id = (await createUploadFix({ ...body, kind, file_name: at.name.slice(0, 200), path: window.location.pathname })).fix.id;
        else return;
        if (now.current === at) setSaved("yes");
      } catch {
        if (now.current === at) setSaved("failed");
      }
      refresh();
    });
  }, [kind, refresh]);

  // Leaving the page sends a change still waiting for its turn.
  useEffect(() => () => {
    if (timer.current) store();
  }, [store]);

  const toFile = () => gridFile(now.current.sheets ?? [], now.current.name || "sheet.xlsx");

  /** Lets go of the sheet on the screen; one with wrong rows stays in Drafts. */
  const close = useCallback(() => {
    if (timer.current) store();
    now.current = blank();
    setSheets(null);
    setFileName("");
    setSaved("no");
    setPasswordsRemoved(false);
  }, [store]);

  /** Submitted, or not wanted any more: it leaves Drafts too. */
  const finish = useCallback(() => {
    const at = now.current;
    at.done = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    close();
    queue.current = queue.current.then(async () => {
      if (at.id) await deleteUploadFix(at.id).catch(() => {});
      refresh();
    });
    return queue.current;
  }, [close, refresh]);

  useEffect(() => {
    finishers.set(kind, finish);
    return () => {
      if (finishers.get(kind) === finish) finishers.delete(kind);
    };
  }, [kind, finish]);

  /** A new file. The one before it, if any, is replaced. */
  const open = async (file: File, pick?: (all: GridSheet[]) => GridSheet[]) => {
    const read = await readGrid(file, text);
    void finish();
    now.current = { ...blank(), name: file.name };
    put(pick ? pick(read) : read);
    setFileName(file.name);
    return toFile();
  };

  /** One from Drafts, as it was left. */
  const resume = (fix: FullUploadFix) => {
    now.current = { sheets: null, name: fix.file_name ?? "sheet.xlsx", wrong: fix.wrong_count, id: fix.id, context: fix.data.context };
    put(fix.data.sheets);
    setFileName(fix.file_name ?? "");
    setSaved("yes");
    setPasswordsRemoved(!!fix.data.passwords_removed);
    return toFile();
  };

  /** What the check found: kept in Drafts while a row is wrong. */
  const checked = (wrong: number, context?: FixData["context"]) => {
    now.current.wrong = wrong;
    if (context) now.current.context = context;
    if (wrong > 0 || now.current.id) store();
  };

  const change = (tab: number, edit: (rows: Cell[][]) => Cell[][]) => {
    const all = now.current.sheets;
    if (!all) return;
    put(all.map((s, i) => (i === tab ? { ...s, rows: edit(s.rows) } : s)));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(store, SAVE_AFTER_MS);
  };
  /** `row` is Excel's number, `col` counts from 0. */
  const setCell = (row: number, col: number, value: string, tab = 0) =>
    change(tab, (rows) =>
      rows.map((r, i) => {
        if (i !== row - 1) return r;
        const next = [...r];
        while (next.length <= col) next.push("");
        next[col] = value;
        return next;
      }),
    );
  /** Empties rows. They stay in place, so the other rows keep their numbers. */
  const clearRows = (which: (row: Cell[], n: number) => boolean, tab = 0) => change(tab, (rows) => rows.map((r, i) => (which(r, i + 1) ? [] : r)));

  /** The first sheet's rows as they stand this moment. */
  const rows = (tab = 0) => now.current.sheets?.[tab]?.rows ?? [];
  /** Nothing is left under the headings. */
  const isEmpty = (headerRow: number, tab = 0) => rows(tab).slice(headerRow).every((r) => r.every((v) => v === "" || v === null));

  /** For a screen that corrects its rows itself: keeps them as they are now. */
  const keep = (name: string, wrong: number, context: NonNullable<FixData["context"]>) => {
    const at = now.current;
    at.sheets ??= [];
    at.name ||= name;
    at.wrong = wrong;
    at.context = context;
    if (!wrong && !at.id) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(store, SAVE_AFTER_MS);
  };

  return { rows, isEmpty, keep, sheets, fileName, saved, passwordsRemoved, open, resume, toFile, checked, setCell, clearRows, close, finish };
}

export type SheetFix = ReturnType<typeof useSheetFix>;
