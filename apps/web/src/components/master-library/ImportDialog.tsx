import { NameText } from "@/components/common/NameText";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ErrorState, errorText } from "@/components/layout/PageStates";
import { cn } from "@/lib/utils";
import {
  applyMasterImport,
  downloadMasterTemplate,
  masterKeys,
  previewMasterImport,
  type ImportSheetSummary,
} from "@/api/masterLibrary";
import { FixThis } from "@/components/uploads/FixThis";
import { useSheetFix } from "@/components/uploads/useSheetFix";
import type { FullUploadFix } from "@/api/uploadFixes";
import { CountBubble } from "./shared";

const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Import in two steps: pick the file and see what would change, then apply. The same file is
 * sent again on apply and checked afresh, so nothing saved depends on a stale preview. Nothing is
 * saved while a row is wrong (owner, 2026-12-25). `saved` is one from Drafts, to finish.
 */
export function ImportDialog({ open, saved, onClose: onClosed }: { open: boolean; saved: FullUploadFix | null; onClose: () => void }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);
  // Read as text, so a code typed as 088 stays 088.
  const fix = useSheetFix("MASTERS", { text: true });
  /** With rows still wrong, the file stays in Drafts. */
  const onClose = () => {
    fix.close();
    onClosed();
  };

  const preview = useMutation({
    /** A new file, one from Drafts, or null: the open one again, as corrected. */
    mutationFn: async (from: File | FullUploadFix | null) =>
      previewMasterImport(!from ? await fix.toFile() : from instanceof File ? await fix.open(from) : await fix.resume(from)),
    onSuccess: ({ sheets: s }) => fix.checked(s.reduce((n, x) => n + x.error_count, 0)),
  });
  const apply = useMutation({
    mutationFn: async () => applyMasterImport(await fix.toFile()),
    onSuccess: (res) => {
      const added = res.sheets.reduce((s, x) => s + x.add, 0);
      const updated = res.sheets.reduce((s, x) => s + x.update, 0);
      toast.success("Import done", { description: `${added} added, ${updated} updated.` });
      qc.invalidateQueries({ queryKey: masterKeys.all });
      void fix.finish();
      onClosed();
    },
    onError: (err) => toast.error(errorText(err, "Could not import the file")),
  });

  // A fresh start each time the dialog opens.
  if (open && !wasOpen) {
    setWasOpen(true);
    setPicked(false);
    preview.reset();
    apply.reset();
  } else if (!open && wasOpen) {
    setWasOpen(false);
  }

  const pick = (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_BYTES) {
      toast.error("Files can be up to 5 MB.");
      return;
    }
    setPicked(true);
    preview.mutate(f);
  };
  const resumed = useRef(0);
  useEffect(() => {
    if (!open || !saved || resumed.current === saved.id) return;
    resumed.current = saved.id;
    setPicked(true);
    preview.mutate(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, saved]);

  const sheets = preview.data?.sheets ?? [];
  const changes = sheets.reduce((s, x) => s + x.add + x.update, 0);
  const errors = sheets.reduce((s, x) => s + x.error_count, 0);
  // A sheet that cannot be read at all is put right in Excel.
  const broken = sheets.some((s) => s.problem);
  const tabOf = (name: string | null) => (fix.sheets ?? []).findIndex((s) => s.name === name);
  const firstWithWork = sheets.find((s) => s.found && (s.add || s.update || s.problem)) ?? sheets.find((s) => s.found);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !apply.isPending && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Import names</DialogTitle>
          <DialogDescription>
            One Excel file with Clients, Media and Locations sheets. New names are added, known ones updated. Nothing is deleted.
          </DialogDescription>
        </DialogHeader>

        <input
          ref={input}
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="hidden"
          onChange={(e) => {
            pick(e.target.files?.[0]);
            e.target.value = "";
          }}
        />

        {!picked ? (
          <button
            type="button"
            onClick={() => input.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              pick(e.dataTransfer.files?.[0]);
            }}
            className="flex min-h-[12rem] flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-6 text-center transition-colors hover:bg-muted/50"
          >
            <Upload className="h-6 w-6 text-muted-foreground" />
            <span className="font-medium">Choose the .xlsx file</span>
            <span className="text-xs text-muted-foreground">or drop it here · up to 5 MB</span>
          </button>
        ) : (
          <div className="grid min-h-[12rem] gap-3">
            <div className="flex items-center gap-2 rounded-xl border p-2.5 text-sm">
              <FileSpreadsheet className="h-4 w-4 shrink-0 text-success" />
              <span className="min-w-0 flex-1 as-typed truncate">{fix.fileName || "Reading The File"}</span>
              <Button variant="ghost" size="sm" onClick={() => input.current?.click()} disabled={preview.isPending || apply.isPending}>
                Choose another
              </Button>
            </div>

            {preview.isPending && !preview.data ? (
              <div className="grid gap-2" aria-label="Reading the file" role="status">
                <div className="grid grid-cols-3 gap-2">
                  {[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 rounded-xl" />)}
                </div>
                <Skeleton className="h-40 rounded-xl" />
              </div>
            ) : preview.error ? (
              <ErrorState bare title="Could not read this file" error={preview.error} onRetry={() => preview.mutate(null)} />
            ) : preview.data ? (
              <>
                <FixThis
                  fix={fix}
                  problems={sheets.flatMap((s) => s.errors.map((e) => ({ ...e, tab: tabOf(s.tab) })))}
                  wrongRows={errors}
                  headerRow={(tab) => sheets.find((s) => tabOf(s.tab) === tab)?.header_row ?? 1}
                  onCheck={() => preview.mutate(null)}
                  checking={preview.isPending || apply.isPending}
                  blocks="No name is saved until every row here is right."
                />
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {sheets.map((s) => <SheetCard key={s.kind} s={s} />)}
                </div>
                {firstWithWork && (
                  <Tabs defaultValue={firstWithWork.kind}>
                    <TabsList>
                      {sheets.filter((s) => s.found).map((s) => (
                        <TabsTrigger key={s.kind} value={s.kind}>
                          {s.sheet}
                          <CountBubble n={s.error_count} tone="warning" />
                        </TabsTrigger>
                      ))}
                    </TabsList>
                    {sheets.filter((s) => s.found).map((s) => (
                      <TabsContent key={s.kind} value={s.kind}>
                        <SheetDetail s={s} />
                      </TabsContent>
                    ))}
                  </Tabs>
                )}
              </>
            ) : null}
          </div>
        )}

        <DialogFooter className="gap-2 sm:items-center">
          {!picked && (
            <Button variant="link" className="mr-auto px-0" onClick={() => downloadMasterTemplate().catch((e) => toast.error(errorText(e, "Could not download")))}>
              Download the template
            </Button>
          )}
          {broken && <span className="mr-auto text-xs text-destructive">A sheet could not be read. Correct it in Excel and choose the file again.</span>}
          <Button variant="outline" onClick={onClose} disabled={apply.isPending}>Cancel</Button>
          <Button onClick={() => apply.mutate()} disabled={!preview.data || preview.isPending || errors > 0 || broken || changes === 0 || apply.isPending}>
            {apply.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {preview.data && !errors && !broken && changes === 0 ? "Nothing to change" : `Apply${changes ? ` ${changes} change${changes === 1 ? "" : "s"}` : ""}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SheetCard({ s }: { s: ImportSheetSummary }) {
  return (
    <div className={cn("rounded-xl border p-3", !s.found && "opacity-60")}>
      <div className="text-sm font-semibold">{s.sheet}</div>
      {!s.found ? (
        <div className="mt-1 text-xs text-muted-foreground">Not in the file</div>
      ) : s.problem ? (
        <div className="mt-1 text-xs text-destructive">{s.problem}</div>
      ) : (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs tabular-nums">
          <span className="text-success">{s.add} new</span>
          <span className="text-primary">{s.update} updated</span>
          <span className="text-muted-foreground">{s.unchanged} same</span>
          {s.error_count > 0 && <span className="text-destructive">{s.error_count} error{s.error_count === 1 ? "" : "s"}</span>}
        </div>
      )}
    </div>
  );
}

function SheetDetail({ s }: { s: ImportSheetSummary }) {
  if (s.problem) {
    return (
      <p className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" /> {s.problem}
      </p>
    );
  }
  // The wrong rows are in the red block above.
  const rows = s.changes.map((c) => ({ row: c.row, kind: c.action, name: c.name, detail: c.detail }));
  if (rows.length === 0 && s.error_count > 0) return null;
  if (rows.length === 0) return <p className="p-4 text-center text-sm text-muted-foreground">Everything on this sheet is already in the list.</p>;
  return (
    <div className="max-h-[40vh] overflow-y-auto rounded-xl border">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-muted/90 text-xs text-muted-foreground backdrop-blur">
          <tr>
            <th className="w-14 px-3 py-2 text-left font-medium">Row</th>
            <th className="w-24 px-3 py-2 text-left font-medium">Change</th>
            <th className="px-3 py-2 text-left font-medium">Name</th>
            <th className="hidden px-3 py-2 text-left font-medium sm:table-cell">Details</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${r.row}-${i}`} className="border-t align-top">
              <td className="px-3 py-1.5 tabular-nums text-muted-foreground">{r.row}</td>
              <td className="px-3 py-1.5">
                {r.kind === "add" ? (
                  <Badge variant="outline" className="border-success/40 text-success">New</Badge>
                ) : (
                  <Badge variant="outline" className="border-primary/40 text-primary">Update</Badge>
                )}
              </td>
              <td className="px-3 py-1.5">
                <span className="font-medium"><NameText>{r.name}</NameText></span>
                {r.detail && <div className="text-xs text-muted-foreground sm:hidden">{r.detail}</div>}
              </td>
              <td className="hidden px-3 py-1.5 text-muted-foreground sm:table-cell">{r.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {s.more_changes > 0 && <p className="border-t px-3 py-2 text-xs text-muted-foreground">{s.more_changes} more changes not shown.</p>}
    </div>
  );
}
