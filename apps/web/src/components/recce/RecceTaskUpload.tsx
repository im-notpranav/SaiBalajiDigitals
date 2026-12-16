import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, FileUp, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { downloadRecceTasksTemplate, importRecceTasks } from "@/api/recces";
import { friendlyError } from "@/lib/friendly-error";

/**
 * Recce tasks from Excel (owner, 2026-12-16): one row per store to survey. Each row becomes a
 * draft Recce on the named Paster's dashboard. Nothing is made unless every row is right.
 */
export function RecceTaskUpload() {
  const [open, setOpen] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const upload = useMutation({
    mutationFn: importRecceTasks,
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["recces"] });
      setOpen(false);
      toast.success(
        `${r.created} Recce${r.created === 1 ? "" : "s"} sent: ${r.pasters.map((p) => `${p.name} ${p.count}`).join(", ")}.`,
      );
    },
    onError: (e: unknown) => {
      const list = (e as { response?: { data?: { problems?: string[] } } }).response?.data
        ?.problems;
      setProblems(list?.length ? list : [friendlyError(e)]);
    },
  });

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          setProblems([]);
          setOpen(true);
        }}
      >
        <FileUp className="mr-1.5 h-4 w-4" />
        Upload tasks
      </Button>
      <Dialog open={open} onOpenChange={(o) => !upload.isPending && setOpen(o)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Upload Recce tasks</DialogTitle>
            <DialogDescription>
              One row per store: Client, Store Name, Area, Address, Manager Name, Manager Phone,
              Paster and Notes. Each row goes to that Paster's dashboard to fill in. The area must
              be in Locations; the Paster is their username or employee code.
            </DialogDescription>
          </DialogHeader>
          {problems.length > 0 && (
            <ul className="max-h-48 list-disc space-y-1 overflow-y-auto rounded-md border border-destructive/30 bg-destructive/5 p-3 pl-7 text-sm text-destructive">
              {problems.slice(0, 30).map((p) => (
                <li key={p}>{p}</li>
              ))}
              {problems.length > 30 && <li>and {problems.length - 30} more.</li>}
            </ul>
          )}
          <input
            ref={input}
            type="file"
            accept=".xlsx,.xls"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) {
                setProblems([]);
                upload.mutate(f);
              }
            }}
          />
          <DialogFooter className="gap-2 sm:justify-between">
            <Button
              variant="ghost"
              onClick={() =>
                downloadRecceTasksTemplate().catch((e) => toast.error(friendlyError(e)))
              }
            >
              <Download className="mr-1.5 h-4 w-4" />
              Template
            </Button>
            <Button onClick={() => input.current?.click()} disabled={upload.isPending}>
              {upload.isPending ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <FileUp className="mr-1.5 h-4 w-4" />
              )}
              Choose Excel file
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
