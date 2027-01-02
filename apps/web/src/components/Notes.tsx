import { useRef, useState } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Archive,
  ArrowLeft,
  Bell,
  ExternalLink,
  ListTodo,
  MoreHorizontal,
  Plus,
  Search,
  StickyNote,
  Trash2,
} from "lucide-react";
import { apiFetch } from "@/api/client";
import { PageTabs } from "@/components/common/PageTabs";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/lib/auth-store";
import { useHoldPage } from "@/lib/keep-page";
import { cn } from "@/lib/utils";
import { NotesWindow } from "./NotesWindow";
import { LookSwitch, useLook } from "./notes/LookSwitch";
import {
  blank,
  emptyDraft,
  matches,
  useNotes,
  useSteadyOrder,
  type Draft,
  type Note,
} from "./notes/note";
import { NoteGrid, NoteSections } from "./notes/NoteCard";
import { NoteEditor } from "./notes/NoteEditor";
import { QuickAdd } from "./notes/QuickAdd";
import { SimpleList } from "./notes/SimpleList";

/** A new list opens with its first box ready. */
const blankList: Note = { ...blank, items: [{ text: "", done: false }] };
const WINDOW_GRID = "grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))]";
const FOOT =
  "flex h-9 items-center gap-1.5 rounded-md px-2 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function SearchBox({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="relative min-w-0 flex-1">
      <Search
        className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
        size={16}
        aria-hidden
      />
      <Input
        type="search"
        className="as-typed bg-card pl-9"
        placeholder={label}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function QuickNote() {
  const user = useAuth().user!;
  const [mode, setMode] = useState<"closed" | "open" | "minimised">("closed");
  const [active, setActive] = useState<Note>();
  const [search, setSearch] = useState("");
  const [trash, setTrash] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  // Typed and not saved yet, also while the window is away.
  useHoldPage(!!(draft.title.trim() || draft.text.trim() || draft.items.length));
  const [look, setLook] = useLook();
  const canLeave = useRef<() => boolean>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const toggle = () => setMode(mode === "open" ? "minimised" : "open");
  const close = () => {
    if (canLeave.current && !canLeave.current()) return;
    setActive(undefined);
    setMode("closed");
    setSearch("");
    setTrash(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const { data } = useQuery({
    queryKey: ["notes", user.id, "due"],
    queryFn: () => apiFetch<{ due: number }>("/notes?due=1"),
    refetchInterval: 30000,
  });
  const notes = useNotes(mode === "open");
  const all = useSteadyOrder((mode !== "closed" && notes.data?.notes) || []);
  const visible = all.filter(
    (n) =>
      (trash ? n.trashed : !n.trashed && !n.archived && (look !== "todo" || n.items.length > 0)) &&
      matches(n, search),
  );
  const thrown = all.filter((n) => n.trashed).length;
  const due = data?.due ?? 0;
  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        size="icon"
        className="relative rounded-full"
        aria-label="Notes"
        aria-expanded={mode === "open"}
        title="Notes"
        onClick={toggle}
      >
        <StickyNote size={18} />
        {!!data?.due && (
          <span className="absolute right-0 top-0 rounded-full bg-destructive px-1 text-xs text-white">
            {data.due}
          </span>
        )}
      </Button>
      {mode !== "closed" && (
        <NotesWindow
          title={active ? (active.id ? "Note" : "New note") : trash ? "Trash" : "Notes"}
          editing={!!active}
          minimised={mode === "minimised"}
          toggle={toggle}
          close={close}
          back={() => {
            if (canLeave.current?.()) setActive(undefined);
          }}
        >
          {active ? (
            <NoteEditor
              initial={active}
              people={notes.data?.people}
              close={() => setActive(undefined)}
              canLeave={canLeave}
            />
          ) : (
            <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col" data-no-save="">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 [scrollbar-width:thin]">
                {!trash && <QuickAdd draft={draft} setDraft={setDraft} openFull={setActive} />}
                <div className="flex flex-wrap items-center gap-2">
                  {trash && (
                    <Button variant="outline" onClick={() => setTrash(false)}>
                      <ArrowLeft aria-hidden /> Notes
                    </Button>
                  )}
                  <div className="flex min-w-44 flex-1">
                    <SearchBox
                      label={trash ? "Search the trash" : "Search notes"}
                      value={search}
                      onChange={setSearch}
                    />
                  </div>
                  {!trash && <LookSwitch look={look} onChange={setLook} />}
                </div>
                {notes.isError ? (
                  <Button variant="outline" onClick={() => notes.refetch()}>
                    Retry loading notes
                  </Button>
                ) : notes.isPending ? (
                  <p>Loading notes…</p>
                ) : !visible.length ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    {search
                      ? "No matching notes"
                      : trash
                        ? EMPTY.trash
                        : look === "todo"
                          ? NO_LISTS
                          : "No notes yet. Write one above."}
                  </p>
                ) : trash ? (
                  <NoteGrid notes={visible} open={setActive} className={WINDOW_GRID} />
                ) : look === "simple" ? (
                  <SimpleList notes={visible} open={setActive} />
                ) : (
                  <NoteSections notes={visible} open={setActive} className={WINDOW_GRID} />
                )}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1 border-t bg-card px-2 py-1 pr-6 text-sm">
                <Link to="/notes" hash="reminders" onClick={close} className={FOOT}>
                  <Bell size={15} aria-hidden />
                  Reminders
                  {due > 0 && (
                    <span className="rounded-full bg-[#ff7a00] px-1.5 text-xs font-semibold text-white">
                      {due}
                    </span>
                  )}
                </Link>
                <button
                  type="button"
                  aria-pressed={trash}
                  className={cn(FOOT, trash && "bg-primary/10 text-primary")}
                  onClick={() => {
                    setTrash(!trash);
                    setSearch("");
                  }}
                >
                  <Trash2 size={15} aria-hidden />
                  Trash{thrown > 0 && ` (${thrown})`}
                </button>
                <Link
                  to="/notes"
                  onClick={close}
                  className={cn(FOOT, "ml-auto font-medium text-primary")}
                >
                  All notes
                  <ExternalLink size={14} aria-hidden />
                </Link>
              </div>
            </div>
          )}
        </NotesWindow>
      )}
    </>
  );
}

export function Notes() {
  const user = useAuth().user;
  const hash = useLocation().hash;
  return user && user.role !== "CLIENT" ? (
    <Board key={user.id + hash} reminders={hash === "reminders"} />
  ) : null;
}
type View = "notes" | "reminders" | "shared" | "archive" | "trash";
/** What each list says while it is empty. */
const EMPTY: Record<View, string> = {
  notes: "Write down a call, a visit or a task. Only you see it.",
  reminders: "No reminders. Open a note and press Reminder to set one.",
  shared: "Nothing shared yet. Open a note and press Share.",
  archive: "Nothing in the archive.",
  trash: "The trash is empty.",
};
const NO_LISTS = "No to-do lists yet.";
const BOARD_GRID = "sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4";

function Board({ reminders }: { reminders: boolean }) {
  const { data, isPending, isError, refetch } = useNotes();
  const [view, setView] = useState<View>(reminders ? "reminders" : "notes");
  const [search, setSearch] = useState("");
  const [active, setActive] = useState<Note>();
  const all = useSteadyOrder(data?.notes ?? []);
  const inView = (n: Note) => {
    if (n.trashed) return view === "trash";
    if (view === "reminders") return !!n.reminder;
    if (n.archived) return view === "archive";
    return view === "notes" || (view === "shared" && (!n.mine || n.shares.length > 0));
  };
  const [look, setLook] = useLook();
  const away = view === "archive" || view === "trash";
  const rows = all.filter(
    (n) => inView(n) && (away || look !== "todo" || n.items.length > 0) && matches(n, search),
  );
  if (view === "reminders") rows.sort((a, b) => Date.parse(a.reminder!) - Date.parse(b.reminder!));
  const due = all.filter(
    (n) => !n.trashed && n.reminder && Date.parse(n.reminder) <= Date.now(),
  ).length;
  return (
    <>
      <PageHeader
        title="Notes"
        description="Only you see your notes, until you share one."
        actions={
          <>
            <div className="flex min-w-0 basis-full sm:w-64 sm:basis-auto">
              <SearchBox label="Search notes" value={search} onChange={setSearch} />
            </div>
            <Button variant="outline" onClick={() => setActive(blankList)}>
              <ListTodo aria-hidden /> New list
            </Button>
            <Button onClick={() => setActive(blank)} data-key="new">
              <Plus aria-hidden /> New note
            </Button>
          </>
        }
      />
      {away ? (
        <div className="mb-5 flex min-h-11 items-center gap-3 border-b">
          <Button variant="ghost" size="sm" onClick={() => setView("notes")}>
            <ArrowLeft aria-hidden /> Back to notes
          </Button>
          <h2 className="text-sm font-semibold">{view === "trash" ? "Trash" : "Archive"}</h2>
        </div>
      ) : (
        <PageTabs
          label="Notes"

          tabs={[
            { key: "notes", label: "Notes" },
            { key: "reminders", label: "Reminders", count: due },
            { key: "shared", label: "Shared" },
          ]}
          value={view}
          onChange={(v: View) => setView(v)}
          aside={
            <>
            <LookSwitch look={look} onChange={setLook} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm">
                  <MoreHorizontal aria-hidden /> More
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setView("archive")}>
                  <Archive aria-hidden /> Archive
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setView("trash")}>
                  <Trash2 aria-hidden /> Trash
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            </>
          }
        />
      )}
      {isError ? (
        <Button onClick={() => refetch()}>Retry loading notes</Button>
      ) : isPending ? (
        <p>Loading notes…</p>
      ) : !rows.length ? (
        <div className="py-16 text-center text-muted-foreground">
          <StickyNote className="mx-auto mb-3" size={32} aria-hidden />
          {search ? "No matching notes" : look === "todo" && view === "notes" ? NO_LISTS : EMPTY[view]}
        </div>
      ) : look === "simple" && !away ? (
        <SimpleList notes={rows} open={setActive} />
      ) : view === "notes" ? (
        <NoteSections notes={rows} open={setActive} className={BOARD_GRID} />
      ) : (
        <NoteGrid notes={rows} open={setActive} className={BOARD_GRID} />
      )}
      {active && (
        <NoteEditor initial={active} people={data?.people} close={() => setActive(undefined)} />
      )}
    </>
  );
}
