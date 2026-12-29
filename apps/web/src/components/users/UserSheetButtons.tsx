import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { apiClient, apiDownload } from "@/api/client";
import { FixThis, type RowProblem } from "@/components/uploads/FixThis";
import { useSavedFix, useSheetFix } from "@/components/uploads/useSheetFix";
import type { FullUploadFix } from "@/api/uploadFixes";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/**
 * The staff sheet (OMS User Template) on the Users page, for the super admin: download the
 * template or everyone, and upload a filled sheet. The upload is shown first and saved only
 * when the admin says so. Passwords are never downloaded.
 */

interface ImportRow {
  row: number;
  username: string;
  name: string;
  action: "add" | "update" | "error";
  detail: string;
}

interface ImportResult {
  applied: boolean;
  add: number;
  update: number;
  unchanged: number;
  /** One for each wrong row. */
  error_count: number;
  errors: RowProblem[];
  header_row: number;
  rows: ImportRow[];
}

const sendSheet = async (file: File, preview: boolean) =>
  (
    await apiClient.post<ImportResult>(`/users/import${preview ? "?preview=1" : ""}`, file, {
      headers: { "Content-Type": "application/octet-stream" },
    })
  ).data;

const ACTION_STYLE: Record<ImportRow["action"], string> = {
  add: "bg-success/15 text-success",
  update: "bg-primary/10 text-primary",
  error: "bg-destructive/10 text-destructive",
};

export function UserSheetButtons() {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  // Read as text, so an employee code typed as 088 stays 088.
  const fix = useSheetFix("STAFF", { text: true });
  const savedFix = useSavedFix("STAFF");

  const run = useMutation({
    /** `from`: a new file, one from Drafts, or null for the open sheet as corrected. */
    mutationFn: async (v: { from: File | FullUploadFix | null; preview: boolean }) => {
      if (!v.from && fix.isEmpty(result?.header_row ?? 1)) return null;
      const file = !v.from ? await fix.toFile() : v.from instanceof File ? await fix.open(v.from, (all) => all.slice(0, 1)) : await fix.resume(v.from);
      return sendSheet(file, v.preview);
    },
    onSuccess: (res) => {
      if (res && !res.applied) {
        setResult(res);
        fix.checked(res.error_count);
        return;
      }
      if (res) {
        toast.success(`${res.add} added, ${res.update} updated`);
        qc.invalidateQueries({ queryKey: ["users"] });
      }
      void fix.finish();
      setResult(null);
    },
    onError: (err, v) => {
      if (v.from instanceof File) void fix.finish();
      toast.error(friendlyError(err, "Could not read the sheet"));
    },
  });
  const resumed = useRef(0);
  useEffect(() => {
    if (!savedFix || resumed.current === savedFix.id) return;
    resumed.current = savedFix.id;
    run.mutate({ from: savedFix, preview: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedFix]);
  /** With rows still wrong, the sheet stays in Drafts. */
  const close = () => {
    fix.close();
    setResult(null);
  };

  const download = (path: string) => apiDownload(path).catch((err) => toast.error(friendlyError(err, "Could not download")));

  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".xlsx,.xls"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) run.mutate({ from: f, preview: true });
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" className="rounded-xl" disabled={run.isPending}>
            {run.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileSpreadsheet className="mr-2 h-4 w-4" />}
            Sheet
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => input.current?.click()}>
            <Upload className="mr-2 h-4 w-4" /> Upload filled sheet
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void download("/users/template")}>
            <Download className="mr-2 h-4 w-4" /> Blank template
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void download("/users/export")}>
            <Download className="mr-2 h-4 w-4" /> Everyone (no passwords)
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={!!result} onOpenChange={(o) => !o && !run.isPending && close()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Check the sheet</DialogTitle>
            <DialogDescription>
              {fix.fileName && <span className="as-typed font-medium text-foreground">{fix.fileName}. </span>}
              Nothing is saved yet. A user name already in the app is updated; its password changes only where the Password cell is filled.
            </DialogDescription>
          </DialogHeader>
          {result && (
            <div className="grid gap-3">
              <FixThis
                fix={fix}
                problems={result.errors}
                wrongRows={result.error_count}
                headerRow={result.header_row}
                onCheck={() => run.mutate({ from: null, preview: true })}
                checking={run.isPending}
                blocks="Nobody is saved until every row here is right."
              />
              <div className="flex flex-wrap gap-2 text-sm">
                <Badge className="bg-success/15 text-success hover:bg-success/15">{result.add} new</Badge>
                <Badge className="bg-primary/10 text-primary hover:bg-primary/10">{result.update} updated</Badge>
                <Badge variant="secondary">{result.unchanged} unchanged</Badge>
              </div>
              {result.rows.some((r) => r.action !== "error") && (
                <div className="max-h-[50dvh] overflow-y-auto rounded-lg border">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-muted text-left text-xs text-muted-foreground">
                      <tr>
                        <th className="px-2 py-1.5">Row</th>
                        <th className="px-2 py-1.5">User</th>
                        <th className="px-2 py-1.5">What happens</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows
                        .filter((r) => r.action !== "error")
                        .map((r) => (
                        <tr key={r.row} className="border-t">
                          <td className="px-2 py-1.5 tabular-nums text-muted-foreground">{r.row}</td>
                          <td className="px-2 py-1.5">
                            <div className="font-medium">{r.name || "—"}</div>
                            <div className="font-mono text-xs text-muted-foreground">{r.username}</div>
                          </td>
                          <td className="px-2 py-1.5">
                            <span className={cn("mr-1.5 rounded px-1.5 py-0.5 text-xs font-medium", ACTION_STYLE[r.action])}>
                              {r.action === "add" ? "New" : "Update"}
                            </span>
                            {r.detail}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={run.isPending}>Cancel</Button>
            <Button disabled={!result || result.error_count > 0 || result.add + result.update === 0 || run.isPending} onClick={() => run.mutate({ from: null, preview: false })}>
              {run.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save {result ? result.add + result.update : 0} people
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
