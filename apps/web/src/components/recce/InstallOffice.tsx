import { NameText } from "@/components/common/NameText";
import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import {
  fetchInstalls,
  fetchRecce,
  fetchRecces,
  type InstallRow,
  type RecceRow,
} from "@/api/recces";
import { InstallSection, afterStamp } from "./InstallSection";
import { RecceFiles } from "./RecceFiles";
import { DueDate } from "./RecceTaskBits";

type View = "open" | "done" | "none";
const VIEWS: { key: View; label: string }[] = [
  { key: "open", label: "To install" },
  { key: "done", label: "Installed" },
  { key: "none", label: "Not requested" },
];
const EMPTY: Record<View, string> = {
  open: "No installations are waiting. Open “Not requested” to ask for one on a submitted Recce.",
  done: "No installations are finished yet.",
  none: "Every submitted Recce with photos has its installation requested.",
};
const PAGE = 50;
const dayText = (s: string) =>
  new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

/**
 * Installations for the office (owner, 2026-12-27): the CSM's own clients', or all for the Admin.
 * Submitted recces without one are listed too, so it can be asked for here. `open` is the recce
 * a notification leads to.
 */
export function InstallOffice({ open }: { open?: number }) {
  const navigate = useNavigate();
  const [view, setView] = useState<View>("open");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const setOpen = (id?: number) =>
    void navigate({
      to: ".",
      search: (id ? { open: id } : {}) as never,
      replace: true,
      resetScroll: false,
    });

  const installs = useQuery({
    queryKey: ["installs", "office", { view, search, page }],
    queryFn: () =>
      fetchInstalls({ state: view === "done" ? "done" : "open", q: search, page, page_size: PAGE }),
    enabled: view !== "none",
    placeholderData: keepPreviousData,
  });
  const waiting = useQuery({
    queryKey: ["recces", "no-install", { search, page }],
    queryFn: () => fetchRecces({ install: "none", q: search, page, page_size: PAGE }),
    enabled: view === "none",
    placeholderData: keepPreviousData,
  });
  const list = view === "none" ? waiting : installs;
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / PAGE));
  const count =
    view === "none" ? (waiting.data?.recces.length ?? 0) : (installs.data?.installs.length ?? 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <ViewTabs
          label="Installations"
          views={VIEWS}
          value={view}
          onChange={(v) => {
            setView(v);
            setPage(1);
          }}
        />
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-10 pl-9"
            aria-label="Search installations"
            placeholder="Search Recce no, store, area, client or person"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
      </div>

      {list.isLoading ? (
        <LoadingState />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : count === 0 ? (
        <div className="surface-panel p-10 text-center text-sm text-muted-foreground">
          {search ? "Nothing matches this search." : EMPTY[view]}
        </div>
      ) : (
        <ul className="surface-panel divide-y overflow-hidden text-sm">
          {view === "none"
            ? waiting.data!.recces.map((r) => (
                <WaitingItem key={r.id} r={r} onOpen={() => setOpen(r.id)} />
              ))
            : installs.data!.installs.map((r) => (
                <InstallItem key={r.id} r={r} onOpen={() => setOpen(r.id)} />
              ))}
        </ul>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button
            size="sm"
            variant="outline"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
          >
            Previous
          </Button>
          <span className="text-muted-foreground">
            Page {page} of {pages}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={page >= pages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      )}

      {open && <InstallDialog key={open} id={open} onClose={() => setOpen()} />}
    </div>
  );
}

const ROW =
  "flex w-full items-center gap-4 px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function Store({
  r,
}: {
  r: Pick<RecceRow, "recce_no" | "store_name" | "area_name" | "client_label">;
}) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block font-mono text-xs text-muted-foreground">{r.recce_no}</span>
      <span className="block truncate font-medium">{r.store_name}</span>
      <span className="block truncate text-xs text-muted-foreground">
        {[r.area_name, r.client_label].filter(Boolean).join(" · ")}
      </span>
    </span>
  );
}

function InstallItem({ r, onOpen }: { r: InstallRow; onOpen: () => void }) {
  const people = r.install.people.map((p) => p.name).join(", ");
  const finished = r.install.finished_at;
  return (
    <li>
      <button type="button" className={ROW} onClick={onOpen}>
        <Store r={r} />
        <span className="hidden w-48 truncate md:block">{people}</span>
        <span className="w-32 shrink-0 space-y-1 text-right">
          <span className="block text-xs font-semibold tabular-nums">
            {r.done} of {r.works} done
          </span>
          <span className="block h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
            <span
              className={`block h-full ${finished ? "bg-emerald-500" : "bg-orange-500"}`}
              style={{ width: `${r.works ? (r.done / r.works) * 100 : 0}%` }}
            />
          </span>
          {finished ? (
            <span className="block text-xs text-muted-foreground">
              Finished {dayText(finished)}
            </span>
          ) : r.redo > 0 ? (
            <span className="block text-xs text-amber-700 dark:text-amber-400">
              {r.redo} to redo
            </span>
          ) : (
            <DueDate due={r.install.due_date} />
          )}
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>
    </li>
  );
}

function WaitingItem({ r, onOpen }: { r: RecceRow; onOpen: () => void }) {
  return (
    <li>
      <button type="button" className={ROW} onClick={onOpen}>
        <Store r={r} />
        <span className="shrink-0 text-right text-xs text-muted-foreground">
          <span className="block">
            {r.works} {r.works === 1 ? "measurement" : "measurements"}
          </span>
          {r.clears_at && <span className="block">Photos until {dayText(r.clears_at)}</span>}
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>
    </li>
  );
}

function InstallDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const recce = useQuery({
    queryKey: ["recce", id],
    queryFn: () => fetchRecce(id),
    refetchOnMount: "always",
  });
  const r = recce.data;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        {!r ? (
          <>
            <DialogTitle className="sr-only">Installation</DialogTitle>
            {recce.error ? (
              <ErrorState error={recce.error} onRetry={() => recce.refetch()} bare />
            ) : (
              <LoadingState bare />
            )}
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="font-mono">{r.recce_no}</DialogTitle>
              <DialogDescription>
                {r.store_name}, <NameText>{r.area_name}</NameText> · {r.client_label} · Recce by {r.creator.name}
              </DialogDescription>
            </DialogHeader>
            <InstallSection recce={r} />
            {r.install && <RecceFiles key={afterStamp(r)} recce={r} />}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
